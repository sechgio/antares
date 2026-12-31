'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { shared } = require('../electron/agent-shared');
const watcher = require('../electron/agent-file-watcher');

async function testInventory() {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'antares-inventory-'));
  const target = path.join(folder, 'reports');
  const task = { id: 't1', status: 'pending', trigger: { type: 'file_changed', path: target, pattern: '*.xlsx' } };
  const doc = { tasks: { t1: task } };
  const harness = {
    snapshot: async () => doc,
    commit: async (write) => write({ doc: async () => doc }),
  };
  shared.state = { harness };
  shared.deps = { chord: {} };
  try {
    await assert.rejects(watcher.syncWatchers(), { code: 'ENOENT' });
    assert.equal(doc.file_versions, undefined);
    assert.equal(watcher._watchers.size, 0);
    assert.equal(task.paused, true);
    await fs.mkdir(target);
    await require('../electron/agent-task-control').setTaskPaused({ id: task.id, paused: false });
    assert.ok(!task.paused);
    await watcher.syncWatchers();
    assert.deepEqual(doc.file_versions.t1, {});
    assert.equal(watcher._watchers.size, 1);
    harness.snapshot = async () => {
      throw new Error('snapshot failed');
    };
    await assert.rejects(watcher.syncWatchers(), /snapshot failed/);
    assert.equal(watcher._watchers.size, 1);
  } finally {
    watcher.stop();
    await fs.rm(folder, { recursive: true, force: true });
  }
}

testInventory().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
