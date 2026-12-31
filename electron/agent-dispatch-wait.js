'use strict';

const { hash, randomUUID } = require('node:crypto');
const appLog = require('./app-log');
const { bridge, aborted, shared } = require('./agent-shared');
const { callKey } = require('./agent-tool-gating');

const dispatchPollIntervalMs = () =>
  Math.max(5, Number.parseInt(process.env.ANTARES_DISPATCH_POLL_MS || '', 10) || 400);
const DISPATCH_POLL_MAX_FAILURES = 8;
const DISPATCH_POLL_ERROR_BACKOFF_MAX_MS = 4000;
const DISPATCH_POLL_DEADLINE_MS = require('../shared/ipc-method-catalog').TIMEOUTS.heavy;
const INTERRUPTED_RESULT = shared.INTERRUPTED_RESULT;
const dispatchWaiters = new Map();

async function confirmCancellation(session_id, call_id) {
  const params = { session_id, call_id };
  const ack = await bridge('agent_internal_dispatch_cancel', params);
  if (!ack?.stopping) return;
  const deadline = Date.now() + DISPATCH_POLL_DEADLINE_MS;
  while (Date.now() < deadline) {
    const final = await bridge('agent_internal_dispatch_result', params);
    if (final.result != null && final.dispatch?.status !== 'running') return;
    await require('node:timers/promises').setTimeout(dispatchPollIntervalMs());
  }
  throw new Error('No se pudo confirmar el cierre de la operación en curso.');
}

function cancelDispatch(sessionId, callId) {
  const completion = confirmCancellation(sessionId, callId).catch(error => {
    console.warn('No se pudo confirmar la cancelación de la herramienta.');
    return error;
  });
  require('./agent-task-control').trackStop(sessionId, completion);
}

function notifyDispatchFinished(params) {
  if (typeof params?.session_id !== 'string' || typeof params.call_id !== 'string') return;
  for (const completion of dispatchWaiters.get(callKey(params.session_id, params.call_id)) || []) {
    completion.ready = true;
    completion.wake?.();
  }
}

function dispatchTiming(request) {
  const started = performance.now();
  const correlation = {
    operation_id: randomUUID(),
    session: hash('sha256', request.session_id).slice(0, 16),
    lane: ['shell_run', 'shell_job_start'].includes(request.name) ? 'shell' : 'backend',
  };
  return (event, outcome) =>
    appLog.appendLogEvent('INFO', event, {
      ...correlation,
      duration_ms: performance.now() - started,
      outcome,
    });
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
  const time = dispatchTiming(request);
  let outcome = 'failed';
  try {
    let first = await bridge('agent_internal_dispatch', request);
    if (first.approval_changed && api && ['fs_write', 'fs_edit'].includes(request.name) && !signal?.aborted) {
      const decision = await require('./agent-tool-gating').beforeTool({
        id: api.callId, name: request.name, arguments: request.params,
      }, api, context);
      if (decision?.block) return JSON.stringify({ error: decision.block });
      const renewed = shared.approvalsByCall.get(key);
      if (renewed && renewed !== request.approval_id)
        first = await bridge('agent_internal_dispatch', { ...request, approval_id: renewed });
    }
    time('agent.dispatch_ack', 'success');
    if (signal?.aborted) {
      cancelDispatch(sessionId, callId);
      throw aborted();
    }
    let shown = 0;
    const onOutput = (output) => {
      if (!api || output.length <= shown) return;
      api.output(output.slice(shown));
      shown = output.length;
    };
    const result = first.result ?? (await pollDispatch(sessionId, callId, context, onOutput, completion));
    outcome = result === INTERRUPTED_RESULT ? 'partial' : 'success';
    return String(result);
  } finally {
    waiters.delete(completion);
    if (!waiters.size) dispatchWaiters.delete(key);
    time('agent.dispatch_end', signal?.aborted ? 'cancelled' : outcome);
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
        cancelDispatch(sessionId, callId);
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

module.exports = { dispatchAndWait, notifyDispatchFinished, pollDispatch };
