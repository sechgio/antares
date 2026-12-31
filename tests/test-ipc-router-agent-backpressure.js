'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { loadIpcRouter } = require('./helpers/ipc-router');

const memory = 'agent_internal_memory_context';
const artifacts = 'agent_internal_artifacts';
const approvals = 'agent_internal_approvals_pending';

function fixture(t, blockedWrites = 1) {
  const writes = [];
  const proc = Object.assign(new EventEmitter(), {
    pid: 1001,
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    stdin: new EventEmitter(),
  });
  proc.stdin.write = (line) => {
    writes.push(JSON.parse(line));
    return writes.length > blockedWrites;
  };
  let pending = 0;
  let current = proc;
  const router = loadIpcRouter({
    backend: {
      getProcess: () => current,
      incrementPendingRequests: () => {
        pending++;
      },
      decrementPendingRequests: () => {
        pending--;
      },
    },
  });
  const reply = (index) => {
    const { id, method } = writes[index];
    proc.stdout.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result: method }) + '\n'));
  };
  t.after(() => proc.emit('close'));
  return {
    proc,
    writes,
    reply,
    router,
    pending: () => pending,
    replace: (next) => {
      current = next;
    },
  };
}

test('la presión de memoria solo reintenta consultas del agente y respeta la espera indicada', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { proc, router, writes, reply } = fixture(t, 0);
  const status = 'agent_internal_approval_status';
  const provider = 'agent_internal_provider';
  const decide = 'agent_internal_approval_decide';
  const pressure = (index) => {
    const error = { category: 'MEMORY_PRESSURE', message: 'Memoria baja', details: { retry_after_ms: 2000, reason: 'memory_pressure' } };
    proc.stdout.emit('data', Buffer.from(JSON.stringify({ id: writes[index].id, error }) + '\n'));
  };
  const result = Promise.allSettled([status, provider, decide].map((method) => router._callBackend(method, {})));
  await new Promise(setImmediate);
  [0, 1, 2].forEach(pressure);
  await new Promise(setImmediate);
  t.mock.timers.tick(1999);
  await new Promise(setImmediate);
  assert.equal(writes.length, 3);
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.deepEqual(writes.map((r) => r.method), [status, provider, decide, status, provider]);
  reply(3);
  pressure(4);
  const [checked, unavailable, mutation] = await result;
  assert.equal(checked.value, status);
  assert.equal(unavailable.reason.category, 'MEMORY_PRESSURE');
  assert.equal(mutation.reason.category, 'MEMORY_PRESSURE');
});

test('una pausa breve conserva el orden de las consultas y envía una mutación una sola vez', async (t) => {
  const { proc, writes, reply, router, pending } = fixture(t, 2);
  const methods = ['panel_aviso_corte_compute_match', 'version', 'theme_save', 'theme_get'];
  const results = Promise.allSettled(methods.map((method) => router._callBackend(method, {})));
  await new Promise(setImmediate);
  assert.equal(pending(), 4);
  assert.equal(writes.length, 1);
  proc.stdin.emit('drain');
  assert.equal(writes.length, 2);
  proc.stdin.emit('drain');
  proc.stdin.emit('drain');
  assert.deepEqual(writes.map((request) => request.method), methods);
  for (const i of [2, 3, 0, 1]) reply(i);
  assert.deepEqual(await results, methods.map((value) => ({ status: 'fulfilled', value })));
  assert.equal(pending(), 0);
  assert.equal(proc.stdin.listenerCount('drain'), 0);
});

test('la saturación prolongada libera el cupo y un drain tardío no ejecuta la mutación', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { proc, router, writes, reply, pending } = fixture(t);
  const first = router._sendRequest('formats', {});
  const blocked = assert.rejects(router._sendRequest('theme_save', {}), {
    category: 'CAPACITY_EXCEEDED',
    details: { reason: 'ipc_stdin_backpressure', retryable: true, pending: 1, limit: 1 },
  });
  assert.equal(pending(), 2);
  t.mock.timers.tick(250);
  await blocked;
  assert.equal(pending(), 1);
  proc.stdin.emit('drain');
  assert.equal(writes.length, 1);
  reply(0);
  await first;
  const next = router._sendRequest('theme_save', {});
  reply(1);
  assert.equal(await next, 'theme_save');
  assert.equal(pending(), 0);
});

test('un segundo chat espera al contexto de memoria y conserva el orden tras dos pausas', async (t) => {
  const { proc, writes, reply, router, pending } = fixture(t, 2);
  const methods = [memory, artifacts, approvals];
  const results = Promise.allSettled(
    methods.map((method) => router._callBackend(method, { session_id: method === memory ? 'a' : 'b' })),
  );
  await new Promise(setImmediate);
  assert.deepEqual(
    writes.map((r) => r.method),
    [memory],
  );
  assert.equal(pending(), 3);
  assert.equal(proc.stdin.listenerCount('drain'), 1);
  await assert.rejects(router._sendRequest('formats', {}), {
    category: 'CAPACITY_EXCEEDED',
    details: { reason: 'ipc_stdin_backpressure', retryable: true, pending: 1, limit: 1 },
  });
  proc.stdin.emit('drain');
  assert.deepEqual(
    writes.map((r) => r.method),
    [memory, artifacts],
  );
  proc.stdin.emit('drain');
  assert.deepEqual(
    writes.map((r) => r.method),
    methods,
  );
  assert.equal(new Set(writes.map((r) => r.id)).size, 3);
  for (const i of [2, 0, 1]) reply(i);
  assert.deepEqual(
    await results,
    methods.map((value) => ({ status: 'fulfilled', value })),
  );
  assert.equal(pending(), 0);
});

test('las solicitudes en espera ocupan cupo y una escritura caducada nunca se ejecuta', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { proc, router, pending, writes, reply } = fixture(t);
  const { maxPendingPerMethod } = router._getPendingRequestLimits();
  const first = router._sendRequest(memory, {});
  const queued = Promise.allSettled(
    Array.from({ length: maxPendingPerMethod }, () => router._sendRequest('agent_internal_memory_share', {})),
  );
  await assert.rejects(router._sendRequest('agent_internal_memory_share', {}), {
    category: 'CAPACITY_EXCEEDED',
    details: {
      reason: 'ipc_method_pending_limit',
      retryable: true,
      pending: maxPendingPerMethod,
      limit: maxPendingPerMethod,
    },
  });
  reply(0);
  await first;
  t.mock.timers.tick(30_001);
  for (const result of await queued) assert.match(result.reason.message, /IPC timeout/);
  assert.equal(pending(), 0);
  proc.stdin.emit('drain');
  assert.equal(writes.length, 1);
  const next = router._sendRequest(artifacts, {});
  reply(1);
  assert.equal(await next, artifacts);
});

test('una señal tardía del proceso anterior no envía la operación a ninguno de los dos procesos', async (t) => {
  const { proc, router, writes, pending, replace, reply } = fixture(t);
  const first = router._sendRequest(memory, {});
  const queued = router._sendRequest('agent_internal_memory_share', {});
  reply(0);
  await first;
  const write = t.mock.fn(() => true);
  replace({ stdin: { write } });
  proc.stdin.emit('drain');
  await assert.rejects(queued, /process changed/);
  assert.equal(writes.length, 1);
  assert.equal(write.mock.callCount(), 0);
  assert.equal(pending(), 0);
});

for (const event of ['error', 'close', 'exit']) {
  test(`un ${event} libera los turnos pendientes sin reenviarlos`, async (t) => {
    const { proc, router, pending, writes } = fixture(t);
    const requests = Promise.allSettled(
      [memory, artifacts, approvals, 'theme_save'].map((method) => router._sendRequest(method, {})),
    );
    assert.equal(pending(), 4);
    if (event === 'error') proc.stdin.emit('error', new Error('EPIPE'));
    else proc.emit(event);
    for (const result of await requests) {
      assert.equal(result.status, 'rejected');
      assert.match(result.reason.message, /EPIPE|process exited/);
    }
    assert.equal(pending(), 0);
    assert.equal(proc.stdin.listenerCount('drain'), 0);
    proc.stdin.emit('drain');
    assert.equal(writes.length, 1);
  });
}
