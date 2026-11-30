'use strict';

const { createHash } = require('node:crypto');
const { shared, ctx } = require('./agent-shared');
const { pollMail, mailContext } = require('./agent-mail-watcher');
const { pollDrive, driveContext } = require('./agent-drive-watcher');
const { createWebhookServer } = require('./agent-webhook');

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
      require('./agent-tasks').commitExternalEvents(id, event, [{ id: event.id, payload: event.payload }]),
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

function poll() {
  const state = shared.state;
  const active = timer;
  if (!state || !active || running) return;
  running = (async () => {
    const doc = await state.harness.snapshot(state.TasksDoc, ctx());
    const pending = Object.values(doc.tasks || {}).filter((task) => task.status === 'pending' && task.trigger);
    if (active !== timer) return;
    if (pending.some((task) => task.trigger.type === 'webhook')) await ensureWebhookServer().catch(() => {});
    for (const task of pending) {
      if (active !== timer) return;
      const trigger = task.trigger;
      if (trigger.type !== 'email_received' && trigger.type !== 'drive_file_added') continue;
      try {
        const checkpoint = doc.trigger_state?.[task.id];
        const { account, key } = await triggerAccount(trigger);
        if (key !== checkpoint?.account) continue;
        const read = trigger.type === 'email_received' ? pollMail : pollDrive;
        const { cursor, items } = await read(trigger, checkpoint.cursor, account, task.created_at);
        if (!cursor) throw new Error('El proveedor no devolvió un cursor');
        if (key !== (await triggerAccount(trigger)).key) continue;
        if (active !== timer || shared.state !== state) return;
        await require('./agent-tasks').commitExternalEvents(
          task.id,
          trigger,
          items.map((item) => ({ id: item.id, payload: JSON.stringify(item) })),
          { cursor, account: key },
        );
      } catch {
        // El cursor durable sigue vigente si falla la lectura o el commit.
      }
    }
  })()
    .catch(() => {})
    .finally(() => {
      running = null;
    });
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

module.exports = { start, stop, poll, triggerAccount, ensureWebhookServer };
