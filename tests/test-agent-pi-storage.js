'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const runtime = require('../electron/agent-runtime');
const { conversation, ctx } = require('../electron/agent-shared');
const { selectPiStorage } = require('../electron/agent-pi-storage');

const bridge = async (method) => {
  if (method === 'agent_internal_tools') return { tools: [] };
  if (method === 'agent_internal_provider') return { style: 'openai_chat', base_url: 'http://unused', api_key: 'test' };
  if (method === 'agent_internal_approvals_pending') return { approvals: [] };
  if (method === 'agent_internal_artifacts') return { artifacts: [], questions: [], context: {} };
  if (method === 'agent_internal_memory_context') return { context: '' };
  if (method === 'agent_internal_mentions') return { modules: [], unknown: [], ambiguous: [] };
  return require('./helpers/session-cleanup')(method);
};

function schema(file, version) {
  const db = new DatabaseSync(file, { readOnly: version === undefined });
  try {
    if (version !== undefined) db.prepare('UPDATE durable_schema SET version = ?').run(version);
    return db.prepare('SELECT version FROM durable_schema').get().version;
  } finally {
    db.close();
  }
}

async function write(conv, text) {
  await conv.submit({ type: 'write', entry: { kind: 'test.migration', data: { text } } }, ctx());
  await conv.waitForIdle(ctx());
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-pi-storage-'));
  const dbPath = path.join(dir, 'agent.sqlite');
  const options = { dir, dbPath, bridge, skipImport: true, retry: { baseDelayMs: 1 } };
  const legacyOptions = { ...options, upgradeStorage: false };
  const { fauxProvider, fauxAssistantMessage } = await import('@earendil-works/pi-ai');
  const faux = fauxProvider();
  runtime._internal._providerOverrides.set('faux', faux.provider);
  try {
    await runtime.open(legacyOptions);
    const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    const conv = await conversation(session.id);
    const due = new Date(Date.now() + 3600000).toISOString();
    const { scheduled } = await runtime.handlers.agent_tasks_save({
      session_id: session.id,
      content: 'Revisar el archivo',
      due_at: due,
      timezone: 'America/Lima',
    });
    const read = async () => {
      const current = await conversation(session.id);
      const history = await current.entries({}, 100, undefined, ctx());
      const tasks = await runtime.handlers.agent_tasks_list({ session_id: session.id });
      return { history, tasks };
    };
    await write(conv, 'Historial anterior');
    const baseline = await read();
    assert.ok(JSON.stringify(baseline.history).includes('Historial anterior'));
    assert.ok(JSON.stringify(baseline.tasks).includes(scheduled.id));
    await runtime.shutdown();

    await runtime.open(legacyOptions);
    assert.equal(schema(dbPath), 1);
    assert.deepEqual(await read(), baseline);

    const active = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    const running = Promise.withResolvers();
    faux.setResponses([
      (_context, { signal }) => {
        running.resolve();
        return new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve(fauxAssistantMessage('Cierre', { stopReason: 'aborted' })), {
            once: true,
          });
        });
      },
    ]);
    const inFlight = await conversation(active.session.id);
    const original = await inFlight.submit({ type: 'input', content: 'Turno en curso', requestId: 'in-flight' }, ctx());
    await Promise.race([
      running.promise,
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error('El motor anterior no empezó el turno')), 5000).unref();
      }),
    ]);
    const queued = await inFlight.submit(
      { type: 'input', content: 'Mensaje pendiente', requestId: 'queued', whenBusy: 'followUp' },
      ctx(),
    );
    await runtime.shutdown();

    faux.setResponses([fauxAssistantMessage('Turno recuperado'), fauxAssistantMessage('Cola recuperada')]);
    const state = await runtime.open(options);
    assert.equal(schema(dbPath), 3);
    assert.deepEqual(await read(), baseline);
    await (await conversation(active.session.id)).waitForIdle(ctx());
    for (const { id } of [original, queued]) {
      const submission = await state.harness.submission(id, ctx());
      assert.equal((await submission.wait(ctx())).status, 'done');
    }
    const { messages } = await runtime.handlers.agent_messages_list({ session_id: active.session.id });
    assert.equal(messages.filter(({ content }) => content === 'Turno en curso').length, 1);
    assert.equal(messages.filter(({ content }) => content === 'Mensaje pendiente').length, 1);
    assert.ok(messages.some(({ content }) => content === 'Cola recuperada'));
    const backup = fs.readdirSync(dir).find((name) => name.startsWith('pi-durable-1.0.4-'));
    assert.equal(schema(path.join(dir, backup, 'agent.sqlite')), 1);
    await write(await conversation(session.id), 'Historial nuevo');
    const updated = await read();
    assert.ok(JSON.stringify(updated.history).includes('Historial nuevo'));
    await runtime.shutdown();

    await runtime.open(legacyOptions);
    assert.equal(schema(dbPath), 3);
    assert.deepEqual(await read(), updated);
    await runtime.shutdown();

    assert.equal(schema(dbPath, 99), 99);
    assert.throws(() => selectPiStorage(dbPath), /Formato de Pi Durable no admitido: 99/);
    assert.equal(schema(dbPath), 99);
    console.log('Conservación de conversaciones, tareas y formatos de Pi Durable verificada');
  } finally {
    await runtime.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const timeout = setTimeout(() => {
  console.error('La prueba de migración no terminó');
  process.exit(1);
}, 20_000);

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => clearTimeout(timeout));
