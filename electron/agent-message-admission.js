'use strict';

const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { shared, ctx, bridge, validation } = require('./agent-shared');
const { beginUserChange, prepareUserChange, applyUserChange } = require('./agent-work-context');
const { homeOf } = require('./agent-work-policy');

const inFlight = new Map();

function defineMessageAdmissions(pi) {
  return pi.defineDoc({
    checkpointWhen: () => false,
    kind: 'antares.agent.message-admissions',
    version: 1,
    scope: 'session',
    initial: () => ({ pending: {} }),
  });
}

function admissionKey(session, requestId) {
  return JSON.stringify([session.conversationId, requestId]);
}

function consumeAttachments(ids) {
  for (const id of ids) shared.attachments.delete(id);
}

async function applyAdmission(tx, state, current, intent, submission) {
  if (!current || current.deleted || current.conversationId !== intent.conversationId) return;
  await applyUserChange(tx, state, current, intent.work, submission, intent.at);
  const modules = new Map((current.modules || []).map((entry) => [entry.id, entry]));
  for (const entry of intent.modules) modules.set(entry.id, { ...entry });
  current.modules = [...modules.values()].slice(-12);
  current.updated_at = Math.max(current.updated_at || 0, intent.at);
  if ((current.title === 'Conversación' || current.title === current.profile?.name) && intent.title)
    current.title = intent.title;
}

async function finalizeRequest(state, session, requestId) {
  const key = admissionKey(session, requestId);
  const saved = await state.harness.snapshot(state.MessageAdmissionsDoc, ctx());
  const approvals = saved?.pending[key]?.approvals;
  if (approvals?.length) await denyOriginalApprovals(state, session, requestId, approvals);
  const { submission, attachments } = await state.harness.commit(async (tx) => {
    const receipt = await tx.submissionByRequest(session.conversationId, requestId);
    if (receipt?.type !== 'input') return { submission: receipt, attachments: [] };
    const { pending } = await tx.doc(state.MessageAdmissionsDoc);
    const intent = pending[key];
    if (!intent) return { submission: receipt, attachments: [] };
    const { sessions } = await tx.doc(state.SessionsDoc);
    await applyAdmission(tx, state, sessions[session.id], intent, receipt);
    const attachments = [...intent.attachments];
    delete pending[key];
    return { submission: receipt, attachments };
  }, ctx());
  consumeAttachments(attachments);
  return submission;
}

async function denyOriginalApprovals(state, session, requestId, ids) {
  const receipt = await state.harness.commit((tx) => tx.submissionByRequest(session.conversationId, requestId), ctx());
  if (receipt?.type !== 'input' || receipt.status !== 'queued') return;
  const { approvals } = await bridge('agent_internal_approvals_pending', { session_id: session.id });
  for (const { id } of approvals.filter((approval) => ids.includes(approval.id))) {
    try {
      await bridge('agent_internal_approval_decide', { approval_id: id, approve: false, source: 'cancel' });
    } catch (error) {
      const { approval } = await bridge('agent_internal_approval_status', { approval_id: id });
      if (approval?.status === 'pending') throw error;
    }
    require('./agent-tool-gating').notifyDecision(id);
  }
}

async function sendOrReplay(session, requestId, send) {
  if (!requestId) return send();
  const state = shared.state;
  const key = admissionKey(session, requestId);
  const previous = inFlight.get(key) || Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(async () => {
      const submission = await finalizeRequest(state, session, requestId);
      return submission ? { accepted: true, duplicate: true, receipt: submissionStatus(submission) } : send();
    });
  inFlight.set(key, next);
  try {
    return await next;
  } finally {
    if (inFlight.get(key) === next) inFlight.delete(key);
  }
}

function submissionStatus(submission) {
  if (submission?.type !== 'input') return { status: 'missing' };
  return {
    status: submission.status,
    submission_id: submission.id,
    ...(submission.entry === undefined ? {} : { entry_id: submission.entry }),
    ...(submission.answer === undefined ? {} : { answer_id: submission.answer }),
  };
}

function readMessageStatus(session, requestId) {
  const state = shared.state;
  return state.harness.commit(async (tx) => {
    const { pending } = await tx.doc(state.MessageAdmissionsDoc);
    const submission = await tx.submissionByRequest(session.conversationId, requestId);
    if (pending[admissionKey(session, requestId)]) return { status: 'finalizing' };
    return submissionStatus(submission);
  }, ctx());
}

async function prepareAdmission(
  state,
  session,
  requestId,
  { content, title, modules, attachments, approvals },
  change,
) {
  return state.harness.commit(async (tx) => {
    const current = (await tx.doc(state.SessionsDoc)).sessions[session.id];
    if (!current || current.deleted || current.conversationId !== session.conversationId)
      throw validation('La conversación ya no está disponible');
    const intent = {
      sessionId: session.id,
      conversationId: session.conversationId,
      title: title ?? content.slice(0, 60),
      modules,
      attachments,
      at: Date.now(),
      work: change ? await prepareUserChange(tx, state, current, content, change.key) : null,
      ...(approvals.length ? { approvals } : {}),
    };
    (await tx.doc(state.MessageAdmissionsDoc)).pending[admissionKey(session, requestId)] = { ...intent, requestId };
  }, ctx());
}

async function discardUnadmitted(state, session, requestId) {
  await state.harness.commit(async (tx) => {
    const submission = await tx.submissionByRequest(session.conversationId, requestId);
    if (submission?.type === 'input') return;
    delete (await tx.doc(state.MessageAdmissionsDoc)).pending[admissionKey(session, requestId)];
  }, ctx());
}

async function admitPreparedMessage(session, requestId, details, submit) {
  const state = shared.state;
  requestId ||= `message:${randomUUID()}`;
  const change = beginUserChange(session, details.content, details.correction);
  try {
    await prepareAdmission(state, session, requestId, details, change);
    await submit(requestId).catch(async (error) => {
      try {
        await discardUnadmitted(state, session, requestId);
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], 'Falló el envío y no se pudo descartar la solicitud pendiente.');
      }
      throw error;
    });
    return submissionStatus(await finalizeRequest(state, session, requestId));
  } finally {
    change?.release();
  }
}

async function reconcileAdmissions(state, context, { conversationId, workHome, discardUnadmitted = false }) {
  const saved = await state.harness.snapshot(state.MessageAdmissionsDoc, context);
  if (!saved || !Object.keys(saved.pending).length) return;
  const consumed = await state.harness.commit(async (tx) => {
    const journal = await tx.doc(state.MessageAdmissionsDoc);
    const { sessions } = await tx.doc(state.SessionsDoc);
    const accepted = [];
    for (const [key, intent] of Object.entries(journal.pending)) {
      const session = sessions[intent.sessionId];
      const affectsWork = workHome && intent.work && session && homeOf(session) === workHome;
      if (!discardUnadmitted && intent.conversationId !== conversationId && !affectsWork) continue;
      const submission = await tx.submissionByRequest(intent.conversationId, intent.requestId);
      if (submission?.type === 'input') {
        if (!intent.approvals?.length || submission.status !== 'queued') accepted.push({ key, intent, submission });
      } else if (discardUnadmitted) delete journal.pending[key];
    }
    const attachments = [];
    for (const { key, intent, submission } of accepted.sort((a, b) => a.submission.id - b.submission.id)) {
      await applyAdmission(tx, state, sessions[intent.sessionId], intent, submission);
      attachments.push(...intent.attachments);
      delete journal.pending[key];
    }
    return attachments;
  }, context);
  consumeAttachments(consumed);
}

async function recoverAdmissions(state) {
  await reconcileAdmissions(state, ctx(), { discardUnadmitted: true });
  const saved = await state.harness.snapshot(state.MessageAdmissionsDoc, ctx());
  for (const intent of Object.values(saved?.pending || {})) {
    try {
      await finalizeRequest(state, { id: intent.sessionId, conversationId: intent.conversationId }, intent.requestId);
    } catch {
      console.warn('[agent] No se pudo confirmar una corrección admitida. Se conserva para reintentar.');
    }
  }
}

function reconcileWorkAdmissions(workHome) {
  return reconcileAdmissions(shared.state, ctx(), { workHome });
}

async function waitForTurnAdmission(session, conversationId, context) {
  const state = shared.state;
  const workHome = session && !session.incognito && !session.delegation ? homeOf(session) : undefined;
  for (;;) {
    try {
      await reconcileAdmissions(state, context, { conversationId, workHome });
      return;
    } catch {
      // @external(Pi) Salvo cancelación, Pi informa del error de beforeRequest y continúa con la solicitud.
      await shared.deps.chord.awaitWithContext(delay(250), context);
    }
  }
}

module.exports = {
  defineMessageAdmissions,
  sendOrReplay,
  readMessageStatus,
  admitPreparedMessage,
  recoverAdmissions,
  reconcileWorkAdmissions,
  waitForTurnAdmission,
};
