'use strict';

const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { shared, ctx, bridge } = require('./agent-shared');
const { contextChanges, checkpointUsage, usageCounts } = require('./agent-cache-telemetry');
const { effectiveThreshold } = require('./agent-compaction-threshold');
const { estimateRequest, pruneForSummary } = require('./agent-request-budget');
const { allowsMemory } = require('./agent-memory-trace');
const { guardDataDirectives, journalPayload, redactSecrets } = require('./agent-compaction');
const { instruction, generate } = require('./agent-checkpoint-schema');
const ledger = require('./agent-ledger');
const policy = require('./agent-work-policy');

const active = new Map();
const marker = 'antares-checkpoint:';

function capture(fit, api, session, profile, turn) {
  const state = shared.state;
  const id = api.conversationId;
  state.checkpointRequests ??= new Map();
  const prepared = state.checkpointRequests;
  prepared.delete(id);
  if (!state.compaction.enabled || !api.requestCutoff || turn.checkpointWork?.memoryUnavailable) return fit;
  return (model, input, options) => {
    const prefix = fit(model, input, options);
    prepared.delete(id);
    const { sessionId, cacheRetention, reasoning } = options;
    if (model.workingWindow && sessionId && cacheRetention !== 'none') {
      prepared.set(id, {
        state,
        id,
        model,
        prefix,
        cutoff: api.requestCutoff,
        session,
        scope: profile?.memory_scope,
        options: { sessionId, cacheRetention, reasoning, delegated: options.delegated },
        ...turn.checkpointWork,
        checkpoint: turn.checkpointWork?.originalCheckpoint ?? contextChanges(prefix).checkpoint,
        at: Date.now(),
      });
    }
    return prefix;
  };
}

function answered(id, message) {
  const prepared = shared.state?.checkpointRequests;
  if (!prepared) return;
  const job = prepared.get(id);
  if (job && message.stopReason === 'stop') job.usage = job.continuationUsage ?? message.usage ?? {};
  else prepared.delete(id);
}

function isTicket(value) {
  return typeof value === 'string' && value.startsWith(marker);
}

function cutoffFor(id, ticket) {
  const job = active.get(id);
  return job && job.ticket === ticket && job.state === shared.state ? job.cutoff : undefined;
}

function validMemory(job) {
  return require('./agent-memory-context').validMemory(job);
}

async function validProfile(tx, job) {
  const { profile } = job.session;
  if (!profile?.id || profile.portable) return true;
  const latest = (await tx.doc(job.state.ProfilesDoc)).profiles[profile.id];
  return !!latest && latest.memory_scope === job.scope;
}

async function current(job, apply) {
  const { state, id, session } = job;
  if (shared.state !== state) return false;
  return state.harness.commit(async (tx) => {
    const now = (await tx.doc(state.SessionsDoc)).sessions[session.id];
    if (!(await validProfile(tx, job))) return false;
    if (
      !now ||
      now.deleted ||
      now.conversationId !== id ||
      now.incognito !== session.incognito ||
      JSON.stringify(now.incognito_periods) !== JSON.stringify(session.incognito_periods) ||
      now.profile?.id !== session.profile?.id ||
      now.model !== session.model ||
      now.provider !== session.provider ||
      now.compaction_threshold_tokens !== session.compaction_threshold_tokens
    )
      return false;
    const head = await tx.latestHeadMarker(id);
    if (contextChanges({ messages: head?.model }).checkpoint !== job.checkpoint) return false;
    if (job.head !== undefined && job.head !== (head?.id ?? null)) return false;
    job.head = head?.id ?? null;
    if (apply) return apply(await tx.doc(state.WorkDoc), now);
    return true;
  }, ctx());
}

async function start(job) {
  const { state, model, id, usage } = job;
  const counts = usageCounts(usage);
  const measured = Number(usage.totalTokens) || Object.values(counts).reduce((a, b) => a + b, 0);
  job.tokens = measured || estimateRequest(job.prefix, await import('@earendil-works/pi-ai/utils/estimate'));
  if (job.tokens < effectiveThreshold(job.session, model).compact || !(await current(job))) return;
  const conv = await state.harness.conversation(id, ctx());
  const taskId = await conv.compact(job.ticket, ctx());
  const task = await state.harness.waitForTask(taskId, ctx());
  if (task.state.outcome.status === 'failed') console.warn('Falló el resumen en segundo plano de la conversación.');
}

function endTurn(id, inputs) {
  const prepared = shared.state?.checkpointRequests;
  if (!prepared) return;
  const job = prepared.get(id);
  prepared.delete(id);
  if (!job?.usage || job.state !== shared.state || active.has(id)) return;
  job.ticket = marker + randomUUID();
  job.submission = inputs?.at(-1);
  active.set(id, job);
  start(job)
    .catch(() => console.warn('No se pudo completar el checkpoint de la conversación.'))
    .finally(() => active.delete(id));
}

function appendLines(previous, values) {
  const lines = new Set(previous.split('\n'));
  for (const value of values) {
    if (lines.has(value)) continue;
    const next = previous ? previous + '\n' + value : value;
    if (next.length <= policy.MAX_TEXT) {
      previous = next;
      lines.add(value);
    }
  }
  return previous;
}

function saveUpdates(doc, session, job, result) {
  const item = job.workId && doc.items[job.workId];
  if (
    job.workId &&
    (!item || item.version !== job.workVersion || item.home !== policy.homeOf(session) || !policy.OPEN.has(item.status))
  )
    return false;
  const book = ledger.store(doc, session, item);
  const changes = result.ledger_updates;
  const before = JSON.stringify(book);
  const scope = item?.id || ledger.globalScope(session);
  for (const row of job.citations) {
    ledger.update(book, row.changes, row.source, scope, row.at);
  }
  ledger.update(
    book,
    { questions_add: changes.questions_add, questions_resolve: changes.questions_resolve },
    { session_id: session.id, submission_id: job.submission },
    scope,
    job.at,
  );
  if (item) {
    const old = policy.brief(item);
    const explored = appendLines(old.explored, result.brief_updates.explored.map(ledger.clean));
    const decided = appendLines(
      old.decided,
      result.brief_updates.decided
        .filter((text) => job.citations.some((row) => row.approvals.has(ledger.normalized(text))))
        .map(ledger.clean),
    );
    if (old.explored !== explored || old.decided !== decided || before !== JSON.stringify(book)) {
      Object.assign(item, { explored, decided, decisions: decided });
      policy.bump(item, Date.now());
    }
  }
  return true;
}

async function persist(job, result, profile, redact, runtime) {
  const { session } = job;
  if (!(await validMemory(job))) return false;
  if (!job.submission || !allowsMemory(session, profile)) return current(job);
  job.citations = await require('./agent-checkpoint-sources').citations(job, runtime, result.ledger_updates, ctx());
  if (!(await validMemory(job))) return false;
  const saved = await current(job, (doc, now) => saveUpdates(doc, now, job, result));
  if (!saved) return false;
  const cited = result.memory_writes
    .filter(({ content }) => job.citations.some((row) => row.quotes.has(content)))
    .map(({ title, content }) => ({ title: redactSecrets(redact(title)), content: redactSecrets(redact(content)) }));
  const episode = job.citations.length && !session.incognito_periods?.length ? result.episode : null;
  const entries = journalPayload({ episode, entries: cited });
  if (entries.length) {
    if (!(await validMemory(job)) || !(await current(job))) return false;
    const flushed = await bridge('agent_internal_memory_flush', { session_id: session.id, entries });
    if (flushed.rejected) console.warn('[agent] La memoria rechazó entradas del checkpoint.');
    return current(job);
  }
  return true;
}

async function checkpoint(compaction, runtime, withdrawn, recordUsage, fallback) {
  const id = runtime.conversationId;
  const job = active.get(id);
  if (!cutoffFor(id, compaction.instructions) || compaction.firstKept > job.cutoff || !withdrawn)
    return { decline: true };
  const { model, session, prefix, options } = job;
  const { memoryRedactor, redactMemoryMessages } = require('./agent-memory-context');
  const redact = memoryRedactor(withdrawn);
  if (withdrawn.length && !isDeepStrictEqual(prefix.messages, redactMemoryMessages(prefix.messages, redact)))
    return { decline: true };
  const tools = require('./agent-tool-registry');
  const profile = await tools.sessionProfile(session);
  if (profile?.memory_scope !== job.scope) return { decline: true };
  const maxTokens = Math.min(4096, model.maxTokens || 4096);
  const input = {
    ...prefix,
    messages: [
      ...pruneForSummary(prefix.messages),
      {
        role: 'user',
        content: [{ type: 'text', text: instruction }],
        timestamp: Date.now(),
      },
    ],
  };
  const result = await generate(
    () =>
      runtime.models.completeSimple(model, input, {
        ...options,
        maxTokens,
        signal: runtime.signal,
        antaresRequest: { kind: 'checkpoint', sessionId: options.sessionId },
      }),
    fallback,
    {
      signal: runtime.signal,
      allowed: async () => {
        const budget = await tools.unattendedBudget(profile);
        if (budget.exhausted || budget.used + job.tokens + maxTokens > budget.limit) return false;
        return (await current(job)) && validMemory(job);
      },
      record: async (message, attempt) => {
        checkpointUsage(options.sessionId, job.usage, message.usage, job.ledgerTokens, attempt);
        await recordUsage(runtime, message);
        await tools.recordProfileUsage(session, message);
      },
    },
  );
  if (!result.ledger_updates) return (await current(job)) ? result : { decline: true };
  const clean = withdrawn.length
    ? JSON.parse(JSON.stringify(result), (key, value) => (typeof value === 'string' ? redact(value) : value))
    : result;
  if (!(await persist(job, clean, profile, redact, runtime))) return { decline: true };
  return { summary: guardDataDirectives(redactSecrets(clean.summary), prefix.messages) };
}

module.exports = { capture, answered, endTurn, cutoffFor, isTicket, checkpoint };
