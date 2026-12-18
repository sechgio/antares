const Module = require('module');

const { assert, finish, evictModule } = require('./helpers/harness');

function loadPreload({ packaged = false, nodeEnv, allowedMethods, filePath = '', fileInputNonce = '' } = {}) {
  const originalLoad = Module._load;
  const exposures = {};
  const invokeCalls = [];
  const sendCalls = [];
  const syncCalls = [];

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') {
      return {
        contextBridge: {
          exposeInMainWorld(name, api) {
            exposures[name] = api;
          },
        },
        ipcRenderer: {
          invoke(method, ...args) {
            invokeCalls.push([method, ...args]);
            return Promise.resolve({ ok: true });
          },
          send(method, ...args) {
            sendCalls.push([method, ...args]);
          },
          on() {},
          removeListener() {},
        },
        webUtils: { getPathForFile: () => filePath },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  global.window = { addEventListener() {} };
  process.env.NODE_ENV = nodeEnv ?? (packaged ? 'production' : 'development');
  const allowedArg = `--allowed-ipc-methods=${JSON.stringify(allowedMethods || ['dialog_files', 'db_columns'])}`;
  const packagedArg = `--app-is-packaged=${packaged ? '1' : '0'}`;
  const nonceArg = `--file-input-nonce=${fileInputNonce}`;
  const prevArgv = process.argv;
  process.argv = [process.argv[0], allowedArg, packagedArg, nonceArg];

  try {
    evictModule('electron/preload.js');
    require('../electron/preload.js');
    return { exposedApi: exposures.electronAPI, invokeCalls, sendCalls, syncCalls };
  } finally {
    process.argv = prevArgv;
    Module._load = originalLoad;
    delete global.window;
  }
}

async function run() {
  console.log('Testing preload IPC allowlist...\n');

  {
    const { exposedApi, invokeCalls, sendCalls, syncCalls } = loadPreload({ packaged: false });
    assert(exposedApi.agentPolicyPreviewAvailable === false, 'una allowlist anterior puede omitir la vista previa');
    assert(exposedApi && typeof exposedApi.invoke === 'function', 'electronAPI sigue expuesto');
    assert(syncCalls.length === 0, 'el preload no usa canales sincronos');
    await exposedApi.invoke('dialog_files');
    assert(invokeCalls[0][0] === 'ipc-call', 'dialog_files should be forwarded through ipc-call');
    assert(invokeCalls[0][1] === 'dialog_files', 'dialog_files should stay allowlisted');

    invokeCalls.length = 0;
    await exposedApi.invoke('db_columns');
    assert(invokeCalls[0][1] === 'db_columns', 'db_columns should stay allowlisted');

    exposedApi.reportRendererError({ kind: 'global_error', message: 'boom' });
    assert(sendCalls[0][0] === 'renderer-error', 'renderer errors should use the dedicated safe channel');
    assert(sendCalls[0][1].kind === 'global_error', 'renderer error kind should be preserved');

    exposedApi.reportRendererEvent('canvas.realtime', { status_class: 'live', count: 2 });
    assert(sendCalls[1][0] === 'renderer-event', 'structured renderer events should use the dedicated safe channel');
    assert(sendCalls[1][1].event === 'canvas.realtime', 'structured renderer event name should be preserved');

    invokeCalls.length = 0;
    await exposedApi.invoke('totally_unknown_method');
    assert(invokeCalls[0][0] === 'ipc-call', 'unknown methods should still be forwarded in dev');
    assert(invokeCalls[0][1] === 'totally_unknown_method', 'unknown method name should be preserved in dev');
  }

  {
    {
      const { exposedApi, invokeCalls } = loadPreload({ packaged: false, nodeEnv: 'production' });
      invokeCalls.length = 0;
      await exposedApi.invoke('totally_unknown_method');
      assert(invokeCalls[0][0] === 'ipc-call', 'flag dev manda aunque NODE_ENV diga production');
    }
    {
      const { exposedApi, invokeCalls } = loadPreload({ packaged: true, nodeEnv: 'development' });
      invokeCalls.length = 0;
      await exposedApi.invoke('totally_unknown_method').catch(() => {});
      assert(invokeCalls.length === 0, 'flag packaged manda aunque NODE_ENV diga development');
    }
  }

  {
    const filePath = 'C:\\tmp\\input.jpg';
    const fileInputNonce = 'test-nonce-123';
    const { exposedApi, sendCalls, invokeCalls } = loadPreload({ packaged: false, filePath, fileInputNonce });
    assert(exposedApi.getPathForFile({}) === filePath, 'getPathForFile should preserve Electron path resolution');
    const isRegistration = ([channel, value]) =>
      channel === 'register-file-input-path'
      && value && value.path === filePath && value.nonce === fileInputNonce;
    assert(
      sendCalls.some(isRegistration),
      'getPathForFile should best-effort register the derived path privately',
    );
    assert(
      exposedApi.registerFileInputPath === undefined,
      'raw path registration should not be exposed to the renderer',
    );
    assert(
      sendCalls.filter(isRegistration).length === 1,
      'path registration should only happen through getPathForFile',
    );
    {
      const { sendCalls: noNonceCalls } = loadPreload({ packaged: false, filePath });
      assert(
        !noNonceCalls.some(([channel]) => channel === 'register-file-input-path'),
        'path registration must not send without the main-issued nonce',
      );
    }
    await exposedApi.setWindowBackground('#F6F7FB');
    assert(invokeCalls.at(-1)[0] === 'window-background' && invokeCalls.at(-1)[1] === '#F6F7FB',
      'the theme base color uses its private window channel');
    await exposedApi.canvasFlushAck();
    assert(invokeCalls.some(([channel]) => channel === 'canvas-flush-ack'), 'canvas flush ACK should use its private channel');
    await exposedApi.canvasFlushAck(false);
    assert(invokeCalls.at(-1)[1] === false, 'failed saves must reach the close guard');
  }

  {
    const method = 'agent_policy_preview';
    const { exposedApi, invokeCalls } = loadPreload({ packaged: true, allowedMethods: [method] });
    assert(exposedApi.agentPolicyPreviewAvailable === true, 'el preload anuncia la vista previa admitida');
    await exposedApi.invoke(method, { mode: 'full' });
    assert(invokeCalls.pop()[1] === method, 'la vista previa usa el IPC público');
    let rejected = false;
    try {
      await exposedApi.invoke('totally_unknown_method');
    } catch (err) {
      rejected = /not allowed/i.test(err.message);
    }
    assert(rejected, 'packaged builds should hard-reject unknown IPC methods');
    assert(invokeCalls.length === 0, 'rejected methods should not reach ipcRenderer.invoke');
  }

  {
    for (const allowedMethods of [{ invalid: true }, [], [null], 'dialog_files']) {
      const { exposedApi, invokeCalls } = loadPreload({ packaged: true, allowedMethods });
      await require('node:assert/strict').rejects(exposedApi.invoke('dialog_files'), /not allowed/i);
      assert(invokeCalls.length === 0, 'un catálogo vacío o malformado no concede los métodos predeterminados');
    }
  }
  finish();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
