const {
  assert, finish, flushAsyncTurns, stubBackendCommand, evictModule,
  makeFakeProc, patchSpawn,
} = require('./helpers/harness');

let completed = false;
process.once('beforeExit', () => {
  if (completed) return;
  console.error('The backend health test exited before completing all probes.');
  process.exitCode = 1;
});

async function run() {
  console.log('Testing backend probes and health recovery backoff...\n');

  stubBackendCommand();

  const originalSetTimeout = global.setTimeout;
  const originalClearTimeout = global.clearTimeout;
  const originalSetInterval = global.setInterval;
  const originalClearInterval = global.clearInterval;
  let activeInterval = null;
  const timers = [];

  let lastProc = null;
  const spawn = patchSpawn(() => {
    lastProc = makeFakeProc({ pid: 32000 + spawn.count, closeOnKill: false });
    return lastProc;
  });

  global.setTimeout = (fn, delay, ...args) => {
    const timer = { fn, delay, args, cleared: false };
    timers.push(timer);
    return timer;
  };
  global.clearTimeout = (timer) => {
    if (timer && typeof timer === 'object') timer.cleared = true;
    else originalClearTimeout(timer);
  };
  global.setInterval = (fn, delay, ...args) => {
    activeInterval = { fn, delay, args };
    return activeInterval;
  };
  global.clearInterval = (timer) => {
    if (timer === activeInterval) activeInterval = null;
    else originalClearInterval(timer);
  };

  evictModule('electron/backend-spawner.js');
  const {
    startPythonBackend,
    runHealthCheckOnce,
    getHealthStatus,
    getState,
    killPython,
  } = require('../electron/backend-spawner.js');

  try {
    await startPythonBackend(true);
    const initialProc = lastProc;
    initialProc.stdin.write = (chunk) => {
      const { id } = JSON.parse(chunk.toString());
      if (String(id).startsWith('health-')) {
        const traffic = { jsonrpc: '2.0', id: 'large-canvas', result: { data: 'x'.repeat(200_000) } };
        const response = { jsonrpc: '2.0', id, result: { version: '0.11.9' } };
        initialProc.stdout.emit('data', Buffer.from(`${JSON.stringify(traffic)}\n`));
        initialProc.stdout.emit('data', Buffer.from(`${JSON.stringify(response)}\n`));
      }
      return true;
    };
    const responsiveProbe = runHealthCheckOnce();
    await flushAsyncTurns(3);
    const pendingTimeout = timers.find((timer) => timer.delay === 3_000 && !timer.cleared);
    if (pendingTimeout) pendingTimeout.fn(...pendingTimeout.args);
    await responsiveProbe;
    assert(spawn.count === 1 && getState() === 'ready', 'unrelated traffic does not make a responsive backend restart');
    const healthyStatus = getHealthStatus();
    assert(healthyStatus.successes_total === 1, 'Health status counts successful probes');
    assert(typeof healthyStatus.last_success_at === 'string', 'Health status records last successful probe time');
    assert(typeof healthyStatus.last_probe_ms === 'number', 'Health status records probe latency');
    assert(healthyStatus.consecutive_failures === 0, 'Successful probe clears consecutive failures');

    const expectedBackoffs = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
    for (let index = 0; index < expectedBackoffs.length; index++) {
      const activeProc = lastProc;
      activeProc.stdin.write = () => true;

      if (index === 0) {
        const firstProbe = runHealthCheckOnce();
        await flushAsyncTurns(3);
        const firstProbeTimer = timers.find((timer) => timer.delay === 3_000 && !timer.cleared);
        assert(Boolean(firstProbeTimer), 'first failed probe should arm its probe timeout');
        firstProbeTimer.fn(...firstProbeTimer.args);
        await firstProbe;
        assert(spawn.count === 1, 'a single failed probe must not restart the backend');
        assert(getState() === 'ready', 'spawner should remain ready after a single failed probe');
        assert(getHealthStatus().consecutive_failures === 1, 'Health status records the first consecutive failure');
        assert(
          !timers.some((timer) => timer.delay === expectedBackoffs[0] && !timer.cleared),
          'no recovery backoff should arm after a single failed probe',
        );
      }

      const recovery = runHealthCheckOnce();
      await flushAsyncTurns(3);
      const probeTimer = timers.find((timer) => timer.delay === 3_000 && !timer.cleared);
      assert(Boolean(probeTimer), `health check ${index + 1} should arm its probe timeout`);
      probeTimer.fn(...probeTimer.args);
      await flushAsyncTurns(3);

      const expectedSpawnCount = index + 1;
      assert(
        spawn.count === expectedSpawnCount,
        `health recovery ${index + 1} must not spawn before recovery backoff`,
      );
      const backoffTimer = timers.find(
        (timer) => timer.delay === expectedBackoffs[index] && !timer.cleared,
      );
      assert(
        Boolean(backoffTimer),
        `health recovery ${index + 1} should use ${expectedBackoffs[index]}ms backoff`,
      );
      assert(getState() === 'starting', `spawner should remain starting during recovery ${index + 1} backoff`);

      backoffTimer.fn(...backoffTimer.args);
      await recovery;
      assert(spawn.count === expectedSpawnCount + 1, `health recovery ${index + 1} should spawn one replacement`);
      assert(getState() === 'ready', `spawner should return to ready after recovery ${index + 1}`);
      if (index === 0) {
        const recoveredStatus = getHealthStatus();
        assert(recoveredStatus.failures_total === 2, 'Health status counts failed probes');
        assert(recoveredStatus.last_failure_reason === 'probe_timeout', 'Health status classifies probe timeout');
        assert(recoveredStatus.consecutive_failures === 2, 'Health status preserves failure streak until a probe succeeds');
      }
    }
  } finally {
    killPython();
    spawn.restore();
    global.setTimeout = originalSetTimeout;
    global.clearTimeout = originalClearTimeout;
    global.setInterval = originalSetInterval;
    global.clearInterval = originalClearInterval;
    if (activeInterval) clearInterval(activeInterval);
  }

  completed = true;
  finish();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
