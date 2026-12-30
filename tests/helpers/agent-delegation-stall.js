'use strict';

const assert = require('node:assert/strict');
const { mock } = require('node:test');
const { wait } = require('../../electron/agent-events');

module.exports = async function verifyInactivity(tasks, sessionId, childId) {
  await tasks.stop();
  const now = Date.now;
  const clock = mock.method(Date, 'now', () => now() + 11 * 60000);
  const check = (taskId) => wait({ kind: 'delegation', session_id: childId, timeout_s: 1 }, sessionId, { taskId });
  try {
    const results = await Promise.all([check('stalled-a'), check('stalled-b')]);
    assert.equal(
      results.filter((item) => item.event === 'inactive').length,
      1,
      'un solo aviso en dos esperas concurrentes',
    );
    assert.equal(results.filter((item) => item.timed_out).length, 1);
    assert.equal((await tasks.checkDelegations({ session_id: childId }, sessionId)).status, 'working');
  } finally {
    clock.mock.restore();
    await tasks.start();
  }
};

module.exports.autonomous = async function verifyWatchdog(tasks, sessionId, childId) {
  const { shared, sessions } = require('../../electron/agent-shared');
  const { readDelivery } = require('../../electron/agent-collaboration-delivery');
  const { collectDelegations } = require('../../electron/agent-delegation-delivery');
  const parent = (await sessions())[sessionId];
  const delivery = () => readDelivery(parent, 'delegate-inactive:' + childId + ':0');
  const sweep = () => collectDelegations(shared.state, childId);
  await tasks.stop();
  const now = Date.now;
  let minutes = 9;
  const clock = mock.method(Date, 'now', () => now() + minutes * 60000);
  try {
    await tasks.progressNote({ note: 'Revisando el expediente' }, childId);
    minutes = 11;
    await sweep();
    assert.equal((await delivery()).state, 'pending', 'un avance reciente retrasa el aviso');
    minutes = 20;
    await sweep();
    const first = await delivery();
    assert.notEqual(first.state, 'pending');
    await sweep();
    assert.equal((await delivery()).request_id, first.request_id);
  } finally {
    clock.mock.restore();
    await tasks.start();
  }
};
