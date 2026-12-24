const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  stubBackendCommand,
  stubModule,
  evictModule,
  patchSpawn,
  makeFakeProc,
  emitBackendReady,
  flushAsyncTurns,
  installInertTimers,
} = require('./helpers/harness');

function fixture(t, { holdFirst = false } = {}) {
  stubBackendCommand();
  stubModule('electron', { app: { isPackaged: true }, dialog: {}, ipcMain: { handle() {} } });
  stubModule('electron/window-manager', { getMainWindow: () => null, getIsDev: () => false });
  const writes = [];
  const spawn = patchSpawn(() => {
    const proc = makeFakeProc({ pid: 20000 + spawn.count, closeOnKill: false, ready: !holdFirst || spawn.count > 1 });
    proc.stdin.write = (line) => {
      const { id, method } = JSON.parse(line);
      writes.push([proc.pid, method]);
      if (spawn.count > 1) {
        setImmediate(() => proc.stdout.emit('data', Buffer.from(JSON.stringify({ id, result: method }) + '\n')));
      }
      return true;
    };
    return proc;
  });
  const timers = installInertTimers({ isInert: () => true, fakeInterval: true });
  evictModule('electron/backend-spawner');
  evictModule('electron/ipc-router');
  const backend = require('../electron/backend-spawner');
  const router = require('../electron/ipc-router');
  t.after(() => {
    backend.killPython();
    timers.restore();
    spawn.restore();
  });
  return { backend, router, writes, spawn, timers: timers.inertTimers };
}

test('el aviso de inicio del proceso reemplazado no degrada al sucesor', async (t) => {
  const { backend } = fixture(t, { holdFirst: true });
  const starting = backend.startPythonBackend(true);
  const old = backend.getProcess();
  assert.equal(await backend.manualRestart(true, { force: true }), true);
  old.stdout.emit(
    'data',
    Buffer.from('{"method":"ready","params":{"status":"degraded","failed_handler_modules":["canvas"]}}\n'),
  );
  await starting;
  assert.equal(backend.isReady(), true);
  assert.deepEqual(backend.getReadyDegraded(), { degraded: false, failedHandlerModules: [] });
});

test('una salida justo después del aviso de inicio no publica un proceso muerto como listo', async (t) => {
  const { backend, timers, spawn } = fixture(t, { holdFirst: true });
  const starting = backend.startPythonBackend(true);
  const old = backend.getProcess();
  emitBackendReady(old);
  old.emit('exit', 1, null);
  await flushAsyncTurns(2);
  assert.equal(backend.isReady(), false);
  const retry = [...timers].find((timer) => timer.delay === 1000);
  assert.ok(retry);
  retry.fn();
  await starting;
  old.emit('close', 1, null);
  assert.equal(backend.isReady(), true);
  assert.equal(spawn.count, 2);
});

test('el cierre tardío de A no reinicia B ni contamina su diagnóstico', async (t) => {
  const { backend, spawn, timers } = fixture(t);
  await backend.startPythonBackend(true);
  const old = backend.getProcess();
  assert.equal(await backend.manualRestart(true, { force: true }), true);
  const current = backend.getProcess();
  assert.notEqual(old, current);
  old.stderr.emit('data', Buffer.from('mensaje anterior\n'));
  old.stdin.emit('close');
  old.emit('exit', 1, null);
  old.emit('close', 1, null);
  await flushAsyncTurns(2);
  assert.equal(backend.isReady(), true);
  assert.equal(backend.getProcess(), current);
  assert.equal(backend.getStderrTail(), '');
  assert.equal(backend.getHealthStatus().restarts_total, 1);
  assert.equal(
    [...timers].some((timer) => timer.delay === 1000),
    false,
  );
  assert.equal(spawn.count, 2);
});

test('entre exit y close la lectura espera al sucesor y la mutación no se repite', async (t) => {
  const { backend, router, spawn, writes, timers } = fixture(t);
  await backend.startPythonBackend(true);
  const old = backend.getProcess();
  const reading = router._callBackend('version', {});
  const saving = assert.rejects(router._callBackend('theme_save', {}), /process exited/);
  await flushAsyncTurns(2);
  old.emit('exit', 1, null);
  await saving;
  await flushAsyncTurns(2);
  assert.deepEqual(writes, [
    [old.pid, 'version'],
    [old.pid, 'theme_save'],
  ]);
  assert.equal(backend.isReady(), false);
  assert.equal(backend.getPendingRequestCount(), 0);
  old.emit('close', 1, null);
  const retries = [...timers].filter((timer) => timer.delay === 1000);
  assert.equal(retries.length, 1);
  retries[0].fn();
  assert.equal(await reading, 'version');
  assert.equal(spawn.count, 2);
  assert.equal(writes.length, 3);
  assert.deepEqual(writes[2], [backend.getProcess().pid, 'version']);
  assert.equal(backend.getPendingRequestCount(), 0);
});

test('un proceso que pierde stdin sin salir se reemplaza una sola vez', async (t) => {
  const { backend, router, spawn, timers } = fixture(t);
  await backend.startPythonBackend(true);
  const old = backend.getProcess();
  old.stdin.emit('error', new Error('write EOF'));
  old.stdin.emit('close');
  const reading = router._callBackend('version', {});
  const retries = [...timers].filter((timer) => timer.delay === 1000);
  assert.equal(retries.length, 1);
  retries[0].fn();
  assert.equal(await reading, 'version');
  assert.equal(old.killed, true);
  old.emit('exit', 1, null);
  assert.equal(backend.isReady(), true);
  assert.equal(spawn.count, 2);
  assert.equal(backend.getHealthStatus().restarts_total, 1);
});

for (const signal of ['error', 'close']) {
  test(`stdin emite ${signal} antes de exit y las lecturas esperan un único sucesor`, async (t) => {
    const { backend, router, spawn, writes, timers } = fixture(t);
    await backend.startPythonBackend(true);
    const old = backend.getProcess();
    const write = old.stdin.write;
    old.stdin.write = (line) => {
      write(line);
      return false;
    };
    const transfer = router._callBackend('db_validate_mapping', {});
    const reading = router._callBackend('version', {});
    const saving = assert.rejects(router._callBackend('theme_save', {}), /stdin write failed/);
    await flushAsyncTurns(2);
    old.stdin.emit(signal, new Error('write EOF'));
    await saving;
    await flushAsyncTurns(2);
    assert.deepEqual(writes, [[old.pid, 'db_validate_mapping']]);
    assert.equal(backend.isReady(), false);
    old.emit('exit', 1, null);
    old.emit('close', 1, null);
    const retries = [...timers].filter((timer) => timer.delay === 1000);
    assert.equal(retries.length, 1);
    retries[0].fn();
    assert.deepEqual(await Promise.all([transfer, reading]), ['db_validate_mapping', 'version']);
    assert.equal(spawn.count, 2);
    assert.equal(backend.getPendingRequestCount(), 0);
    assert.deepEqual(
      writes.slice(1).map(([pid]) => pid),
      [backend.getProcess().pid, backend.getProcess().pid],
    );
  });
}
