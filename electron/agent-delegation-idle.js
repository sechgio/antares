'use strict';

const { shared, ctx, sessions, conversation } = require('./agent-shared');
const { submitDelivery } = require('./agent-collaboration-delivery');

const IDLE_MS = 10 * 60_000;
const NOTE =
  'El agente lleva 10 minutos sin actividad. El encargo sigue abierto. Revisa su estado antes de decidir cómo continuar. No repitas la tarea.';

function lastActivity(child) {
  return Math.max(child.updated_at || 0, child.delegation.started_at || 0, child.delegation.progress_updated_at || 0);
}

async function inactive(child) {
  const job = child.delegation;
  if (job.status !== 'working' || job.report || job.awaiting_user || job.handoff) return false;
  if (job.idle_alert?.round === (job.round || 0)) return false;
  const cutoff = Date.now() - IDLE_MS;
  if (lastActivity(child) > cutoff) return false;
  const live = shared.live.get(child.conversationId);
  if (live?.generation?.message?.timestamp > cutoff) return false;
  const page = await (await conversation(child.id)).entries({}, 20, undefined, ctx());
  return !page.items.some((item) => item.model?.[0]?.timestamp > cutoff || item.data?.ts > cutoff);
}

async function claim(child, waitId) {
  const state = shared.state;
  const round = child.delegation.round || 0;
  return state.harness.commit(async (tx) => {
    const row = (await tx.doc(state.SessionsDoc)).sessions[child.id];
    const job = row?.delegation;
    if (!job || row.deleted || job.status !== 'working' || (job.round || 0) !== round) return false;
    if (job.idle_alert?.round === round || lastActivity(row) > Date.now() - IDLE_MS) return false;
    if (!waitId && Object.values(job.inline_waits || {}).some((deadline) => deadline > Date.now())) return false;
    job.idle_alert = { round, waitId };
    return true;
  }, ctx());
}

async function warning(child, waitId) {
  if (!(await inactive(child)) || !(await claim(child, waitId))) return;
  return { kind: 'delegation', event: 'inactive', session_id: child.id, note: NOTE };
}

async function notify(child) {
  const job = child.delegation;
  const round = job.round || 0;
  const retry = job.idle_alert?.round === round && !job.idle_alert.waitId && !job.idle_alert.sent;
  if (!retry && !(await warning(child, ''))) return;
  const parent = (await sessions())[job.parent_session_id];
  if (!parent || parent.deleted) return;
  const requestId = `delegate-inactive:${child.id}:${round}`;
  const conv = await conversation(parent.id);
  await require('./agent-projection').ensureWatcher(parent);
  await submitDelivery(conv, parent.id, {
    resume: true,
    input: {
      requestId,
      whenBusy: 'followUp',
      content: shared.CONTEXT_MARKER + '\nDelegación ' + child.id + '. ' + NOTE,
    },
    confirm: () =>
      shared.state.harness.commit(async (tx) => {
        const alert = (await tx.doc(shared.state.SessionsDoc)).sessions[child.id]?.delegation?.idle_alert;
        if (alert?.round === round) alert.sent = true;
      }, ctx()),
  });
}

module.exports = { warning, notify };
