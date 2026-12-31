'use strict';

const fs = require('fs');
const path = require('path');
const { strict: assert } = require('assert');

const { finish, makeFakeProc, stubModule, evictModule } = require('./helpers/harness');
const { loadIpcRouter } = require('./helpers/ipc-router');

function evict(name) {
  const resolved = require.resolve(name);
  delete require.cache[resolved];
}

async function main() {
  console.log('Testing destructive IPC gates...\n');

  {
    const handlers = new Map();
    const frame = { url: require('node:url').pathToFileURL(path.resolve('frontend/dist/index.html')).href };
    const sender = { id: 1, mainFrame: frame };
    const event = { sender, senderFrame: frame };
    const calls = [];
    const router = loadIpcRouter({
      electron: { ipcMain: { handle: (channel, callback) => handlers.set(channel, callback) } },
      windowManager: { getMainWindow: () => ({ webContents: sender }), getIsDev: () => false },
    });
    stubModule('electron/agent-handlers', {
      handleAgentCall(method, params) {
        calls.push(method);
        return params;
      },
    });
    try {
      router.registerIpcHandlers();
      const invoke = handlers.get('ipc-call');
      const cases = [
        ['agent_session_permissions_set', { id: 'test', permission_mode: 'ask' }, { id: 'test', permission_mode: 'other' }],
        ['agent_session_rules_set', { id: 'test', rules: null }, { id: 'test', rules: [] }],
        ['agent_session_rules_set',
          { id: 'test', tool_rules: [{ scope: 'module', target: 'computer', level: 'auto_review' }] },
          { id: 'test', tool_rules: [{ scope: 'tool', target: 'fs_write', level: 'unknown' }] }],
        ['agent_policy_rules_set', { scoped_rules: null }, { scoped_rules: [{ decision: 'deny' }] }],
        ['agent_approve', { approval_id: 'test', remember: false }, { approval_id: 'test', remember: 'false' }],
        ['agent_deny', { approval_id: 'test' }, {}],
        ['agent_tools_set', { session_id: 'test', names: null }, { session_id: 'test', names: ['a', false] }],
      ];
      for (const [method, valid, invalid] of cases) {
        await assert.rejects(() => invoke(event, method, invalid), /VALIDATION_ERROR/);
        assert.deepEqual(await invoke(event, method, valid), valid);
      }
      assert.deepEqual(calls, cases.map(([method]) => method));
      await assert.rejects(() => invoke(event, 'supabase_session_put', { blob: [] }), /VALIDATION_ERROR/);
    } finally {
      evictModule('electron/agent-handlers');
    }
  }

  {
    const dialogs = [];
    stubModule('electron/confirmation-bar', { confirmInApp: async (win, opts) => { dialogs.push(opts); return { response: 1 }; } });
    const router = loadIpcRouter({
      windowManager: { getMainWindow: () => ({ destroyed: false }) },
      ready: true,
    });
    const confirmations = [];
    try {
      try {
        await router._callBackend('db_clear', {});
        assert.fail('la cancelación debe cortar db_clear');
      } catch (err) {
        assert(String(err && err.message || err).includes('cancelado'), 'cancelación surface: ' + err);
      }
      assert.strictEqual(dialogs.length, 1, 'el diálogo se mostró una vez');
      assert.strictEqual(dialogs[0].buttons[0], 'Borrar todo');

      let sawCancelAgain = false;
      try {
        await router._callBackend('db_clear', {});
      } catch (err) {
        sawCancelAgain = true;
        assert(String(err && err.message || err).includes('rapidez'), 'rate limit inmediato: ' + err);
      }
      assert(sawCancelAgain, 'el segundo intento inmediato topa con el límite de ritmo');
      assert.strictEqual(dialogs.length, 1, 'el límite de ritmo no reabre el diálogo');

      dialogs.length = 0;
      try {
        await router._callBackend('documents_list', {});
      } catch (err) {
        assert(!String(err && err.message || err).includes('cancelado'));
      }
      assert.strictEqual(dialogs.length, 0, 'el diálogo es exclusivo de db_clear');
    } finally {
      void router;
    }
    void confirmations;
  }

  {
    evict(path.join(__dirname, '..', 'electron', 'file-capabilities'));
    const caps = require('../electron/file-capabilities');
    let created = 0;
    for (let i = 0; i < 4; i++) {
      const s = caps.createStagedSession({ name: 'a.pdf', webContentsId: 7 });
      created += 1;
      void s;
    }
    assert.throws(
      () => caps.createStagedSession({ name: 'a.pdf', webContentsId: 7 }),
      /limit reached for this window/,
      'quinta sesión de la misma ventana se rechaza',
    );
    for (let i = 0; i < 8; i++) {
      caps.createStagedSession({ name: 'b.pdf', webContentsId: 8 + i });
      created += 1;
    }
    assert.strictEqual(created, 12, 'doce sesiones en total');
    assert.throws(
      () => caps.createStagedSession({ name: 'c.pdf', webContentsId: 99 }),
      /staged session limit reached/,
      'la decimotercera sesión se rechaza por techo global',
    );

    const sourceText = fs.readFileSync(path.join(__dirname, '..', 'electron', 'file-capabilities.js'), 'utf8');
    assert.match(sourceText, /stagedBytes \+ buf\.length > MAX_STAGED_TOTAL_BYTES/, 'presupuesto global en append');
    assert.match(sourceText, /now - v\.createdAt >= MAX_STAGED_AGE_MS/, 'edad absoluta en el barrido');
    assert.match(sourceText, /_now\(\) - session\.createdAt >= MAX_STAGED_AGE_MS/, 'edad absoluta en append');
  }

  {
    evict(path.join(__dirname, '..', 'electron', 'file-capabilities'));
    const caps = require('../electron/file-capabilities');
    assert.doesNotThrow(() => caps._assertNoRawAbsolutePaths({ path: 'C:\\aceptable\\bajo\\clave.pdf' },
      { allowRawAbsolutePathKeys: new Set(['path']) }));
    assert.doesNotThrow(() => caps._assertNoRawAbsolutePaths({ path: 'carpeta/plano.txt' }), 'relativa plana permitida');
    assert.throws(
      () => caps._assertNoRawAbsolutePaths({ path: 'C:escaped.txt' }, { allowRawAbsolutePathKeys: new Set() }),
      /drive-relative/,
      'C:escapado.txt se rechaza',
    );
    assert.throws(
      () => caps._assertNoRawAbsolutePaths({ path: 'C:escaped.txt' }, { allowRawAbsolutePathKeys: new Set(['path']) }),
      /drive-relative/,
      'C:escapado.txt se rechaza aun cuando la clave admite absolutas crudas',
    );
  }

  {
    const policy = require('../electron/ipc-file-policy');
    const source = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-file-policy.js'), 'utf8');
    for (const ext of ['.py', '.pyw', '.xlsm', '.docm', '.chm', '.pif', '.gadget']) {
      assert.match(source, new RegExp(`'${ext.replace('.', '\\.')}'`), `denylist cubre ${ext}`);
    }
    void policy;
  }

  {
    const dialogs = [];
    const requests = [];
    const proc = makeFakeProc({ ready: false });
    const approval = {
      args: ['-NoProfile', '-Command', 'Write-Output x'],
      files: [{ path: 'powershell.exe', sha256: 'b'.repeat(64) }],
      shell: true,
      receipt: 'c'.repeat(64),
    };
    let response = 1;
    let needsApproval = true;
    proc.stdin.write = (line) => {
      const request = JSON.parse(line);
      requests.push(request);
      const result = request.method === 'mcp_server_stdio_prepare' && needsApproval ? { approval } : {};
      queueMicrotask(() => proc.stdout.emit('data', Buffer.from(JSON.stringify({
        jsonrpc: '2.0', id: request.id, result,
      }) + '\n')));
      return true;
    };
    stubModule('electron/confirmation-bar', { confirmInApp: async (win, opts) => { dialogs.push(opts); return { response }; } });
    const router = loadIpcRouter({
      windowManager: { getMainWindow: () => ({ destroyed: false }) },
      backend: { getProcess: () => proc },
    });
    const params = {
      name: 'Local',
      transport: 'stdio',
      command: 'powershell.exe',
      args: approval.args,
      stdio_approval: 'renderer no confiable',
    };
    await assert.rejects(
      () => router._callBackend('mcp_server_add', params),
      /cancelada/,
      'cancelar la confirmación integrada bloquea el registro MCP stdio',
    );
    assert.strictEqual(dialogs.length, 1, 'mcp_server_add stdio pide confirmación integrada');
    assert.equal(dialogs[0].buttons[0], 'Autorizar intérprete de comandos');
    assert.match(dialogs[0].detail, /"powershell\.exe" "-NoProfile" "-Command" "Write-Output x"/);
    assert.match(dialogs[0].detail, new RegExp(approval.files[0].sha256));
    assert.deepEqual(requests.map(({ method }) => method), ['mcp_server_stdio_prepare']);

    const later = Date.now() + 10000;
    const now = Date.now;
    Date.now = () => later;
    response = 0;
    try {
      await router._callBackend('mcp_server_tools', { server: 'local', stdio_approval: 'forjado' });
      assert.deepEqual(requests.at(-2).params, { server: 'local' });
      assert.deepEqual(requests.at(-1).params, { server: 'local', stdio_approval: approval.receipt });
    } finally {
      Date.now = now;
    }

    dialogs.length = 0;
    needsApproval = false;
    await router._callBackend('mcp_server_tools', { server: 'local', stdio_approval: 'forjado' });
    assert.deepEqual(requests.at(-1).params, { server: 'local' });
    await router._callBackend('mcp_server_add', { ...params, transport: 'http', url: 'https://example.com/mcp' });
    assert(!Object.hasOwn(requests.at(-1).params, 'stdio_approval'));
    assert.strictEqual(dialogs.length, 0, 'http no abre confirmación de proceso nativo');
  }

  {
    const calls = [];
    const dialogs = [];
    const loadAgentHandlers = (dialogResponse) => {
      calls.length = 0;
      dialogs.length = 0;
      stubModule('electron/confirmation-bar', {
        confirmInApp: async (win, opts) => {
          assert.ok(win);
          dialogs.push(opts);
          return { response: dialogResponse };
        },
      });
      stubModule('electron/window-manager', { getMainWindow: () => ({}) });
      stubModule('electron/agent-runtime', {
        open: async () => {},
        handlers: {
          agent_sessions_list: async () => ({ sessions: [{ id: 's1', permission_mode: 'ask' }] }),
          agent_session_permissions_set: async (params) => { calls.push(['permissions', params]); return { ok: true }; },
          agent_policy_rules_set: async (params) => { calls.push(['policy', params]); return { ok: true }; },
          agent_approve: async (params) => { calls.push(['approval', params]); return { ok: true }; },
          agent_tasks_save: async (params) => { calls.push(['task', params]); return { ok: true }; },
          agent_profile_save: async (params) => { calls.push(['profile', params]); return { ok: true }; },
        },
      });
      evictModule('electron/agent-handlers');
      return require('../electron/agent-handlers');
    };

    let handlers = loadAgentHandlers(1);
    for (const permission_mode of ['full', 'auto', 'ask']) {
      await handlers.handleAgentCall('agent_session_permissions_set', { id: 's1', permission_mode });
    }
    assert.deepStrictEqual(calls.map(([, params]) => params.permission_mode), ['full', 'auto', 'ask']);
    assert.strictEqual(dialogs.length, 0, 'el selector de modo cambia permisos sin diálogo nativo');

    handlers = loadAgentHandlers(1);
    const scopedRules = [{ scope: 'path', value: 'C:\\Docs', decision: 'allow' }];
    await handlers.handleAgentCall('agent_policy_rules_set', { scoped_rules: scopedRules });
    assert.deepStrictEqual(calls, [['policy', { scoped_rules: scopedRules }]]);
    assert.strictEqual(dialogs.length, 0, 'guardar reglas allow no abre diálogo nativo');

    const approval = { status: 'pending', method: 'copy_document', channel: 'files', params: { path: 'fixture.txt' } };
    stubModule('electron/ipc-router', {
      _callBackend: async (method, params) => {
        assert.strictEqual(method, 'agent_internal_approval_status');
        assert.deepStrictEqual(params, { approval_id: 'pending-1' });
        return { approval };
      },
    });
    handlers = loadAgentHandlers(1);
    const request = { approval_id: 'pending-1', channel: 'files', rule: 'allow' };
    await assert.rejects(() => handlers.handleAgentCall('agent_approve', request), /cancelada/);
    assert.strictEqual(calls.length, 0, 'una aprobación cancelada no decide ni persiste reglas');
    assert.match(dialogs[0].message, /copy_document/, 'el diálogo toma el método de la aprobación guardada');
    assert.match(dialogs[0].detail, /fixture\.txt/, 'el diálogo muestra el destino guardado');
    handlers = loadAgentHandlers(0);
    await assert.rejects(() => handlers.handleAgentCall('agent_approve', { ...request, channel: 'shell' }), /no coincide/);
    assert.strictEqual(dialogs.length, 0, 'una regla para un canal ajeno no abre diálogo');
    await handlers.handleAgentCall('agent_approve', request);
    assert.deepStrictEqual(calls, [['approval', request]]);

    Object.assign(approval, { method: 'fs_write', resources: [{ path: 'C:\\Trabajo\\fixture.txt' }] });
    handlers = loadAgentHandlers(1);
    await assert.rejects(() => handlers.handleAgentCall('agent_approve', request), /cancelada/);
    assert.equal(calls.length, 0);
    assert.match(dialogs[0].message, /escriba este archivo/);
    assert.match(dialogs[0].detail, /ubicaciones autorizadas/);
    assert.match(dialogs[0].detail, /Trabajo/);
    assert.deepEqual(dialogs[0].buttons, ['Permitir archivos en este chat', 'Cancelar']);
    assert.equal(dialogs.length, 1, 'la escritura usa una única franja de confirmación');
    handlers = loadAgentHandlers(0);
    const once = { approval_id: 'pending-1' };
    await handlers.handleAgentCall('agent_approve', once);
    assert.deepEqual(dialogs[0].buttons, ['Permitir una vez', 'Cancelar']);
    await handlers.handleAgentCall('agent_approve', request);
    assert.deepEqual(calls, [['approval', once], ['approval', request]]);

    for (const method of ['shell_run', 'shell_job_start']) {
      Object.assign(approval, { method, channel: 'terminal', params: { command: 'Get-ChildItem' } });
      for (const response of [1, 0]) {
        handlers = loadAgentHandlers(response);
        const decision = handlers.handleAgentCall('agent_approve', once);
        if (response === 1) await assert.rejects(decision, /cancelada/);
        else await decision;
        assert.equal(dialogs.length, 1);
        assert.equal(dialogs[0].defaultId, dialogs[0].cancelId);
        assert.match(dialogs[0].message, /PowerShell/);
        assert.match(dialogs[0].detail, /Get-ChildItem/);
        assert.deepEqual(calls, response === 1 ? [] : [['approval', once]]);
      }
    }

    const draft = { session_id: 's1', content: 'Revisar documentos' };
    await assert.rejects(() => handlers.handleAgentCall('agent_tasks_save', { ...draft, apps: ['editor'] }), /requiere/);
    handlers = loadAgentHandlers(1);
    await assert.rejects(handlers.handleAgentCall('agent_tasks_save', draft), /cancelada/);
    assert.equal(calls.length, 0);
    assert.match(dialogs[0].detail, /Revisar documentos/);
    handlers = loadAgentHandlers(0);
    const firstSave = handlers.handleAgentCall('agent_tasks_save', draft);
    await assert.rejects(handlers.handleAgentCall('agent_tasks_save', draft), /pendiente/);
    await firstSave;
    assert.equal(calls.length, 1);
    assert.deepStrictEqual(calls.at(-1), ['task', draft]);
    handlers = loadAgentHandlers(1);
    const agent = { name: 'Revisor', tools: [], flow_routines: [{ content: 'Comprobar el total', every_minutes: 60 }] };
    await assert.rejects(handlers.handleAgentCall('agent_profile_save', agent), /cancelada/);
    assert.match(dialogs[0].detail, /Herramientas · Ninguna/);
    assert.match(dialogs[0].detail, /Rutinas sin activar · 1/);
    assert.match(dialogs[0].detail, /Comprobar el total/);
    assert.equal(calls.length, 0);
  }

  finish();
}

main().catch((err) => { console.error('[FAIL] destructive IPC gates:', err); process.exit(1); });
