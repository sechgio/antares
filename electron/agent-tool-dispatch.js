'use strict';

const path = require('path');
const { channelFor } = require('./agent-channels');
const { clampRetryAfterMs, dispatchOptions, isLeaseTool } = require('./agent-http');
const { connectionErrorResult } = require('./cloud-connector-common');
const { uncertainDestination } = require('./agent-computer-evidence');
const {
  shared,
  bridge,
  aborted,
  sessions,
  validation,
  requireSession,
  dispatchCallId,
  providerCallId,
  dispatchTaskId,
} = require('./agent-shared');
const sessionSearch = require('./session-search');
const { datedMatch } = require('./agent-memory-trace');
const { noteDbOp } = require('./turn-log');
const { sanitizeProviderError } = require('./agent-provider-registry');
const {
  allToolSpecs,
  loadTools,
  normal,
  nativeTools,
  browserProfileId,
  nativeContext,
  sessionProfile,
  toolEnabled,
} = require('./agent-tool-registry');
const { callKey, waitResource, waitForDecision } = require('./agent-tool-gating');

const dispatchPollIntervalMs = () => Math.max(5, Number.parseInt(process.env.ANTARES_DISPATCH_POLL_MS || '', 10) || 400);
const DISPATCH_POLL_MAX_FAILURES = 8;
const DISPATCH_POLL_ERROR_BACKOFF_MAX_MS = 4000;
const DISPATCH_POLL_DEADLINE_MS = require('../shared/ipc-method-catalog').TIMEOUTS.heavy;
const SESSION_HISTORY_SLICE_MS = 8;

const INTERRUPTED_RESULT = shared.INTERRUPTED_RESULT;
const dispatchWaiters = new Map();

function dispatchCatalogTool(name, args, sessionId, api, context) {
  if (name === 'profile_propose') return require('./agent-profiles').profileProposal(args, sessionId, api);
  if (name === 'connection_request') return require('./agent-connections').request(args, sessionId);
  return loadTools(args, sessionId, context);
}

async function toolDispatchContext(spec, sessionId, args) {
  if (spec.kind === 'native') return { context: await nativeContext(spec.name, sessionId, args) };
  if (spec.name === 'memory_remember') {
    const citation = await require('./agent-memory-jobs').rememberSource(sessionId, args.content);
    if (citation) return { context: citation };
  }
  return {};
}

let indexSearch = Promise.resolve();

function historyDocument(entry, session, automatic) {
  if (!['pi.user', 'pi.assistant'].includes(entry.kind)) return undefined;
  const message = entry.model && entry.model[0];
  if (!message) return undefined;
  if (
    (automatic && message.role !== 'user') ||
    (session.incognito_periods || []).some(
      ([start, end]) =>
        !message.timestamp || (message.timestamp >= start && message.timestamp <= (end ?? Infinity)),
    )
  )
    return undefined;
  const text =
    typeof message.content === 'string'
      ? message.content
      : (message.content || [])
          .filter((block) => block.type === 'text' && !String(block.text || '').startsWith(shared.CONTEXT_MARKER))
          .map((block) => block.text || '')
          .join('');
  if (text.startsWith(shared.CHECK_MARKER) || text.startsWith(shared.CONTEXT_MARKER)) return undefined;
  if (automatic && /[?¿]/.test(text)) return undefined;
  const safe = sanitizeProviderError(text);
  return { key: entry.id, session, entry, message, text: safe, ts: message.timestamp || 0 };
}

async function collectSessionHistory(candidates, { automatic, ranked, words, limit, context }) {
  const matches = [];
  const docs = [];
  let searched = 0;
  let truncated = automatic && candidates.length > 12;
  let sliceStartedAt = performance.now();
  for (const session of automatic ? candidates.slice(0, 12) : candidates) {
    if (context?.abortSignal?.aborted) throw aborted();
    const conv = await shared.state.harness.conversation(session.conversationId, context);
    if (!conv) continue;
    searched += 1;
    let cursor;
    for (let pageIndex = 0; pageIndex < (automatic ? 1 : 4); pageIndex += 1) {
      if (context?.abortSignal?.aborted) throw aborted();
      const page = await conv.entries({}, automatic ? 100 : 500, cursor, context);
      for (const entry of page.items) {
        const document = historyDocument(entry, session, automatic);
        if (!document) continue;
        const { message, text: safe } = document;
        if (ranked) {
          if (safe.trim())
            docs.push(document);
          continue;
        }
        const normalized = normal(safe);
        if (!words.every((word) => normalized.includes(word))) continue;
        const start = Math.max(0, normalized.indexOf(words[0]) - 80);
        matches.push({
          session_id: session.id,
          title: session.title,
          message_id: entry.id,
          role: message.role,
          ts: message.timestamp || 0,
          excerpt: `${start ? '…' : ''}${safe.slice(start, start + 300)}${safe.length > start + 300 ? '…' : ''}`,
        });
        if (matches.length >= limit) {
          truncated = true;
          break;
        }
      }
      cursor = page.next;
      if (performance.now() - sliceStartedAt >= SESSION_HISTORY_SLICE_MS) {
        await new Promise((resolve) => setImmediate(resolve));
        if (context?.abortSignal?.aborted) throw aborted();
        sliceStartedAt = performance.now();
      }
      if (matches.length >= limit) break;
      if (!cursor) break;
    }
    if (cursor) truncated = true;
    if (matches.length >= limit) break;
  }
  return { matches, docs, searched, truncated };
}

async function searchSessions(args, currentSessionId, context, automatic = false) {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query || query.length > 200) throw validation('Indica un texto de búsqueda de hasta 200 caracteres');
  const limit = args.limit === undefined ? 5 : args.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw validation('El límite debe estar entre 1 y 10');
  if (args.session_id !== undefined && typeof args.session_id !== 'string')
    throw validation('Indica una conversación válida');
  const words = normal(query).split(/\s+/);
  const ranked = sessionSearch.available();
  const map = await sessions();
  const current = map[currentSessionId];
  if (!current || current.incognito || current.delegation || (await sessionProfile(current))?.memory_scope === 'none')
    return { matches: [], searched_sessions: 0, truncated: false };
  const authorized = (session) =>
    session &&
    !session.deleted &&
    !session.incognito &&
    !session.delegation &&
    session.profile?.id === current.profile?.id;
  const candidates = Object.values(map)
    .filter(
      (session) =>
        authorized(session) && (args.session_id ? session.id === args.session_id : session.id !== currentSessionId),
    )
    .sort((first, second) => (second.updated_at || 0) - (first.updated_at || 0));
  const { matches, docs, searched, truncated } = await collectSessionHistory(candidates, { automatic, ranked, words, limit, context });
  let wasTruncated = truncated;
  if (ranked) {
    const started = performance.now();
    const search = indexSearch.then(() =>
      sessionSearch.searchIndexed(path.join(shared.state.dir, 'session-search.sqlite'), query, docs, { limit, automatic }),
    );
    indexSearch = search.catch(() => null);
    const order = await search;
    noteDbOp('session_search', performance.now() - started);
    const picked = order
      ? order.map(({ index, snippet }) => ({ ...docs[index], excerpt: snippet }))
      : docs.filter((doc) => words.every((word) => normal(doc.text).includes(word)));
    for (const doc of picked.slice(0, limit)) {
      const start = Math.max(0, normal(doc.text).indexOf(words[0]) - 80);
      matches.push({
        session_id: doc.session.id,
        title: doc.session.title,
        message_id: doc.entry.id,
        role: doc.message.role,
        ts: doc.ts,
        excerpt:
          doc.excerpt ??
          `${start ? '…' : ''}${doc.text.slice(start, start + 300)}${doc.text.length > start + 300 ? '…' : ''}`,
      });
    }
    wasTruncated = wasTruncated || picked.length > limit;
  }
  const latest = await sessions();
  const requester = latest[currentSessionId];
  return {
    matches:
      authorized(requester) && (await sessionProfile(requester))?.memory_scope !== 'none'
        ? matches.filter(
            (match) =>
              authorized(latest[match.session_id]) &&
              JSON.stringify(latest[match.session_id].incognito_periods) ===
                JSON.stringify(map[match.session_id].incognito_periods),
          ).map((match) => datedMatch(match, automatic))
        : [],
    searched_sessions: searched,
    truncated: wasTruncated,
  };
}

function notifyDispatchFinished(params) {
  if (typeof params?.session_id !== 'string' || typeof params.call_id !== 'string') return;
  for (const completion of dispatchWaiters.get(callKey(params.session_id, params.call_id)) || []) {
    completion.ready = true;
    completion.wake?.();
  }
}

async function dispatchAndWait(request, context, api) {
  const signal = context?.abortSignal;
  if (signal?.aborted) throw aborted();
  const { session_id: sessionId, call_id: callId } = request;
  const key = callKey(sessionId, callId);
  const waiters = dispatchWaiters.get(key) || new Set();
  const completion = { ready: false, wake: null };
  waiters.add(completion);
  dispatchWaiters.set(key, waiters);
  try {
    const first = await bridge('agent_internal_dispatch', request);
    if (signal?.aborted) {
      bridge('agent_internal_dispatch_cancel', { session_id: sessionId, call_id: callId }).catch(() => console.warn('No se pudo confirmar la cancelación de la herramienta.'));
      throw aborted();
    }
    if (first.result != null) return String(first.result);
    let shown = 0;
    const onOutput = (output) => {
      if (!api || output.length <= shown) return;
      api.output(output.slice(shown));
      shown = output.length;
    };
    return String(await pollDispatch(sessionId, callId, context, onOutput, completion));
  } finally {
    waiters.delete(completion);
    if (!waiters.size) dispatchWaiters.delete(key);
  }
}

async function dispatchMeta(spec, args, sessionId, api, context, options = {}) {
  const callId = options.callId || dispatchCallId(api.callId, api.taskId);
  const approvalId = options.approvalId || shared.approvalsByCall.get(callKey(sessionId, callId));
  const request = {
    session_id: sessionId,
    call_id: callId,
    name: spec.name,
    params: args || {},
    approval_id: approvalId,
    meta: true,
    gated: true,
    channel: spec.channel || channelFor(spec.name, spec.module),
  };
  const first = await bridge('agent_internal_dispatch', request);
  if (first.execute !== 'meta') {
    let result = first.result;
    if (result === null || result === undefined) {
      result = await pollDispatch(sessionId, callId, context);
    }
    return String(result);
  }
  let text;
  try {
    text = JSON.stringify(await require('./agent-tasks').schedule(args || {}, sessionId, api));
  } catch (err) {
    text = JSON.stringify({ error: String((err && err.message) || err).slice(0, 500) });
  }
  const finished = await bridge('agent_internal_dispatch_finish', {
    session_id: sessionId,
    call_id: callId,
    op_id: first.dispatch.op_id,
    result: text,
  });
  return String(finished.result);
}

async function renewMailApproval(request, context) {
  if (!request.approval_id) return;
  for (;;) {
    const session = await requireSession(request.session_id);
    const rules = { ...shared.globalRules, ...session.approval_rules };
    if (rules.mensajes === 'deny') throw new Error('El usuario bloqueó el canal «Mensajes»');
    const { approval } = await bridge('agent_internal_approval_status', { approval_id: request.approval_id });
    if (
      approval?.status !== 'approved' ||
      approval.source !== 'manual' ||
      approval.context?.mail_draft?.sha256 === request.context.mail_draft.sha256
    )
      return;
    const { approval: next } = await bridge('agent_internal_approval_ensure', {
      session_id: request.session_id,
      call_id: request.call_id,
      method: request.name,
      params: request.params,
      channel: request.channel,
      context: request.context,
      replaces: approval.id,
    });
    request.approval_id = next.id;
    const key = callKey(request.session_id, request.call_id);
    if (shared.approvalsByCall.has(key)) shared.approvalsByCall.set(key, next.id);
    shared.liveApprovals.add(next.id);
    require('./agent-projection').notifyChanged(session.conversationId);
    try {
      let current = next;
      while (current?.status === 'pending') {
        await waitForDecision(next.id, context);
        ({ approval: current } = await bridge('agent_internal_approval_status', { approval_id: next.id }));
      }
      if (current?.status !== 'approved') return;
      request.context = await nativeTools().nativeToolContext(request.name, request.session_id, request.params);
    } finally {
      shared.liveApprovals.delete(next.id);
    }
  }
}

async function dispatchNative(spec, request, context, runId) {
  if (spec.name === 'mail_send') await renewMailApproval(request, context);
  let first = await bridge('agent_internal_dispatch', { ...request, native: true, gated: !!spec.gated });
  while (first.busy) {
    await waitResource(context);
    if (!(await toolEnabled(request.session_id, spec.name, context))) {
      return JSON.stringify({ error: `Herramienta deshabilitada en esta conversación: ${spec.name}` });
    }
    request.context = await nativeContext(spec.name, request.session_id, request.params);
    if (spec.name === 'mail_send') await renewMailApproval(request, context);
    first = await bridge('agent_internal_dispatch', { ...request, native: true, gated: !!spec.gated });
  }
  if (first.execute !== 'native') {
    const result = first.result ?? (await pollDispatch(request.session_id, request.call_id, context));
    return String(result);
  }
  let text;
  let uncertain = false;
  try {
    if (!(await toolEnabled(request.session_id, spec.name, context))) {
      throw new Error(`Herramienta deshabilitada en esta conversación: ${spec.name}`);
    }
    const session = spec.name.startsWith('web_') ? await requireSession(request.session_id) : null;
    const result = await nativeTools().runNativeTool(spec.name, request.params, {
      sessionId: request.session_id,
      approvedContext: request.context,
      ...dispatchOptions(spec.name, runId, request.call_id, first.dispatch.op_id, context),
      ...(session
        ? {
            profileId: browserProfileId(session),
            browserMode: (await sessionProfile(session))?.browser_mode,
            browserLabel: session.title,
            signal: context?.abortSignal,
          }
        : {}),
    });
    text = JSON.stringify(result === undefined ? null : result);
  } catch (err) {
    uncertain = err?.uncertain === true;
    text =
      connectionErrorResult(err) ||
      JSON.stringify({
        error: String((err && err.message) || err).slice(0, 500),
        ...(err?.code ? { code: String(err.code) } : {}),
        ...(err?.retryable === true ? { retryable: true } : {}),
        ...(err?.recoverable === true ? { recoverable: true } : {}),
        ...(Number.isFinite(err?.retryAfterMs)
          ? { retry_after_ms: Math.round(clampRetryAfterMs(err.retryAfterMs)) }
          : {}),
        ...(uncertain ? { interrupted: true, uncertain: true } : {}),
        ...uncertainDestination(spec.name, request, err),
      });
  }
  const finished = await bridge('agent_internal_dispatch_finish', {
    session_id: request.session_id,
    call_id: request.call_id,
    op_id: first.dispatch.op_id,
    result: text,
    uncertain,
  });
  return String(finished.result);
}

async function recoverableToolSpec(name) {
  if (isLeaseTool(name)) throw new Error('El pase requiere un encargo activo. Solicítalo de nuevo en el chat.');
  return (await allToolSpecs()).find((tool) => tool.name === name);
}

async function dispatchApproved(approval, context) {
  try {
    const spec = await recoverableToolSpec(approval.method);
    if (!spec) return JSON.stringify({ error: 'La herramienta aprobada ya no está disponible' });
    if (!(await toolEnabled(approval.session_id, spec.name, context))) {
      return JSON.stringify({ error: `Herramienta deshabilitada en esta conversación: ${spec.name}` });
    }
    const request = {
      session_id: approval.session_id,
      call_id: approval.call_id,
      name: approval.method,
      params: approval.params || {},
      approval_id: approval.id,
      channel: approval.channel || spec.channel || channelFor(spec.name, spec.module),
    };
    if (spec.kind === 'native') {
      request.context = await nativeContext(spec.name, request.session_id, request.params);
      return dispatchNative(spec, request, context);
    }
    if (spec.kind === 'meta' && spec.name === 'task_schedule' && spec.gated) {
      const taskId = dispatchTaskId(approval.call_id) || approval.call_id;
      return dispatchMeta(
        spec,
        approval.params || {},
        approval.session_id,
        { callId: providerCallId(approval.call_id), taskId },
        context,
        { callId: approval.call_id, approvalId: approval.id },
      );
    }
    return dispatchAndWait(request, context);
  } catch (err) {
    return connectionErrorResult(err) || JSON.stringify({ error: String((err && err.message) || err).slice(0, 500) });
  }
}

function dispatchLost(err) {
  return !!err && (err.code === -32004 || err.category === 'NOT_FOUND');
}

function pollDispatch(sessionId, callId, context, onOutput, completion = {}) {
  const signal = context?.abortSignal;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    let settled = false;
    let timer;
    let failures = 0;
    const deadline = Date.now() + DISPATCH_POLL_DEADLINE_MS;
    const done = (error, result) => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(result);
      return true;
    };
    const onAbort = () => {
      if (done(aborted())) {
        bridge('agent_internal_dispatch_cancel', { session_id: sessionId, call_id: callId }).catch(() => console.warn('No se pudo confirmar la cancelación de la herramienta.'));
      }
    };
    const poll = async () => {
      timer = undefined;
      if (settled) return;
      completion.ready = false;
      try {
        const next = await bridge('agent_internal_dispatch_result', { session_id: sessionId, call_id: callId });
        if (settled) return;
        failures = 0;
        if (onOutput && typeof next.output === 'string') onOutput(next.output);
        if (settled) return;
        if (next.result != null) return void done(null, next.result);
        if (Date.now() >= deadline) return void done(null, INTERRUPTED_RESULT);
        if (completion.ready) return void poll();
        timer = setTimeout(poll, dispatchPollIntervalMs());
      } catch (err) {
        failures += 1;
        if (dispatchLost(err) || failures >= DISPATCH_POLL_MAX_FAILURES || Date.now() >= deadline) {
          done(null, INTERRUPTED_RESULT);
        } else {
          const backoff = Math.min(dispatchPollIntervalMs() * 2 ** failures, DISPATCH_POLL_ERROR_BACKOFF_MAX_MS);
          timer = setTimeout(poll, backoff);
        }
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    completion.wake = () => {
      if (timer === undefined || failures || settled) return;
      clearTimeout(timer);
      void poll();
    };
    if (completion.ready) void poll();
    else timer = setTimeout(poll, dispatchPollIntervalMs());
  });
}

module.exports = {
  toolDispatchContext,
  dispatchCatalogTool,
  searchSessions,
  dispatchAndWait,
  notifyDispatchFinished,
  dispatchMeta,
  dispatchNative,
  dispatchApproved,
};
