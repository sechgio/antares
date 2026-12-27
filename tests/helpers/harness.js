const fs = require('node:fs');
const os = require('node:os');
const path = require('path');
const { EventEmitter } = require('events');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const counters = { passed: 0, failed: 0 };

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

function redirectUserData(root) {
  const envKey = process.platform === 'win32' ? 'LOCALAPPDATA' : process.platform === 'darwin' ? 'HOME' : 'XDG_DATA_HOME';
  const previous = process.env[envKey];
  process.env[envKey] = root;
  const base = process.platform === 'darwin' ? path.join(root, 'Library', 'Application Support') : root;
  return {
    path: path.join(base, 'Antares'),
    restore() {
      if (previous === undefined) delete process.env[envKey];
      else process.env[envKey] = previous;
    },
  };
}

function assert(condition, message) {
  if (condition) {
    console.log(`  ✓ ${message}`);
    counters.passed += 1;
  } else {
    console.error(`  ✗ ${message}`);
    counters.failed += 1;
  }
}

function assertActionsPinned(source, label) {
  const actionRefs = [...source.matchAll(/uses:\s+actions\/[^@\s]+@([^\s#]+)/g)].map((match) => match[1]);
  assert(actionRefs.length > 0, `${label} uses GitHub-maintained actions`);
  assert(
    actionRefs.every((ref) => /^[0-9a-f]{40}$/.test(ref)),
    `${label} pins every GitHub action to a full commit SHA`,
  );
}

function assertOrExit(condition, message) {
  if (!condition) {
    console.error(`[FAIL] ${message}`);
    process.exit(1);
  }
}

function eq(actual, expected, message) {
  assert(actual === expected, `${message} (esperado: ${JSON.stringify(expected)}, actual: ${JSON.stringify(actual)})`);
}

function finish() {
  console.log(`\n${'='.repeat(50)}`);
  console.log(`Results: ${counters.passed} passed, ${counters.failed} failed`);
  console.log('='.repeat(50));
  if (counters.failed > 0) process.exit(1);
}

async function flushAsyncTurns(turns = 1) {
  for (let i = 0; i < turns; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function waitFor(predicate, maxTurns = 500) {
  for (let i = 0; i < maxTurns; i += 1) {
    if (predicate()) return true;
    await flushAsyncTurns();
  }
  return false;
}

function _resolveRepoModule(spec) {
  if (path.isAbsolute(spec)) return require.resolve(spec);
  try {
    return require.resolve(spec);
  } catch {
    return require.resolve(path.join(REPO_ROOT, spec));
  }
}

function stubModule(spec, exports) {
  const resolved = _resolveRepoModule(spec);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  return resolved;
}

function evictModule(spec) {
  delete require.cache[_resolveRepoModule(spec)];
}

function stubPublicDns() {
  const Module = require('node:module');
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'node:dns') {
      return { promises: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] } };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
}

function stubAutoimgUserData(userData) {
  const Module = require('node:module');
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') {
      return {
        app: { getName: () => 'antares', getPath: () => userData },
        safeStorage: {
          isEncryptionAvailable: () => true,
          encryptString: (text) => Buffer.from(text, 'utf8'),
          decryptString: (buf) => buf.toString('utf8'),
        },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
}

function clearAutoimgModules() {
  for (const key of Object.keys(require.cache)) {
    if (key.includes(`${path.sep}electron${path.sep}autoimg-`)) {
      delete require.cache[key];
    }
  }
}

function stubBackendCommand(exports = {}) {
  return stubModule('electron/backend-command.js', {
    getBackendCommand: () => ({ cmd: 'python', args: [] }),
    ...exports,
  });
}

const BACKEND_READY_LINE = '{"jsonrpc":"2.0","method":"ready","params":{"status":"ok"}}\n';

function emitBackendReady(proc) {
  proc.stdout.emit('data', Buffer.from(BACKEND_READY_LINE));
}

function makeFakeProc({ pid = 12345, closeOnKill = true, ready = true } = {}) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdin = new EventEmitter();
  proc.stdin.end = () => {};
  proc.stdin.write = () => true;
  proc.killed = false;
  proc.pid = pid;
  proc.kill = () => {
    proc.killed = true;
    if (closeOnKill) setImmediate(() => proc.emit('close', 1, null));
  };
  if (ready) process.nextTick(() => emitBackendReady(proc));
  return proc;
}

function patchSpawn(impl) {
  const childProcess = require('child_process');
  const originalSpawn = childProcess.spawn;
  const originalExecFile = childProcess.execFile;
  const state = {
    count: 0,
    restore: () => {
      childProcess.spawn = originalSpawn;
      childProcess.execFile = originalExecFile;
    },
  };
  childProcess.execFile = (command, ...args) => {
    if (command !== 'taskkill') return originalExecFile(command, ...args);
    const callback = args.at(-1);
    if (typeof callback === 'function') process.nextTick(callback, null, '', '');
    return new EventEmitter();
  };
  childProcess.spawn = (...args) => {
    state.count += 1;
    return impl(...args);
  };
  return state;
}

function installInertTimers({
  isInert = (delay) => delay === 30_000 || delay === 60_000,
  fastForward = true,
  fakeInterval = false,
  onInert = null,
  onClear = null,
} = {}) {
  const inertTimers = new Set();
  const original = {
    setTimeout: global.setTimeout,
    clearTimeout: global.clearTimeout,
    setInterval: global.setInterval,
    clearInterval: global.clearInterval,
  };
  const state = { inertTimers, activeInterval: null, original };

  global.setTimeout = (fn, delay, ...args) => {
    if (isInert(delay)) {
      const timer = { fn, delay, args };
      inertTimers.add(timer);
      if (onInert) onInert(timer);
      return timer;
    }
    return original.setTimeout(fn, fastForward ? 0 : delay, ...args);
  };
  global.clearTimeout = (timer) => {
    if (inertTimers.has(timer)) {
      inertTimers.delete(timer);
      if (onClear) onClear(timer);
      return undefined;
    }
    return original.clearTimeout(timer);
  };
  global.setInterval = (fn, delay, ...args) => {
    state.activeInterval = fakeInterval ? { fn, delay, args } : original.setInterval(fn, delay, ...args);
    return state.activeInterval;
  };
  global.clearInterval = (timer) => {
    if (timer === state.activeInterval) state.activeInterval = null;
    return original.clearInterval(timer);
  };
  state.restore = () => {
    global.setTimeout = original.setTimeout;
    global.clearTimeout = original.clearTimeout;
    global.setInterval = original.setInterval;
    global.clearInterval = original.clearInterval;
  };
  return state;
}

async function runCases(cases) {
  let failed = false;
  for (const [name, run] of Object.entries(cases)) {
    try {
      await run();
      console.log(`[PASS] ${name}`);
    } catch (error) {
      failed = true;
      console.error(`[FAIL] ${name}`, error);
    }
  }
  if (failed) process.exitCode = 1;
}

module.exports = {
  runCases,
  makeTempDir,
  redirectUserData,
  assert,
  assertActionsPinned,
  assertOrExit,
  eq,
  counters,
  finish,
  flushAsyncTurns,
  waitFor,
  stubModule,
  stubPublicDns,
  evictModule,
  stubAutoimgUserData,
  clearAutoimgModules,
  stubBackendCommand,
  emitBackendReady,
  makeFakeProc,
  patchSpawn,
  installInertTimers,
};
