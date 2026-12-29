'use strict';

const { autoContinueMax, hardCompactRatio } = require('../shared/agent-context.json');
const { shared, ctx } = require('./agent-shared');
const { emit, usageCounts } = require('./agent-cache-telemetry');
const { addUsage } = require('./agent-compaction');
const { estimateRequest } = require('./agent-request-budget');
const { steerableStream, hasQueuedSteer } = require('./agent-generation-steering');

const attempts = new WeakMap();

function join(left, right) {
  for (let size = Math.min(200, left.length, right.length); size > 0; size--)
    if (left.endsWith(right.slice(0, size))) return left + right.slice(size);
  return left + right;
}

function visible(message) {
  return message.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

function prompt(prefix, part, partial, tool) {
  const text = tool
    ? 'La llamada se cortó. Reemite la llamada completa con argumentos JSON válidos. No repitas el texto anterior.'
    : 'Continúa exactamente desde el corte, sin repetir el texto anterior ni volver a ejecutar acciones.';
  const messages = prefix.messages.slice();
  if (partial) messages.push({ ...part, content: [{ type: 'text', text: partial }], stopReason: 'stop' });
  messages.push({ role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() });
  return { ...prefix, messages };
}

function finishPartial(message, partial, reason) {
  message.content = [{ type: 'text', text: partial + '\n\n⚠ ' + reason + ' Se conservó la respuesta parcial.' }];
  message.stopReason = 'length';
  message.errorMessage = reason;
}

function uniqueCalls(part, turn) {
  const { callSignature } = require('./agent-turn-state');
  const seen = new Set();
  const ids = new Set();
  const blocks = part.content.filter((block) => {
    if (block.type !== 'toolCall') return block.type !== 'text';
    const key = callSignature(block.name, block.arguments);
    if (seen.has(key) || ids.has(block.id) || turn.calls?.get(key)?.executions || turn.toolCallIds?.has(block.id))
      return false;
    seen.add(key);
    ids.add(block.id);
    return true;
  });
  if (part.stopReason === 'toolUse' && !blocks.some((block) => block.type === 'toolCall')) {
    part.stopReason = 'stop';
    blocks.push({
      type: 'text',
      text: '\n\nSe omitió una llamada repetida. Revisa el resultado anterior antes de continuar.',
    });
  }
  return blocks;
}

async function complete(message, job) {
  if (message.stopReason !== 'length' || message.errorMessage) return;
  const { model, turn, options } = job;
  const estimator = await import('@earendil-works/pi-ai/utils/estimate');
  const window = model.workingWindow || model.contextWindow;
  const limit = Math.floor(window * hardCompactRatio);
  let prefix = job.prefix;
  let part = message;
  let partial = '';
  const total = {};
  addUsage(total, message.usage);
  turn.continuations ??= 0;
  while (part.stopReason === 'length') {
    const tool = part.content.some((block) => block.type === 'toolCall');
    const fragment = visible(part);
    partial = join(partial, fragment);
    message.content = [{ type: 'text', text: partial }];
    if (turn.continuations >= autoContinueMax) {
      emit('agent.continuation_limit', { continuations: turn.continuations });
      return finishPartial(message, partial, 'Se alcanzó el límite de continuaciones automáticas.');
    }
    let input = prompt(prefix, part, fragment, tool);
    if (window && (part.usage.totalTokens + 64 >= limit || estimateRequest(input, estimator) >= limit)) {
      prefix = await job.compact(prefix);
      if (!prefix) return finishPartial(message, partial, 'No se pudo compactar el contexto para continuar.');
      input = prompt(prefix, part, partial, tool);
      if (estimateRequest(input, estimator) >= limit)
        return finishPartial(message, partial, 'La respuesta ya ocupa la ventana de contexto.');
    }
    const reason = await job.preflight?.(total);
    if (reason) return finishPartial(message, partial, reason);
    if (job.clarifications) {
      const updates = await job.clarifications(
        (extra) => !window || estimateRequest({ ...input, messages: [...input.messages, ...extra] }, estimator) < limit,
      );
      if (!updates) return finishPartial(message, partial, 'La aclaración requiere un nuevo turno.');
      input.messages.push(...updates);
    }
    const next = await job.request(input, options, total);
    if (!next) return finishPartial(message, partial, 'No queda presupuesto para continuar.');
    turn.continuations++;
    const counts = usageCounts(next.usage);
    emit('agent.continuation_usage', {
      continuations: turn.continuations,
      cached: counts.cache_read,
      uncached: counts.input + counts.cache_write,
      output: counts.output,
    });
    addUsage(total, next.usage);
    message.usage = { ...total };
    message.antaresContextUsage = next.usage;
    prefix = input;
    job.prefix = input;
    if (next.antaresSuperseded) {
      next.content = [{ type: 'text', text: join(partial, visible(next)) }];
      Object.assign(message, next, { usage: total });
      return;
    }
    if (next.errorMessage || ['error', 'aborted'].includes(next.stopReason))
      return finishPartial(message, partial, 'El proveedor interrumpió la continuación.');
    part = next;
    job.lastUsage = next.usage;
  }
  const text = join(partial, visible(part));
  const content = [...(text ? [{ type: 'text', text }] : []), ...uniqueCalls(part, turn)];
  Object.assign(message, part, { content, usage: total });
}

// @external(Pi Durable 1.0.4) Una compactación pedida durante una generación queda en InboxDoc hasta el siguiente límite seguro.
async function compact(api, context, prefix) {
  const { harness, compaction } = shared.state;
  if (!compaction.enabled) return;
  const conv = await harness.conversation(api.conversationId, ctx());
  const task = await harness.waitForTask(await conv.compact(undefined, ctx()), ctx());
  const submission = task.state.outcome.result?.submissionId;
  if (!submission) return;
  const inbox = await api.snapshot(shared.deps.pi.InboxDoc, api.conversationId, context);
  const entry = inbox?.items.find((item) => item.id === submission)?.entry;
  if (!entry?.model?.length) return;
  const view = await api.context(api.conversationId, context, api.requestCutoff);
  const cut = view.entries.findIndex((item) => item.id === entry.head);
  if (cut < 0) return;
  const first = view.contributions
    .slice(cut)
    .flat()
    .find((item) => item.role !== 'system');
  const at = prefix.messages.findLastIndex((item) => item.role === first?.role && item.timestamp === first.timestamp);
  if (at < 0) return;
  const { getCurrentSystemMessage } = await import('@earendil-works/pi-ai/utils/transcript');
  const system = getCurrentSystemMessage(prefix.messages.slice(0, at));
  return { ...prefix, messages: [...(system ? [system] : []), ...entry.model, ...prefix.messages.slice(at)] };
}

async function preflight(session, profile, work, total) {
  const tools = require('./agent-tool-registry');
  const latest = await require('./agent-shared').requireSession(session.id);
  const fresh = await tools.sessionProfile(latest);
  if (
    latest.incognito !== session.incognito ||
    latest.profile?.id !== session.profile?.id ||
    profile?.memory_scope !== fresh?.memory_scope ||
    !(await require('./agent-memory-context').validMemory(work))
  ) {
    return 'La memoria o los permisos cambiaron durante el turno.';
  }
  const budget = await tools.profileBudget(fresh);
  if (budget?.exhausted || (budget?.limit && budget.used + total.input + total.output >= budget.limit))
    return 'No queda presupuesto para continuar.';
}

async function request(api, context, model, input, options) {
  const conversationId = api.conversationId;
  const pendingSteer = () => hasQueuedSteer(api, context, shared.deps.pi.InboxDoc);
  const stream = steerableStream(model, { ...options, signal: api.signal }, { conversationId, pendingSteer }, (opts) =>
    api.models.streamSimple(model, input, {
      ...opts,
      antaresRequest: { kind: 'continuation', sessionId: options.sessionId },
    }),
  );
  for await (const event of stream) {
    if (event.partial) api.signal.throwIfAborted();
  }
  return stream.result();
}

function capture(prepare, api, context, profile, turn, session) {
  return (model, input, options) => {
    const prefix = prepare(model, input, options);
    const { sessionId, cacheRetention, reasoning, maxTokens, delegated } = options;
    attempts.set(api, {
      model,
      prefix,
      turn,
      options: { sessionId, cacheRetention, reasoning, maxTokens, delegated },
      clarifications: require('./agent-attention').takeClarifications.bind(null, api, context),
      preflight: preflight.bind(null, session, profile, turn.checkpointWork),
      request: request.bind(null, api, context, model),
      compact: compact.bind(null, api, context),
    });
    return prefix;
  };
}

async function resume(message, api) {
  const job = attempts.get(api);
  attempts.delete(api);
  if (!job || message.stopReason !== 'length' || message.errorMessage) return;
  try {
    await complete(message, job);
  } catch (error) {
    if (api.signal.aborted) throw error;
    finishPartial(message, visible(message), 'No se pudo completar la continuación automática.');
  }
  const checkpoint = shared.state.checkpointRequests?.get(api.conversationId);
  if (checkpoint) {
    checkpoint.prefix = job.prefix;
    checkpoint.continuationUsage = job.lastUsage;
  }
}

function reportTurn(turn) {
  emit('agent.turn_continuations', { continuations: turn?.continuations || 0 });
}

module.exports = { capture, resume, complete, join, reportTurn };
