'use strict';

const { setTimeout: delay } = require('node:timers/promises');
const { shared, ctx } = require('./agent-shared');
const { emit } = require('./agent-cache-telemetry');
const { batchWindowMs } = require('../shared/agent-context.json');

const note = shared.CONTEXT_MARKER + '\nAclaración del usuario para el siguiente paso.';
const urgent =
  /(?:^|[,;.!:\n]\s*|\b(?:por favor|please|pero|but|y|and|ok|okay|ojo|tambien|ademas|also|actually|ahora|now)\s+)[¡!\s]*(?:para(?=$|\s*[,;.!…]|\s+(?:ya|ahora|eso|todo|por favor)\b)|detente|deten|no continues|no sigas|deja de|cancel[ae]|cancela(?:lo|la)|cancel|stop|wait|espera|no lo hagas|no (?:borres|envies|ejecutes)|don't do it|do not do it|hold on)\b/i;
const clarify =
  /\b(?:ademas|tambien|ojo|en vez de|usa|utiliza|incluye|corrige|corrijo|agrega|aclaracion|en lugar de|also|instead|use|include|add|actually|correction|rather than|please note|como vas)\b/i;

function classify(text, params = {}) {
  const line = String(text).trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('’', "'");
  if (urgent.test(line)) return 'L2';
  if (clarify.test(line)) return 'L1';
  if (params.correction) return 'L2';
  if (params.delivery === 'steer') return 'L1';
  if (!/^(?:no pares|no te detengas|do not stop)\b/.test(line) && require('./agent-ledger').isCondition(text))
    return 'L1';
  return 'L0';
}

function delivery(params) {
  const level = classify(params.content || '', params);
  const correction = params.correction === true || level === 'L2';
  return { level, correction, whenBusy: level === 'L0' ? 'followUp' : 'steer' };
}

function marked(content) {
  return Array.isArray(content) && content.some((block) => block.text === note);
}

function contextualize(messages) {
  return messages.map((message) => {
    if (message.role !== 'user' || !marked(message.content)) return message;
    const text = require('./agent-turn-state').messageText(message.content, true);
    const content = message.content.filter((b) => b.type !== 'text' || b.text.startsWith(shared.CONTEXT_MARKER));
    return {
      ...message,
      content: content.map((b) => (b.text === note ? { type: 'text', text: note + '\n' + text } : b)),
    };
  });
}

function windowFor(options) {
  const ms = Number(options.batchWindowMs ?? process.env.ANTARES_AGENT_BATCH_MS ?? batchWindowMs);
  return Number.isSafeInteger(ms) && ms >= 0 && ms <= 60000 ? ms : batchWindowMs;
}

async function offer(session, draft, level, send, approvals) {
  if (!level) return send(draft);
  const id = session.conversationId;
  const state = shared.state;
  const batches = state.batches;
  const live = await state.harness.snapshot(shared.deps.pi.LiveDoc, id, ctx());
  let batch = batches.get(id);
  if (level === 'L2') {
    if (batch) {
      batch.until = 0;
      batch.wake.resolve();
    }
  } else if (!batch && !live?.run && state.batchWindowMs) {
    batch = { ids: new Set(), wake: Promise.withResolvers() };
    batches.set(id, batch);
  }
  if (batch && level !== 'L2') {
    batch.until = Date.now() + state.batchWindowMs;
    batch.ids.add(draft.requestId);
  }
  let kind = live?.run ? level : 'idle';
  if (batch && level !== 'L2') kind = 'batch';
  if (kind === 'L1') {
    const content = typeof draft.content === 'string' ? [{ type: 'text', text: draft.content }] : draft.content;
    draft = { ...draft, content: [...content, { type: 'text', text: note }] };
  }
  try {
    const accepted = await send(draft);
    if (kind === 'L2') {
      require('./agent-generation-steering').interruptGeneration(id);
      if (!approvals?.length) {
        const pending = (live.tools || []).filter((slot) => slot.taskId && slot.status !== 'done');
        await Promise.all(pending.map((slot) => state.harness.abortTask(slot.taskId, ctx())));
      }
    }
    emit('agent.interruption', {
      level,
      outcome: { L2: 'interrupted', L1: 'safe_boundary', L0: 'queued', idle: 'started', batch: 'batch' }[kind],
    });
    return accepted;
  } catch (error) {
    batch?.ids.delete(draft.requestId);
    if (batch && !batch.ids.size && batches.get(id) === batch) batches.delete(id);
    throw error;
  }
}

async function place(tx, id, batch, taskId) {
  const { LiveDoc, InboxDoc } = shared.deps.pi;
  const live = await tx.doc(LiveDoc, id);
  const inbox = await tx.doc(InboxDoc, id);
  if (live.run?.taskId !== taskId || inbox.items.some((i) => i.mode === 'write')) return 0;
  const receipts = await Promise.all([...batch.ids].map((key) => tx.submissionByRequest(id, key)));
  const ids = new Set(receipts.map((r) => r?.id));
  if (!ids.has(live.run.inputs[0])) return 0;
  const grouped = [receipts.find((r) => r?.id === live.run.inputs[0]).entry];
  while (inbox.items.length && ids.has(inbox.items[0].id)) {
    const item = inbox.items[0];
    const entry = await placeInput(tx, id, live.run, item);
    inbox.items.shift();
    grouped.push(entry.id);
  }
  const count = grouped.length;
  if (count > 1)
    await tx.appendEntry(id, {
      kind: shared.NOTICE_KIND,
      data: { text: count + ' mensajes agrupados en un turno.', grouped },
    });
  return count;
}

async function placeInput(tx, id, run, item) {
  const entry = await tx.appendEntry(id, {
    kind: 'pi.user',
    model: [{ role: 'user', content: item.content, timestamp: Date.now() }],
  });
  tx.placeSubmission(item.id, entry.id);
  run.inputs.push(item.id);
  return entry;
}

async function takeClarifications(api, context, fits) {
  const id = api.conversationId;
  const { LiveDoc, InboxDoc } = shared.deps.pi;
  return shared.state.harness.commit(async (tx) => {
    const { run } = await tx.doc(LiveDoc, id);
    const inbox = await tx.doc(InboxDoc, id);
    if (run?.taskId !== api.taskId) return [];
    const items = inbox.items.filter((item) => item.mode === 'steer');
    if (!items.length || items.some((item) => !marked(item.content))) return [];
    const messages = contextualize(
      items.map((item) => ({ role: 'user', content: item.content, timestamp: Date.now() })),
    );
    if (!fits(messages)) return null;
    for (const item of items) await placeInput(tx, id, run, item);
    inbox.items = inbox.items.filter((item) => item.mode !== 'steer');
    return JSON.parse(JSON.stringify(messages));
  }, context);
}

async function beforePrepare(runtime, context) {
  const id = runtime.conversationId;
  const state = shared.state;
  const batch = state?.batches?.get(id);
  if (!batch) return;
  try {
    while (batch.until > Date.now()) {
      await Promise.race([delay(batch.until - Date.now(), undefined, { signal: runtime.signal }), batch.wake.promise]);
    }
    if (batch.ids.size > 1 && !runtime.signal.aborted) {
      const count = await state.harness.commit((tx) => place(tx, id, batch, runtime.taskId), context);
      if (count > 1) emit('agent.batch', { messages: count });
    }
  } finally {
    if (state.batches.get(id) === batch) state.batches.delete(id);
  }
}

function pendingChange(item) {
  if (item.mode !== 'steer') return;
  const text = require('./agent-turn-state').messageText(item.content, true);
  if (!marked(item.content) && classify(text) === 'L2') return 'El usuario interrumpió la operación.';
  const mode = {};
  require('./agent-response').planMode(mode, text);
  if (mode.previewOnly) return 'Modo solo planificar. Integra la corrección antes de seguir.';
}

async function beforeTool(call, api, context, execute) {
  const inbox = await api.snapshot(shared.deps.pi.InboxDoc, api.conversationId, context);
  const block = inbox?.items.map(pendingChange).find(Boolean);
  if (block) return { block };
  return execute(call, api, context);
}

module.exports = {
  takeClarifications,
  classify,
  delivery,
  offer,
  beforePrepare,
  windowFor,
  marked,
  contextualize,
  beforeTool,
};
