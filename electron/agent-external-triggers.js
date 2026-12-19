'use strict';

const { createHash } = require('node:crypto');
const { shared, ctx, validation } = require('./agent-shared');
const { commitExternalEvents, noteExternalIssue } = require('./agent-events-fire');
const { pollMail, mailContext } = require('./agent-mail-watcher');
const { pollDrive, driveContext } = require('./agent-drive-watcher');
const { createWebhookServer, registerWebhook } = require('./agent-webhook');
const { EXTERNAL_TYPES } = require('./agent-triggers');

const POLL_MS = 60_000;
let timer;
let listener;
let running;

async function triggerAccount(trigger) {
  const connection = trigger.type === 'email_received' ? mailContext : driveContext;
  await connection(trigger.provider);
  const account = require('./connections-session').loadTokens(trigger.provider)?.account;
  if (!account) throw new Error('Verifica la cuenta en Complementos antes de crear la rutina');
  return { account, key: createHash('sha256').update(account).digest('hex') };
}

function ensureWebhookServer() {
  if (!listener) {
    const { server, ready } = createWebhookServer((id, event) =>
      commitExternalEvents(id, event, [{ id: event.id, payload: event.payload }]),
    );
    listener = {
      server,
      ready: ready.catch(() => {
        if (listener?.server === server) listener = null;
        throw new Error('No se pudo abrir el webhook en 127.0.0.1:17767');
      }),
    };
  }
  return listener.ready;
}

async function prepareTrigger(trigger, allowed) {
  if (!EXTERNAL_TYPES.has(trigger?.type)) return null;
  if (!allowed) {
    throw validation('Crea la rutina externa desde el editor del agente y elige una conversación con historial');
  }
  if (trigger.type === 'webhook') {
    await ensureWebhookServer();
    return {};
  }
  return { account: (await triggerAccount(trigger)).key };
}

function registerTrigger(doc, trigger, id, { account }) {
  if (trigger.type === 'webhook') {
    if (
      Object.values(doc.tasks).some(
        (task) => task.status === 'pending' && task.trigger?.type === 'webhook' && task.trigger.path === trigger.path,
      )
    ) {
      throw validation('Ya existe un webhook para esa ruta');
    }
    registerWebhook(trigger.path, id);
  } else {
    doc.trigger_state ||= {};
    doc.trigger_state[id] = { account };
  }
  for (const key of Object.keys(doc.trigger_state || {})) {
    if (!doc.tasks[key] && key !== id) delete doc.trigger_state[key];
  }
}

const COVERAGE_LOST = 'El cursor de Gmail venció. La cobertura no está garantizada: revisa el correo antes de volver a crear la rutina.';
const SOURCE_UNAVAILABLE = 'No se pudo comprobar el origen. Revisa la conexión en Complementos.';

async function pollSource(task, checkpoint, stillActive) {
  const { trigger, id } = task;
  try {
    const { account, key } = await triggerAccount(trigger);
    if (!stillActive()) return;
    if (key !== checkpoint?.account) {
      await noteExternalIssue(id, trigger, 'La cuenta de la rutina no coincide con la conectada en Complementos.');
      return;
    }
    if (checkpoint.pending?.length) {
      if (!(checkpoint.next_drain_at > Date.now()))
        await commitExternalEvents(id, trigger, [], { account: key });
      return;
    }
    const read = trigger.type === 'email_received' ? pollMail : pollDrive;
    const { cursor, items } = await read(trigger, checkpoint.cursor, account, task.created_at);
    if (!cursor) throw new Error('El proveedor no devolvió un cursor');
    if (key !== (await triggerAccount(trigger)).key) {
      if (stillActive()) await noteExternalIssue(id, trigger, 'La cuenta de la rutina cambió durante la comprobación.');
      return;
    }
    if (!stillActive()) return;
    await commitExternalEvents(
      id,
      trigger,
      items.map((item) => ({ id: item.id, payload: JSON.stringify(item) })),
      { cursor, account: key },
    );
  } catch (err) {
    if (stillActive()) await noteExternalIssue(id, trigger, err?.code === 'external_trigger_cursor_expired'
      ? COVERAGE_LOST : SOURCE_UNAVAILABLE).catch(() => console.warn('No se pudo registrar la pérdida de cobertura del disparador.'));
  }
}

function poll() {
  const state = shared.state;
  const active = timer;
  if (!state || !active) return;
  if (running) return running;
  const stillActive = () => active === timer && shared.state === state;
  running = (async () => {
    const doc = await state.harness.snapshot(state.TasksDoc, ctx());
    if (doc === undefined) return;
    const pending = Object.values(doc.tasks || {}).filter((task) =>
      task.status === 'pending' && !task.paused && EXTERNAL_TYPES.has(task.trigger?.type));
    if (!stillActive()) return;
    if (pending.some((task) => task.trigger.type === 'webhook')) await ensureWebhookServer().catch(() => console.warn('No se pudo abrir el servidor de webhooks.'));
    for (const task of pending) {
      if (!stillActive()) return;
      if (task.trigger.type !== 'webhook') await pollSource(task, doc.trigger_state?.[task.id], stillActive);
    }
  })()
    .catch(() => console.warn('Falló la revisión de disparadores externos.'))
    .finally(() => {
      running = null;
    });
  return running;
}

function start() {
  if (timer) return;
  timer = setInterval(poll, POLL_MS);
  timer.unref();
  poll();
}

function stop() {
  clearInterval(timer);
  timer = null;
  if (listener) {
    listener.server.close();
    listener.server.closeAllConnections();
    listener = null;
  }
}

module.exports = { start, stop, poll, prepareTrigger, registerTrigger };
