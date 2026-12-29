'use strict';

const { ctx, shared } = require('./agent-shared');

async function resumeAbortedQueue(conv, taskId) {
  if (!shared.deps.current) return;
  const { InboxDoc, LiveDoc } = shared.deps.pi;
  return require('./agent-projection').withWatcher(conv.id, () =>
    conv.commit(async (tx) => {
      const live = await tx.doc(LiveDoc, conv.id);
      if (live.run || live.runFailure?.reason !== 'aborted' || live.runFailure.taskId !== taskId) return;
      const inbox = await tx.doc(InboxDoc, conv.id);
      if (inbox.items.some((item) => item.mode !== 'write')) {
        await conv.admit(tx, { type: 'continue', requestId: `drain-aborted:${taskId}` });
      }
    }, ctx()),
  );
}

module.exports = { resumeAbortedQueue };
