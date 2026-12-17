'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { setImmediate: nextTurn } = require('node:timers/promises');

async function checkHistory() {
  const { saveCanvasHistoryIncrementally: save } = await import('../frontend/src/api/canvasHistoryTransport.ts');
  const active = { type: 'diff', undoDiff: {}, redoDiff: {} };
  async function saveAndClose() {
    const removed = { ...active };
    const undone = { ...active };
    await save(async () => ({ success: true, digest: 'a' }), 'doc', [active, removed], [undone]);
    return [new WeakRef(removed), new WeakRef(undone)];
  }
  const refs = await saveAndClose();
  await nextTurn();
  global.gc();
  for (const ref of refs) assert.equal(ref.deref(), undefined, 'la caché no retiene pasos de un editor cerrado');
  let sent;
  await save(
    async (params) => {
      sent = params;
      return { success: true, digest: 'b' };
    },
    'doc',
    [active, { ...active }],
    [active],
  );
  assert.equal(sent.past_prefix, 1);
  assert.equal(sent.future_prefix, 0);
  assert.equal(sent.base_digest, 'a');
}

if (global.gc) {
  checkHistory().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  execFileSync(process.execPath, ['--expose-gc', __filename], { stdio: 'inherit' });
}
