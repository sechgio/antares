'use strict';

const crypto = require('node:crypto');
const { stableJson } = require('./stable-json');
const { shared, conversation, sessionForConversation, commitSessions, ctx } = require('./agent-shared');
const { appendTurnAsync } = require('./turn-log');
const { trackSilentToolRound, repeatedBlockedRead } = require('./agent-turn-policy');

const MAX_TOOL_STEPS = 40;
const MAX_TOOL_SEGMENTS = 20;
const DISCOVERY_STEPS = 15;
const LIMIT_NOTE =
  'Alcancé el límite de pasos de herramienta para este turno. Conservé un punto de continuación; ' +
  'explica lo que queda pendiente y pide usar Reanudar para continuar.';

async function toolBudget(api, context, completedTask) {
  const { harness, BudgetDoc } = shared.state;
  const { LiveDoc, InboxDoc } = shared.deps.pi;
  const turn = turnState(api.conversationId);
  const { rounds, submission_id, ...segment } = await harness.commit(async (tx) => {
    const live = await tx.doc(LiveDoc, api.conversationId);
    const budget = await tx.doc(BudgetDoc, api.conversationId);
    return advanceBudget(budget, live.run, turn, completedTask, async () =>
      (await tx.doc(InboxDoc, api.conversationId)).items.length > 0,
    );
  }, context);
  Object.assign(turn, segment);
  if (completedTask) turn.roundWorkProgress = 0;
  shared.rounds.set(api.conversationId, rounds);
  shared.turnRuns.set(api.conversationId, submission_id);
  return rounds;
}

async function settleToolRound(_output, results, api, context) {
  await require('./agent-task-control').stopAtBoundary(api.conversationId, context?.abortSignal);
  const turn = turnState(api.conversationId);
  await trackSilentToolRound(turn, results, api, context);
  const stalled = repeatedBlockedRead(turn, results?.length);
  const rounds = await toolBudget(api, context, api.taskId);
  if (stalled) return pauseForBudget(api, context, 'stalled_read');
  if (rounds < MAX_TOOL_STEPS) return;
  const inbox = await api.snapshot(shared.deps.pi.InboxDoc, api.conversationId, context);
  if (inbox?.items.length) await pauseForBudget(api, context);
}

async function advanceBudget(budget, liveRun, turn, completedTask, hasQueuedInput) {
  const run = liveRun?.inputs[0];
  if (budget.run !== run) {
    budget.run = run;
    budget.rounds = 0;
    budget.segments = 0;
    budget.segmentProgress = 0;
    budget.workProgress = 0;
    delete budget.discoverySteps;
    delete budget.lastRound;
    delete budget.modelRoute;
  }
  budget.workProgress ??= budget.segmentProgress || 0;
  let renewed = false;
  if (completedTask && budget.lastRound !== completedTask) {
    budget.rounds += 1;
    budget.lastRound = completedTask;
    budget.workProgress += turn.roundWorkProgress;
    if (turn.discoverySteps !== undefined) budget.discoverySteps = turn.discoverySteps;
    if (
      budget.rounds >= MAX_TOOL_STEPS &&
      canRenewSegment(budget.segments, budget.segmentProgress, budget.workProgress) &&
      !(await hasQueuedInput())
    ) {
      budget.rounds = 0;
      budget.segments = (budget.segments || 0) + 1;
      budget.segmentProgress = budget.workProgress;
      renewed = true;
    }
  }
  return {
    rounds: budget.rounds,
    segments: budget.segments || 0,
    segmentProgress: budget.segmentProgress || 0,
    workProgress: budget.workProgress,
    discoverySteps: budget.discoverySteps || 0,
    ...(renewed ? { segmentRenewed: true } : {}),
    submission_id: typeof run === 'number' ? run : null,
  };
}

function canRenewSegment(segments, segmentProgress, progress) {
  return (segments || 0) < MAX_TOOL_SEGMENTS - 1 && progress > (segmentProgress || 0);
}

async function blockModelFallback(api, context) {
  const { harness, BudgetDoc } = shared.state;
  const route = (await api.snapshot(BudgetDoc, api.conversationId, context))?.modelRoute;
  if (!route || route.blocked) return;
  await harness.commit(async (tx) => {
    (await tx.doc(BudgetDoc, api.conversationId)).modelRoute.blocked = true;
  }, context);
}

async function pauseForBudget(api, context, reason = 'tool_budget', notice) {
  const { action, hasTools } = require('./agent-turn-outcome');
  const usedTools = hasTools(shared.turns.get(api.conversationId));
  const sessionId = await sessionForConversation(api.conversationId, api, context);
  const remaining = turnState(api.conversationId).remaining || [];
  await commitSessions((map) => {
    if (map[sessionId])
      map[sessionId].continuation = {
        reason,
        ...(reason === 'tool_budget' ? { rounds: MAX_TOOL_STEPS } : {}),
        pending_steps: remaining,
        created_at: Date.now(),
      };
  });
  const conv = await conversation(sessionId);
  const stopped = shared.state.harness.abortTask(api.taskId, ctx()).then(async () => {
    await conv.waitForIdle(ctx());
    await require('./agent-pi-queue').resumeAbortedQueue(conv, api.taskId);
    return conv.submit(
      {
        type: 'write',
        requestId: `budget:${api.taskId}`,
        entry: {
          kind: shared.NOTICE_KIND,
          data: {
            ...(usedTools ? action('Reanuda el turno para completar la comprobación.') : {}),
            text:
              (notice ?? (reason === 'usd_budget'
                ? 'El agente agotó su presupuesto diario en USD. Conservé un punto de continuación; ' +
                  'podrás reanudar mañana o al ampliar su presupuesto.'
                : reason === 'token_budget'
                  ? 'El agente agotó su presupuesto diario de tokens. Conservé un punto de continuación; ' +
                    'podrás reanudar mañana o al ampliar su presupuesto.'
                  : reason === 'stalled_read'
                    ? 'Pausé el turno porque la misma lectura seguía fallando. Usa Reanudar cuando puedas probar otra vía.'
                    : 'Este turno alcanzó su límite de pasos. Conservé un punto de continuación. Usa Reanudar para seguir.')) +
              (remaining.length
                ? `\nPendiente: ${remaining.map((title) => `«${shared.neutralizePlanText(title)}»`).join('; ')}\n${shared.PLAN_TITLE_TRUST}`
                : ''),
          },
        },
      },
      ctx(),
    );
  });
  try {
    await shared.deps.chord.awaitWithContext(stopped, context);
  } finally {
    await closeTurnLog({ stopReason: 'aborted', errorMessage: null, content: [] }, api);
  }
}

function turnState(conversationId) {
  let turn = shared.turns.get(conversationId);
  if (!turn) {
    turn = {
      calls: new Map(),
      failures: new Map(),
      remaining: null,
      failed: null,
      checkedPlans: new Map(),
      lastVerifyCheck: null,
      planNext: null,
      planPublished: false,
      toolSeq: 0,
      lastEffectSeq: 0,
      lastObserveSeq: 0,
      effects: 0,
      workProgress: 0,
      roundWorkProgress: 0,
      sincePlan: 0,
      planReminderAt: 0,
      toolCallIds: new Map(),
      checked: false,
      silentTurns: 0,
      pendingSilent: false,
      roundProgress: false,
    };
    shared.turns.set(conversationId, turn);
  }
  return turn;
}

const TURN_SUMMARY_CHARS = 300;

function boundedSummary(value) {
  const collapsed = String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
  return collapsed.length > TURN_SUMMARY_CHARS ? `${collapsed.slice(0, TURN_SUMMARY_CHARS)}...` : collapsed;
}

function messageText(content, excludeContext = false) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter(
        (part) =>
          part &&
          part.type === 'text' &&
          (!excludeContext || !String(part.text || '').startsWith(shared.CONTEXT_MARKER)),
      )
      .map((part) => part.text)
      .join(' ');
  }
  return '';
}

function noteTurnStart(api, messages, sessionId, session, profile) {
  return (async () => {
    const turn = turnState(api.conversationId);
    const input = messages.findLast(
      (message) => message.role === 'user' && !messageText(message.content).startsWith(shared.CHECK_MARKER),
    );
    if (turn.emptyAnswerInput !== input?.timestamp) {
      turn.emptyAnswerInput = input?.timestamp;
      turn.livingCards = 0;
      delete turn.emptyAnswerRetried;
      turn.silentTurns = 0;
      turn.pendingSilent = false;
      turn.roundProgress = false;
    }
    const allowed = require('./agent-memory-trace').allowsMemory(session, profile);
    if (!allowed) turn.reflection = null;
    if (turn.log) return;
    turn.reflection = allowed ? { session, profile, calls: [] } : null;
    turn.log = {
      turn_id: `turn_${crypto.randomUUID()}`,
      session_id: sessionId || '',
      agent: session && !session.deleted ? `${session.provider || ''}/${session.model || ''}` : '',
      started_at: new Date().toISOString(),
      input_summary: boundedSummary(messageText(lastUserContent(messages), true)),
      memoryPrivate: session?.incognito === true,
      tool_calls: [],
    };
  })().catch((err) => {
    console.error('[agent] registro de turnos: inicio no registrado:', (err && err.message) || err);
  });
}

function lastUserContent(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i] && messages[i].role === 'user') return messages[i].content;
  }
  return '';
}

function notePermission(api, method, permission, decision, reason) {
  const log = shared.turns.get(api.conversationId)?.log;
  if (!log) return;
  log.permission_decisions ||= [];
  log.permission_decisions.push({ method, decision, reason, source: permission.source, level: permission.level });
}

function noteSecurityReview(api, name, review) {
  try {
    const turn = shared.turns.get(api.conversationId);
    if (!turn || !turn.log) return;
    turn.log.security_reviews ||= [];
    if (turn.log.security_reviews.length >= 20) return;
    turn.log.security_reviews.push({
      method: String(name || ''),
      verdict: String((review && review.verdict) || ''),
      reason: boundedSummary((review && review.reason) || ''),
    });
  } catch (err) {
    console.error('[agent] registro de turnos: revisión no registrada:', (err && err.message) || err);
  }
}

function noteToolResult(api, name, text, isError) {
  try {
    const turn = shared.turns.get(api.conversationId);
    if (!turn || !turn.log) return;
    recordToolResult(turn.log, name, text, isError);
  } catch (err) {
    console.error('[agent] registro de turnos: llamada no registrada:', (err && err.message) || err);
  }
}

function recordToolResult(record, name, text, isError) {
  if (/^(memory_|procedure_learn$|sessions_search$|session_read_turns$|task_reflect$)/.test(name)) record.memoryPrivate = true;
  record.tool_calls.push({
    name: String(name || ''),
    applied: !isError,
    verified: { kind: 'capture', value: boundedSummary(text) },
  });
}

function turnLogContent(record, message, error) {
  if (record.memoryPrivate) {
    return {
      tool_calls: record.tool_calls.map(({ name, applied, verified }) => ({
        name, applied, verified: verified?.kind ? { kind: verified.kind } : null,
      })),
      security_reviews: record.security_reviews?.map(({ method, verdict }) => ({ method, verdict })),
      error: error ? 'Error del turno' : null,
    };
  }
  return {
    tool_calls: record.tool_calls,
    security_reviews: record.security_reviews,
    input_summary: record.input_summary || '',
    output_summary: boundedSummary(messageText(message.content)),
    error: message.stopReason === 'length' && !error ? 'respuesta truncada por límite de longitud' : error,
  };
}

async function closeTurnLog(message, api) {
  const turn = shared.turns.get(api.conversationId);
  const record = turn && turn.log;
  if (!record) return;
  const stopReason = message && message.stopReason;
  if (stopReason !== 'stop' && stopReason !== 'error' && stopReason !== 'aborted' && stopReason !== 'length') return;
  turn.log = null;
  if (turn.reflection && stopReason !== 'aborted') {
    require('./agent-reflection').schedule(shared.state, {
      ...turn.reflection, turn_id: record.turn_id, inputTime: turn.emptyAnswerInput,
      work_id: turn.checkpointWork?.workId,
      input: turn.requestText, answer: messageText(message.content), outcome: message.outcome,
      summary: message.summary, assessments: message.assessments,
    });
  }
  const error = message && message.errorMessage ? String(message.errorMessage) : null;
  try {
    await appendTurnAsync({
      turn_id: record.turn_id,
      session_id: record.session_id,
      agent: record.agent || '',
      ...(record.routed_model ? { routed_model: record.routed_model } : {}),
      started_at: record.started_at,
      ended_at: new Date().toISOString(),
      status: stopReason === 'stop' && !error ? 'ok' : stopReason === 'aborted' ? 'failed' : 'error',
      permission_decisions: record.permission_decisions,
      ...turnLogContent(record, message, error),
    });
  } catch (err) {
    console.error('[agent] registro de turnos: no se pudo escribir', record.turn_id, ':', (err && err.message) || err);
  }
}

async function restoreDiscovery(turn, api, context) {
  const budget = await api.snapshot(shared.state.BudgetDoc, api.conversationId, context);
  turn.discoverySteps ??= budget?.discoverySteps || 0;
}

function noteDiscoveryStep(turn, observed, neutral) {
  if (observed) {
    turn.discoverySteps = (turn.discoverySteps || 0) + 1;
  } else if (!neutral) {
    turn.discoverySteps = 0;
    turn.discoveryReminderAt = 0;
  }
}

function withinDiscoveryBudget(turn) {
  return (turn.discoverySteps || 0) <= DISCOVERY_STEPS;
}

function callSignature(name, args) {
  return `${name}:${stableJson(args || {})}`;
}

function errorSignature(message) {
  return String(message || '')
    .toLowerCase()
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/g, '<url>')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
    .replace(/(["'`«“])[^"'`»”]*["'`»”]/g, '<valor>')
    .replace(/(?:[a-z]:)?[\\/][^\s,;)]+/g, '<ruta>')
    .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g, '<id>')
    .replace(/\b[0-9a-f]{8,}\b/g, '<id>')
    .replace(/\d+(?:[.,]\d+)?/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

module.exports = {
  MAX_TOOL_STEPS,
  MAX_TOOL_SEGMENTS,
  DISCOVERY_STEPS,
  LIMIT_NOTE,
  canRenewSegment,
  toolBudget,
  settleToolRound,
  blockModelFallback,
  turnState,
  callSignature,
  noteToolResult,
  noteDiscoveryStep,
  restoreDiscovery,
  withinDiscoveryBudget,
  notePermission,
  noteSecurityReview,
  errorSignature,
  pauseForBudget,
  messageText,
  noteTurnStart,
  closeTurnLog,
};
