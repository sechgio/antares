'use strict';

const { shared, ctx, wakeWaiters } = require('./agent-shared');

class DeliveryConfirmationPendingError extends Error {
  constructor(delivery, cause) {
    super(cause?.message || 'Confirmación de entrega pendiente', { cause });
    this.name = 'DeliveryConfirmationPendingError';
    this.delivery = delivery;
  }
}

function receipt(recipientId, requestId, record, missing = 'pending') {
  return {
    request_id: requestId,
    recipient_session_id: recipientId,
    state: record?.status ?? missing,
    ...(record?.entry ? { entry_id: record.entry } : {}),
  };
}

async function readDelivery(recipient, requestId, tx) {
  if (!recipient.conversationId) return receipt(recipient.id, requestId, undefined, 'unreachable');
  const read = (transaction) => transaction.submissionByRequest(recipient.conversationId, requestId);
  const record = await (tx ? read(tx) : shared.state.harness.commit(read, ctx()));
  return receipt(recipient.id, requestId, record, recipient.deleted ? 'unreachable' : 'pending');
}

function admitted(delivery) {
  return delivery.state !== 'pending' && delivery.state !== 'unreachable';
}

async function submit(conv, draft, context) {
  try {
    const handle = await conv.submit(draft, context);
    return await handle.status(context);
  } catch (error) {
    const committed = await conv.commit((tx) => tx.submissionByRequest(conv.id, draft.requestId), context);
    if (committed?.type === draft.type) return committed;
    throw error;
  }
}

async function submitDelivery(conv, recipientId, { notice, input, beforeInput, confirm, resume }) {
  const context = ctx();
  let record = resume
    ? await conv.commit((tx) => tx.submissionByRequest(conv.id, input.requestId), context)
    : undefined;
  if (record?.type !== 'input') {
    if (notice) await submit(conv, { ...notice, type: 'write' }, context);
    if (beforeInput && !(await beforeInput())) return undefined;
    record = await submit(conv, { ...input, type: 'input' }, context);
  }
  const delivery = receipt(recipientId, input.requestId, record);
  try {
    await confirm?.(delivery);
  } catch (error) {
    throw new DeliveryConfirmationPendingError(delivery, error);
  } finally {
    wakeWaiters();
  }
  return delivery;
}

module.exports = { DeliveryConfirmationPendingError, readDelivery, admitted, submitDelivery };
