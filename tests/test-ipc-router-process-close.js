const { EventEmitter } = require('events');
const { setImmediate: flushIpc } = require('node:timers/promises');
const { mock } = require('node:test');

const { assert, assertOrExit, finish, evictModule } = require('./helpers/harness');
const { loadIpcRouter: loadRouterFixture } = require('./helpers/ipc-router');

function makeFakeProc(pid) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdin = {
    write: () => true,
    end: () => {},
  };
  proc.killed = false;
  proc.pid = pid;
  proc.kill = () => {
    proc.killed = true;
  };
  return proc;
}

function loadIpcRouter({
  currentProc,
  clearJobActivity,
  noteJobActivity,
  waitForReady,
  incrementPendingRequests,
  decrementPendingRequests,
}) {
  return loadRouterFixture({
    backend: {
      getProcess: () => currentProc.ref,
      waitForReady: waitForReady || (async () => true),
      incrementPendingRequests: incrementPendingRequests || (() => {}),
      decrementPendingRequests: decrementPendingRequests || (() => {}),
      noteJobActivity: noteJobActivity || (() => {}),
      clearJobActivity,
    },
  });
}

async function run() {
  console.log('Testing ipc-router process close identity...\n');

  {
    const currentProc = { ref: null };
    let clearCalls = 0;
    const { _ensureListeners, _sendRequest } = loadIpcRouter({
      currentProc,
      clearJobActivity: () => {
        clearCalls++;
      },
    });

    const procA = makeFakeProc(1001);
    const procB = makeFakeProc(1002);

    currentProc.ref = procA;
    assert(_ensureListeners() === true, 'attach listeners to process A');
    assert(procA.listenerCount('close') === 1, 'process A has one close listener');

    const pendingA = _sendRequest('canvas_get', { id: 'doc-1' });
    let pendingRejected = false;
    let pendingMsg = '';
    pendingA.catch((err) => {
      pendingRejected = true;
      pendingMsg = err.message || '';
    });

    currentProc.ref = procB;
    assert(_ensureListeners() === true, 'attach listeners to process B');
    assert(procB.listenerCount('close') === 1, 'process B has one close listener');

    clearCalls = 0;
    procA.emit('close', 1, null);
    await Promise.resolve();
    assert(clearCalls === 0, 'late close of A does not clear job activity');
    assert(pendingRejected, 'late close of A rejects pending requests tagged to A');
    assert(
      pendingMsg.includes('Backend process exited'),
      'pending reject message mentions process exit',
    );

    assert(_ensureListeners() === true, 'ensureListeners still true for B after A close');
    assert(procB.listenerCount('close') === 1, 'process B still has exactly one close listener');

    clearCalls = 0;
    procB.emit('close', 0, null);
    assert(clearCalls === 1, 'close of attached process clears job activity');

    const procC = makeFakeProc(1003);
    currentProc.ref = procC;
    assert(_ensureListeners() === true, 're-attach after real death');
    assert(procC.listenerCount('close') === 1, 'process C has one close listener');
  }

  {
    const currentProc = { ref: null };
    let decrementCalls = 0;
    const { _ensureListeners, _sendRequest } = loadIpcRouter({
      currentProc,
      clearJobActivity: () => {},
      decrementPendingRequests: () => {
        decrementCalls++;
      },
    });

    const proc = makeFakeProc(1101);
    currentProc.ref = proc;
    _ensureListeners();

    let rejected = false;
    const pending = _sendRequest('canvas_save', { id: 'doc-2' });
    pending.catch(() => {
      rejected = true;
    });

    proc.emit('exit', 1, null);
    await Promise.resolve();
    assert(rejected, 'child exit rejects pending requests before stdio close');
    assert(decrementCalls === 1, 'child exit releases the pending request once');

    proc.emit('close', 1, null);
    await Promise.resolve();
    assert(decrementCalls === 1, 'exit followed by close releases the request only once');
  }

  console.log('\nTesting idempotent pending-request release...\n');
  {
    const currentProc = { ref: null };
    let incrementCalls = 0;
    let decrementCalls = 0;
    const { _sendRequest, _ensureListeners } = loadIpcRouter({
      currentProc,
      clearJobActivity: () => {},
      incrementPendingRequests: () => {
        incrementCalls++;
      },
      decrementPendingRequests: () => {
        decrementCalls++;
      },
    });

    const originalSetTimeout = global.setTimeout;
    global.setTimeout = (fn, delay, ...args) => (
      delay === 30_000 ? originalSetTimeout(fn, 0, ...args) : originalSetTimeout(fn, delay, ...args)
    );

    try {
      const proc = makeFakeProc(1501);
      const stdin = new EventEmitter();
      stdin.end = () => {};
      stdin.write = () => {
        originalSetTimeout(() => stdin.emit('error', new Error('late EPIPE')), 10);
        return false;
      };
      proc.stdin = stdin;
      currentProc.ref = proc;
      _ensureListeners();

      let rejected = false;
      try {
        await _sendRequest('version', {});
      } catch (err) {
        rejected = /IPC timeout: version/.test(err.message);
      }
      await new Promise((resolve) => originalSetTimeout(resolve, 20));

      assert(incrementCalls === 1, 'request increments pending count once');
      assert(rejected, 'timeout rejects the request before the late stdin error');
      assert(decrementCalls === 1, 'timeout and late stdin error release the request once');
    } finally {
      global.setTimeout = originalSetTimeout;
    }
  }

  console.log('\nTesting mid-flight retry idempotency...\n');
  {
    const proc = makeFakeProc(1701);
    let writes = 0;
    let waits = 0;
    const router = loadIpcRouter({
      currentProc: { ref: proc },
      waitForReady: async () => { waits += 1; return true; },
    });
    proc.stdin.write = (line) => {
      writes += 1;
      const { id } = JSON.parse(line);
      queueMicrotask(() => proc.stdout.emit('data', Buffer.from(JSON.stringify({
        jsonrpc: '2.0', id, error: { message: 'Backend process not available', code: -32602 },
      }) + '\n')));
      return true;
    };
    await router._callBackend('version', {}).then(
      () => assert(false, 'backend error must reject'),
      (err) => assert(err.code === -32602, 'backend error code survives the transport'),
    );
    assert(writes === 1 && waits === 0, 'backend error text cannot initiate a retry');
  }

  {
    const oldProcess = makeFakeProc(1702);
    const newProcess = makeFakeProc(1703);
    const currentProc = { ref: oldProcess };
    const router = loadIpcRouter({ currentProc });
    router._ensureListeners();
    currentProc.ref = newProcess;
    let request;
    newProcess.stdin.write = (line) => { request = JSON.parse(line); return true; };
    const result = router._sendRequest('version', {});
    const respond = (proc, value) => proc.stdout.emit('data', Buffer.from(JSON.stringify({
      jsonrpc: '2.0', id: request.id, result: value,
    }) + '\n'));
    respond(oldProcess, 'stale');
    respond(newProcess, 'current');
    assert(await result === 'current', 'a response can settle only a request sent to that process');
  }
  {
    const currentProc = { ref: null };
    const { _isIdempotentMethod } = loadIpcRouter({
      currentProc,
      clearJobActivity: () => {},
    });

    assert(_isIdempotentMethod('canvas_get') === true, 'canvas_get is idempotent');
    assert(_isIdempotentMethod('canvas_list') === true, 'canvas_list is idempotent');
    assert(_isIdempotentMethod('process_status') === true, 'process_status is idempotent');
    assert(_isIdempotentMethod('version') === true, 'version is idempotent');
    assert(_isIdempotentMethod('process_start') === false, 'process_start is NOT idempotent');
    assert(_isIdempotentMethod('db_import') === false, 'db_import is NOT idempotent');
    assert(_isIdempotentMethod('canvas_save') === false, 'canvas_save is NOT idempotent');
    assert(_isIdempotentMethod('process_cancel') === false, 'process_cancel is NOT idempotent');
  }

  {
    const currentProc = { ref: null };
    let writeCount = 0;
    let waitCalls = 0;
    const { _callBackend, _ensureListeners } = loadIpcRouter({
      currentProc,
      clearJobActivity: () => {},
      waitForReady: async () => {
        waitCalls++;
        return true;
      },
    });

    const proc = makeFakeProc(2001);
    proc.stdin.write = () => {
      writeCount++;
      process.nextTick(() => proc.emit('close', 1, null));
      return true;
    };
    currentProc.ref = proc;
    _ensureListeners();

    let threw = false;
    try {
      await _callBackend('process_start', { files: [] });
    } catch (err) {
      threw = true;
      assert(
        (err.message || '').includes('Backend process exited'),
        'non-idempotent fails with process-exited error',
      );
    }
    assert(threw, 'non-idempotent method throws on mid-flight exit');
    assert(writeCount === 1, 'non-idempotent method is not retried (one write)');
    assert(waitCalls === 0, 'non-idempotent does not waitForReady for retry');
  }

  {
    const currentProc = { ref: null };
    let writeCount = 0;
    let waitCalls = 0;
    let ensureFn = null;

    const { _callBackend, _ensureListeners } = loadIpcRouter({
      currentProc,
      clearJobActivity: () => {},
      waitForReady: async () => {
        waitCalls++;
        const proc = makeFakeProc(2200 + writeCount);
        proc.stdin.write = (payload) => {
          writeCount++;
          process.nextTick(() => {
            try {
              const req = JSON.parse(String(payload).trim());
              proc.stdout.emit(
                'data',
                Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { ok: true } }) + '\n'),
              );
            } catch {
            }
          });
          return true;
        };
        currentProc.ref = proc;
        ensureFn();
        return true;
      },
    });
    ensureFn = _ensureListeners;

    const first = makeFakeProc(2199);
    first.stdin.write = () => {
      writeCount++;
      process.nextTick(() => first.emit('close', 1, null));
      return true;
    };
    currentProc.ref = first;
    _ensureListeners();

    const result = await _callBackend('canvas_get', { id: 'x' });
    assert(result && result.ok === true, 'idempotent method succeeds after retry');
    assert(writeCount === 2, 'idempotent method retried once (two writes)');
    assert(waitCalls >= 1, 'idempotent waits for backend before retry');
  }

  {
    const currentProc = { ref: null };
    let noteCalls = 0;
    const { _sendRequest, _ensureListeners } = loadIpcRouter({
      currentProc,
      clearJobActivity: () => {},
      noteJobActivity: () => {
        noteCalls += 1;
      },
    });

    const proc = makeFakeProc(3001);
    proc.stdin.write = (payload) => {
      process.nextTick(() => {
        const req = JSON.parse(String(payload).trim());
        proc.stdout.emit(
          'data',
          Buffer.from(
            JSON.stringify({
              jsonrpc: '2.0',
              id: req.id,
              result: { started: true, job_id: 'default' },
            }) + '\n',
          ),
        );
      });
      return true;
    };
    currentProc.ref = proc;
    _ensureListeners();

    const result = await _sendRequest('process_start', { files: ['a.jpg'], destino: 'out' });
    assert(result && result.started === true, 'process_start resolves with started:true');
    assert(noteCalls === 1, 'noteJobActivity called once when process_start starts');

    noteCalls = 0;
    proc.stdin.write = (payload) => {
      process.nextTick(() => {
        const req = JSON.parse(String(payload).trim());
        proc.stdout.emit(
          'data',
          Buffer.from(
            JSON.stringify({
              jsonrpc: '2.0',
              id: req.id,
              result: { started: false, reason: 'already_running' },
            }) + '\n',
          ),
        );
      });
      return true;
    };
    await _sendRequest('process_start', { files: ['a.jpg'], destino: 'out' });
    assert(noteCalls === 0, 'noteJobActivity skipped when process_start does not start');

    noteCalls = 0;
    proc.stdin.write = (payload) => {
      process.nextTick(() => {
        const req = JSON.parse(String(payload).trim());
        proc.stdout.emit(
          'data',
          Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { ok: true } }) + '\n'),
        );
      });
      return true;
    };
    await _sendRequest('version', {});
    assert(noteCalls === 0, 'noteJobActivity not called for unrelated methods');
  }

  {
    const proc = makeFakeProc(4001);
    const rendererMessages = [];
    const { _sendRequest, _ensureListeners } = loadRouterFixture({
      backend: { getProcess: () => proc },
      windowManager: {
        getMainWindow: () => ({
          isDestroyed: () => false,
          webContents: { send: (...args) => rendererMessages.push(args) },
        }),
      },
    });
    const { dispatchAndWait } = require('../electron/agent-tool-dispatch');
    const { shared } = require('../electron/agent-shared');
    const logs = [];
    const observe = mock.method(require('../electron/app-log'), 'appendLogEvent', (_level, event, fields) => {
      if (event.startsWith('agent.dispatch_')) logs.push([event, fields]);
    });
    const previousDeps = shared.deps;
    shared.deps = { bridge: _sendRequest };
    const requests = [];
    proc.stdin.write = (payload) => {
      requests.push(JSON.parse(String(payload).trim()));
      return true;
    };
    const emit = (message) => proc.stdout.emit('data', Buffer.from(`${JSON.stringify(message)}\n`));
    const finished = (params) => emit({ method: 'agent.dispatch_finished', params });
    const reply = (request, result) => emit({ id: request.id, result });
    _ensureListeners();
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const params = { session_id: 'session', call_id: 'tool', name: 'shell_run', params: { command: 'private text' } };
      for (const phase of ['before', 'after', 'during']) {
        logs.length = 0;
        const waiting = dispatchAndWait(params, {});
        await flushIpc();
        const request = requests.shift();
        assert(request.method === 'agent_internal_dispatch', 'inicia el despacho una sola vez');
        if (phase === 'before') finished(params);
        reply(request, { result: null });
        await flushIpc();
        assert(logs.length === 1 && logs[0][0] === 'agent.dispatch_ack', 'mide la recepción antes del resultado');
        if (phase === 'after') {
          finished({ ...params, session_id: 'otra' });
          await flushIpc();
          assert(requests.length === 0, 'el aviso de otra conversación no adelanta la consulta');
          finished(params);
          await flushIpc();
        }
        if (phase === 'during') {
          mock.timers.tick(400);
          await flushIpc();
          const pendingRead = requests.shift();
          finished(params);
          await flushIpc();
          assert(requests.length === 0, 'el aviso no inicia una consulta simultánea');
          reply(pendingRead, { result: null });
          await flushIpc();
        }
        const read = requests.shift();
        assertOrExit(read?.method === 'agent_internal_dispatch_result', 'consulta el resultado sin esperar el sondeo');
        reply(read, { result: '{"ok":true}' });
        assert((await waiting) === '{"ok":true}', 'entrega el resultado de la consulta durable');
        const end = logs[1]?.[1];
        assert(logs[1]?.[0] === 'agent.dispatch_end' && end.operation_id === logs[0][1].operation_id &&
          end.duration_ms >= logs[0][1].duration_ms && end.lane === 'shell', 'correlaciona ambos tiempos del comando');
        assert(!JSON.stringify(logs).includes('private text'), 'la telemetría omite argumentos y resultados');
        finished(params);
        mock.timers.tick(400);
        await flushIpc();
        assert(requests.length === 0, 'limpia la espera tras entregar el resultado');
      }
      assert(rendererMessages.length === 0, 'el aviso de despacho es interno al proceso principal');
    } finally {
      observe.mock.restore();
      mock.timers.reset();
      shared.deps = previousDeps;
    }
  }

  {
    evictModule('electron/ipc-router');
    const { _toRendererIpcError, ANTARES_IPC_ERROR_PREFIX } = require('../electron/ipc-router');
    const err = new Error('Template not found: report.html');
    err.code = -32000;
    err.category = 'INTERNAL_ERROR';
    const wrapped = _toRendererIpcError(err);
    assert(wrapped instanceof Error, 'renderer error is an Error instance');
    assert(wrapped.message.startsWith(ANTARES_IPC_ERROR_PREFIX), 'message uses ANTARES_IPC_ERROR prefix');
    const payload = JSON.parse(wrapped.message.slice(ANTARES_IPC_ERROR_PREFIX.length));
    assert(payload.message === 'Template not found: report.html', 'payload preserves backend message');
    assert(payload.code === -32000, 'payload preserves code');
    assert(payload.category === 'INTERNAL_ERROR', 'payload preserves category');
  }

  finish();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
