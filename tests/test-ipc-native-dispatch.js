const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { stubModule } = require('./helpers/harness');
const { loadIpcRouter } = require('./helpers/ipc-router');
const { handleUbicacionesCall } = require('../electron/ubicaciones-handlers');

function fixture() {
  const registrations = new Map();
  const backendMethods = [];
  const child = new EventEmitter();
  child.pid = 7701;
  child.killed = false;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.write = (line) => {
    const req = JSON.parse(line);
    backendMethods.push(req.method);
    setImmediate(() => child.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: req.id, result: null }) + '\n'));
    return true;
  };

  const frame = { url: pathToFileURL(path.join(__dirname, '..', 'frontend', 'dist', 'index.html')).href };
  const sender = { id: 1, mainFrame: frame };
  const event = { sender, senderFrame: frame };
  const win = { webContents: sender, isDestroyed: () => false };

  let dispatch = handleUbicacionesCall;
  const agentCalls = [];
  stubModule('electron/dialog-handlers', { handleDialogCall: (...args) => dispatch(...args) });
  stubModule('electron/agent-handlers', {
    handleAgentCall(method, params) {
      agentCalls.push({ method, params });
      return { removed: 1 };
    },
  });
  const router = loadIpcRouter({
    electron: { ipcMain: { handle: (name, listener) => registrations.set(name, listener) } },
    backend: { getProcess: () => child },
    windowManager: { getMainWindow: () => win, getIsDev: () => false },
  });
  router.registerIpcHandlers();
  return {
    call: (method, params = {}) => registrations.get('ipc-call')(event, method, params),
    setNativeHandler: (native) => {
      dispatch = native;
    },
    backendMethods,
    agentCalls,
  };
}

async function main() {
  const { call, setNativeHandler, backendMethods, agentCalls } = fixture();
  await assert.rejects(call('dialog_files'), /Método nativo no soportado/);
  assert.deepEqual(backendMethods, [], 'A failed native dispatch must never fall through to Python');

  for (const value of [null, false, { handled: false, result: 'ordinary payload' }]) {
    setNativeHandler(async () => value);
    assert.deepEqual(await call('dialog_files'), value, 'Native payloads reach the renderer unchanged');
  }
  assert.deepEqual(backendMethods, [], 'Successful native returns do not enter the Python router');

  const params = { session_id: 'session-owning-grant', path: path.resolve(__dirname, 'fixture-workspace') };
  assert.deepEqual(await call('agent_context_remove_file', params), { removed: 1 });
  await assert.rejects(call('agent_context_remove_file', { ...params, path: ['invalid'] }), /no cumplen el esquema/);
  await assert.rejects(call('agent_context_remove_file', { ...params, extraPath: params.path }), /raw absolute paths not allowed/);
  await assert.rejects(call('agent_workspace_set', params), /raw absolute paths not allowed/);
  assert.deepEqual(agentCalls, [{ method: 'agent_context_remove_file', params }]);

  let touchedNetworkConfig = false;
  stubModule('electron', {
    app: {
      getAppPath() {
        touchedNetworkConfig = true;
        throw new Error('unexpected config read');
      },
    },
  });
  const { handleSupabaseAdminCall } = require('../electron/supabase-admin-handlers');
  await assert.rejects(handleSupabaseAdminCall('fixture_missing_admin_method', {}), /Método nativo no soportado/);
  assert.equal(touchedNetworkConfig, false, 'Unknown admin calls stop before accessing config or network');
  console.log('IPC: native failure, raw payloads and admin admission passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
