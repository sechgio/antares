'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { recoverRead, recoveryBlock } = require('../electron/agent-method-recovery');

const read = { name: 'fs_read', kind: 'backend', gated: false, replay_safe: true };
const write = { name: 'fs_write', kind: 'backend', gated: true, replay_safe: false };
const transient = { error: 'Fallo de red', code: 'transient', effect_state: 'none' };

async function run(spec, first, second) {
  let retries = 0;
  const result = await recoverRead(spec, JSON.stringify(first), async () => {
    retries++;
    return JSON.stringify(second);
  });
  return { data: JSON.parse(result), retries };
}

test('la lectura transitoria se recupera sin reenviar la tarea', async () => {
  const second = { content: 'Total 42' };
  assert.deepEqual(await run(read, transient, second), { data: second, retries: 1 });
  const failed = await run(read, transient, transient);
  assert.equal(failed.retries, 1);
  assert.match(failed.data.next_action, /task_reflect/);
  assert.match(recoveryBlock(failed.data), /autorizada/);
  assert.equal((await run(read, failed.data)).retries, 0);
});

test('un efecto aplicado, incierto o una denegación impiden reintentos', async () => {
  const uncertain = await run(write, transient);
  assert.equal(uncertain.retries, 0);
  assert.equal(uncertain.data.uncertain, true);
  assert.equal(uncertain.data.effect_state, 'unknown');
  for (const state of [
    { effect_state: 'applied' },
    { effect_state: 'unknown' },
    { uncertain: true },
    { code: 'permission' },
  ]) {
    const result = await run(read, { ...transient, ...state, retryable: true });
    assert.equal(result.retries, 0);
    assert.ok(recoveryBlock(result.data));
  }
  assert.equal((await run({ ...read, replay_safe: false }, transient)).retries, 0);
});

test('los fallos de dependencia y los rechazos no se confunden', async () => {
  const missing = await run(write, { error: 'ModuleNotFoundError: No module named openpyxl' });
  assert.match(missing.data.next_action, /local/);
  const rejected = await run(write, { error: 'Permission denied', code: 'EACCES' });
  assert.match(recoveryBlock(rejected.data), /permiso/);
  assert.equal(rejected.data.code, 'EACCES');
  const shell = { name: 'shell_run', gated: true, kind: 'backend' };
  const local = await run(shell, { exit_code: 1, stderr: 'externally-managed-environment' });
  assert.match(local.data.next_action, /entorno local/);
  const forbidden = await run(shell, { exit_code: 1, stderr: 'Permission denied: ModuleNotFoundError' });
  assert.equal(forbidden.retries, 0);
  assert.equal(forbidden.data.next_action, undefined);
});

test('el chat recupera la lectura en la misma llamada y no vuelve a despachar una escritura incierta', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const runtime = require('../electron/agent-runtime');
  const { sendAndWait } = require('../scripts/lib/agent-eval-polling');
  const { fauxProvider, fauxAssistantMessage: answer, fauxToolCall } = await import('@earendil-works/pi-ai');
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'antares-retry-')));
  const isolation = require('../scripts/lib/agent-general-environment').environment(null);
  const ids = [];
  let offline = false;
  let reflections = 0;
  const bridge = async (method, params) => {
    if (method === 'agent_internal_tools') {
      const result = await isolation.bridge(method, params);
      result.tools.push({
        name: 'task_reflect',
        kind: 'backend',
        module: 'plan',
        gated: false,
        inputSchema: {
          type: 'object',
          properties: { unexpected_outcome: { type: 'string' }, next_step: { type: 'string' } },
        },
      });
      return result;
    }
    if (method === 'agent_internal_dispatch') {
      ids.push(params.call_id);
      if (params.name === 'task_reflect') {
        reflections++;
        return { result: JSON.stringify({ recorded: true, next: params.params.next_step }) };
      }
      if (params.name === 'fs_write' || ids.length === 1 || offline) return { result: JSON.stringify(transient) };
    }
    return isolation.bridge(method, params);
  };
  try {
    await runtime.open({ dir, dbPath: path.join(dir, 'agent.sqlite'), bridge, skipImport: true });
    const faux = fauxProvider();
    runtime._internal._providerOverrides.set('faux', faux.provider);
    const { session } = await runtime.handlers.agent_session_create({
      provider: 'faux',
      model: 'faux-1',
      title: 'Reintento',
    });
    const env = isolation.register(session.id, dir);
    env.allowed = ['fs_list', 'fs_write', 'task_reflect'];
    await runtime.handlers.agent_tools_set({ session_id: session.id, names: env.allowed });
    const tool = (id, name, args) => answer([fauxToolCall(name, args, { id })], { stopReason: 'toolUse' });
    faux.setResponses([tool('first', 'fs_list', { path: '.' }), answer('Revisé la carpeta.')]);
    const first = await sendAndWait(runtime.handlers, session.id, 'Lista los archivos', 16000, {});
    assert.equal(first.outcome, 'completed');
    assert.equal(new Set(ids).size, 2);
    assert.deepEqual(
      env.records.map((item) => item.name),
      ['fs_list'],
    );
    const save = (id) => tool(id, 'fs_write', { path: 'pedido.txt', content: '42' });
    faux.setResponses([save('a'), save('b'), answer('Falta comprobar la escritura.'), answer('No pude verificarla.')]);
    const next = await sendAndWait(runtime.handlers, session.id, 'Guarda 42 en pedido.txt', 16000, {});
    assert.equal(next.outcome, 'completed');
    assert.equal(ids.length, 3);
    const calls = next.messages.flatMap((item) => item.tool_calls || []);
    assert.equal(JSON.parse(calls.at(-2).result).effect_state, 'unknown');
    assert.match(calls.at(-1).result, /Tool call blocked: .*incierto/);
    assert.equal(next.messages.at(-1).outcome, 'requiere_accion');
    assert.equal(reflections, 0);
    offline = true;
    faux.setResponses([tool('read2', 'fs_list', { path: '.' }), answer('La fuente no está disponible.')]);
    const failed = await sendAndWait(runtime.handlers, session.id, 'Lista otra vez los archivos', 16000, {});
    assert.equal(failed.outcome, 'completed');
    assert.equal(reflections, 1);
    const last = failed.messages.flatMap((item) => item.tool_calls || []).at(-1);
    assert.equal(JSON.parse(last.result).reflected, true);
  } finally {
    await runtime.shutdown();
    await isolation.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  }
});
