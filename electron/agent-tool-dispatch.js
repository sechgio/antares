'use strict';

const path = require('path');
const { channelFor } = require('./agent-channels');
const { resolvePermission } = require('./agent-tool-permissions');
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
const { allowsMemory, datedMatch } = require('./agent-memory-trace');
const { authorized, compactedRange, historyDocument, historyRedactor, revalidate } = require('./agent-session-history');
const { noteDbOp } = require('./turn-log');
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
const { callKey, waitResource, waitForDecision, scopedRulesFor } = require('./agent-tool-gating');
const { evaluateScoped, extractTargets } = require('./agent-policy-engine');
const { dispatchAndWait, notifyDispatchFinished, pollDispatch } = require('./agent-dispatch-wait');

const SESSION_HISTORY_SLICE_MS = 8;

const INTERRUPTED_RESULT = shared.INTERRUPTED_RESULT;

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

async function collectSessionHistory(candidates, { automatic, ranked, words, limit, context, current, range, redact }) {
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
      const page = await conv.entries(session === current ? range : {}, automatic ? 100 : 500, cursor, context);
      for (const entry of page.items) {
        const document = historyDocument(entry, session, automatic, redact);
        if (!document) continue;
        const { message, text: safe } = document;
        if (ranked) {
          docs.push(document);
          continue;
        }
        const normalized = normal(safe);
        if (!words.every((word) => normalized.includes(word))) continue;
        const start = Math.max(0, normalized.indexOf(words[0]) - 80);
        matches.push({
          session_id: session.id,
          title: session.title && redact(session.title),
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

async function searchSessions(args, currentSessionId, context, automatic = false, selected) {
  if (args.include_current !== undefined && typeof args.include_current !== 'boolean')
    throw validation('include_current debe ser verdadero o falso');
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
  const profile = await sessionProfile(current);
  if (!allowsMemory(current, profile))
    return { matches: [], searched_sessions: 0, truncated: false };
  const range = args.include_current !== false && (!args.session_id || args.session_id === currentSessionId)
    ? await compactedRange(current, context) : null;
  const pool = args.session_id ? [map[args.session_id]] : Object.values(map);
  const candidates = pool
    .filter((session) => authorized(current, session) && (session !== current || range))
    .sort((first, second) => (second.updated_at || 0) - (first.updated_at || 0));
  const { redact, selection } = await historyRedactor(current, profile, selected);
  const { matches, docs, searched, truncated } = await collectSessionHistory(candidates, {
    automatic, ranked, words, limit, context, current, range, redact,
  });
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
        title: doc.session.title && redact(doc.session.title),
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
  const visible = await revalidate(current, automatic ? undefined : selection);
  return {
    matches: matches.filter((match) => visible(map[match.session_id])).map((match) => datedMatch(match, automatic)),
    searched_sessions: searched,
    truncated: wasTruncated,
  };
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

function mailDraftChanged(approval, request) {
  return approval?.status === 'approved' && approval.source === 'manual' &&
    approval.context?.mail_draft?.sha256 !== request.context.mail_draft.sha256;
}

async function renewMailApproval(request, context) {
  if (!request.approval_id) return;
  for (;;) {
    const session = await requireSession(request.session_id);
    if (resolvePermission(shared.toolSpecs.get('mail_send') || { name: 'mail_send' }, session, shared.globalRules).level === 'blocked') throw new Error('El usuario bloqueó el canal «Mensajes»');
    const { approval } = await bridge('agent_internal_approval_status', { approval_id: request.approval_id });
    if (!mailDraftChanged(approval, request)) return;
    const { approval: next } = await bridge('agent_internal_approval_ensure', {
      session_id: request.session_id,
      call_id: request.call_id,
      method: request.name,
      params: request.params,
      channel: request.channel,
      context: request.context,
      manual_only: true,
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

async function prepareApprovedRequest(spec, approval) {
  const session = await requireSession(approval.session_id);
  const permission = resolvePermission(spec, session, shared.globalRules, approval.params);
  if (permission.level === 'blocked' || (permission.level !== 'always_allow' && approval.source !== 'manual')) {
    return { error: 'Los permisos actuales impiden ejecutar esta aprobación.' };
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
  }
  const targets = extractTargets(spec.name, request.params, request.context || spec);
  const scoped = evaluateScoped(scopedRulesFor(session), targets);
  if (scoped?.decision === 'deny' || (scoped?.decision === 'ask' && approval.source !== 'manual')) {
    return { error: 'La regla con alcance impide recuperar esta aprobación.' };
  }
  return { request };
}

async function dispatchApproved(approval, context) {
  try {
    const spec = await recoverableToolSpec(approval.method);
    if (!spec) return JSON.stringify({ error: 'La herramienta aprobada ya no está disponible' });
    if (!(await toolEnabled(approval.session_id, spec.name, context))) {
      return JSON.stringify({ error: `Herramienta deshabilitada en esta conversación: ${spec.name}` });
    }
    const { request, error } = await prepareApprovedRequest(spec, approval);
    if (error) return JSON.stringify({ error });
    if (spec.kind === 'native') return dispatchNative(spec, request, context);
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
