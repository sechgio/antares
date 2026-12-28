const { EventEmitter } = require('events');

const { assert, finish } = require('./helpers/harness');
const { loadIpcRouter } = require('./helpers/ipc-router');

async function run() {
  console.log('Testing ipc-router telemetry + backpressure...\n');

  const {
    _writeStdinWithBackpressure,
    _logIpcTelemetry,
    getIpcBackpressureWaits,
    resetIpcBackpressureWaits,
  } = loadIpcRouter();

  resetIpcBackpressureWaits();
  assert(getIpcBackpressureWaits() === 0, 'backpressure counter starts at 0');

  for (const accepted of [true, undefined]) {
    const stdin = new EventEmitter();
    stdin.write = () => accepted;
    const result = await _writeStdinWithBackpressure({ stdin }, 'x\n');
    assert(result.waitedForDrain === false, `write()===${accepted} does not wait for drain`);
    assert(getIpcBackpressureWaits() === 0, 'successful write does not increment backpressure waits');
  }

  {
    resetIpcBackpressureWaits();
    const stdin = new EventEmitter();
    stdin.write = () => false;
    const pending = _writeStdinWithBackpressure({ stdin }, 'big\n');
    setImmediate(() => stdin.emit('drain'));
    const result = await pending;
    assert(result.waitedForDrain === true, 'write()===false waits for drain');
    assert(getIpcBackpressureWaits() === 1, 'backpressure wait counter increments');
  }

  {
    const stdin = new EventEmitter();
    stdin.write = () => {
      throw new Error('EPIPE');
    };
    let threw = false;
    try {
      await _writeStdinWithBackpressure({ stdin }, 'x\n');
    } catch (err) {
      threw = /EPIPE/.test(err.message);
    }
    assert(threw, 'stdin write errors reject the promise');
  }

  {
    const originalWarn = console.warn;
    const warnings = [];
    console.warn = (line) => warnings.push(line);
    try {
      _logIpcTelemetry({
        method: 'canvas_save',
        requestId: 'req-observability',
        elapsedMs: 6_000,
        requestBytes: 120,
        responseBytes: 80,
        outcome: 'timeout',
      });
      const telemetryLine = warnings.pop() || '';
      assert(telemetryLine.includes('request_id=req-observability'), 'IPC telemetry includes request correlation');
      assert(telemetryLine.includes('outcome=timeout'), 'IPC telemetry includes normalized outcome');

      _logIpcTelemetry({ method: 'version', elapsedMs: 0, outcome: 'error' });
      assert(
        warnings.some((line) => line.includes('outcome=failed')),
        'fast IPC errors are always logged (normalized to failed)',
      );

      _logIpcTelemetry({
        method: 'canvas_asset_put',
        elapsedMs: 12,
        requestBytes: 128,
        responseBytes: 0,
        outcome: 'rejected',
      });
      assert(warnings.some((line) => line.includes('method=canvas_asset_put') && line.includes('outcome=rejected')), 'native rejection logs to telemetry');
    } finally {
      console.warn = originalWarn;
    }
  }

  finish();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
