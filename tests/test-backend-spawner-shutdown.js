const { EventEmitter } = require('events');
const childProcess = require('child_process');

const {
  assert, finish, stubBackendCommand, evictModule, makeFakeProc, patchSpawn,
} = require('./helpers/harness');

async function run() {
  console.log('Testing backend spawner shutdown path...\n');

  stubBackendCommand();

  const originalExecFileSync = childProcess.execFileSync;
  const originalExecFile = childProcess.execFile;
  const originalPlatform = process.platform;
  let syncTaskkillCalls = 0;
  let asyncTaskkillCalls = 0;

  Object.defineProperty(process, 'platform', { value: 'win32' });

  let proc;
  const spawn = patchSpawn(() => {
    proc = makeFakeProc({ pid: 54321 + spawn.count, closeOnKill: false });
    return proc;
  });

  childProcess.execFileSync = () => {
    syncTaskkillCalls++;
  };
  childProcess.execFile = (_cmd, _args, _opts, callback) => {
    asyncTaskkillCalls++;
    callback?.(null);
    return new EventEmitter();
  };

  evictModule('electron/backend-spawner.js');
  const {
    startPythonBackend,
    killPython,
    manualRestart,
    isReady,
  } = require('../electron/backend-spawner.js');

  try {
    await startPythonBackend(true);
    killPython();

    assert(syncTaskkillCalls === 0, 'Shutdown should not use blocking taskkill');
    assert(asyncTaskkillCalls === 1, 'Shutdown should schedule taskkill asynchronously on Windows');

    const spawnBefore = spawn.count;
    const restarted = await manualRestart(true, { force: true });
    assert(restarted === false, 'manualRestart aborts when shutdown is in progress');
    assert(!isReady(), 'backend stays not-ready after quit + aborted restart');
    assert(spawn.count === spawnBefore, 'manualRestart does not spawn after killPython');

    evictModule('electron/backend-spawner.js');
    const graceful = require('../electron/backend-spawner.js');
    await graceful.startPythonBackend(true);
    let ended = false;
    proc.stdin.end = () => { ended = true; };
    const closing = graceful.killPython(2500);
    assert(ended && !proc.killed, 'Cierra stdin antes de esperar la limpieza del backend');
    proc.emit('close', 0, null);
    await closing;
    assert(!proc.killed && asyncTaskkillCalls === 1, 'Un cierre limpio no ejecuta taskkill');

    evictModule('electron/backend-spawner.js');
    const stuck = require('../electron/backend-spawner.js');
    await stuck.startPythonBackend(true);
    await stuck.killPython(1);
    assert(proc.killed && asyncTaskkillCalls === 2, 'Finaliza el backend si se agota el tiempo de cierre');
  } finally {
    spawn.restore();
    childProcess.execFileSync = originalExecFileSync;
    childProcess.execFile = originalExecFile;
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  }

  finish();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
