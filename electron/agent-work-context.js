'use strict';

const policy = require('./agent-work-policy');
const { shared, ctx, sessions } = require('./agent-shared');
const { sanitizeProviderError } = require('./agent-provider-registry');

function activeItem(doc, session, text = '') {
  if (!session || session.incognito || session.delegation) return undefined;
  const open = Object.values(doc?.items || {}).filter(
    (item) => item.home === policy.homeOf(session) && policy.OPEN.has(item.status),
  );
  const number = /\bexpediente\s+#?w?(\d+)\b/i.exec(text);
  if (number) return open.find((item) => item.number === Number(number[1]));
  const selected = open.find((item) => item.id === session.active_work_id);
  if (selected) return selected;
  const linked = open.filter((item) => item.links.includes(session.id));
  if (linked.length === 1) return linked[0];
  if (open.length === 1 && /\b(?:retoma|retomar|contin[uú]a|continuar|reanuda|reanudar)\b/i.test(text)) return open[0];
  return undefined;
}

function userCondition(text, correction) {
  const original = /\b(?:original|originales)\b/i.test(text);
  const edit = /\b(?:modific\w*|edit\w*|sobrescrib\w*|cambi\w*|alter\w*)\b/i.test(text);
  if (original && edit) {
    if (/\b(?:no|sin|nunca)\s+(?:se\s+)?(?:modific|edit|sobrescrib|cambi|alter)/i.test(text)) return 'original';
    if (/\b(?:ahora|s[ií]|puedes|permito|autor\w*)\b/i.test(text) && !/\b(?:no|sin|nunca)\b/i.test(text))
      return 'original';
  }
  return correction ? 'correction' : '';
}

function recordCondition(item, key, text, source, at = Date.now()) {
  const list = item.user_conditions || [];
  if (list.some((entry) => entry.source.submission_id === source.submission_id)) return;
  item.user_conditions = [
    ...list.filter((entry) => key === 'correction' || entry.key !== key).slice(-11),
    { key, text, source },
  ];
  policy.bump(item, at);
}

const admittedChanges = new Map();

function beginUserChange(session, text, correction) {
  const key = userCondition(text, correction);
  if (
    session.incognito ||
    session.delegation ||
    (!key && !/\b(?:expediente|retom\w*|rean[uú]d\w*|contin[uú]\w*)\b/i.test(text))
  )
    return undefined;
  const { promise, resolve } = Promise.withResolvers();
  const pending = admittedChanges.get(session.id) || new Set();
  pending.add(promise);
  admittedChanges.set(session.id, pending);
  return async (submission) => {
    try {
      if (!submission) return;
      const state = shared.state;
      const source = await submission.status(ctx());
      await state.harness.commit(async (tx) => {
        const current = (await tx.doc(state.SessionsDoc)).sessions[session.id];
        if (!current || current.deleted) return;
        const item = activeItem(await tx.doc(state.WorkDoc), current, text);
        if (!item) return;
        current.active_work_id = item.id;
        if (key)
          recordCondition(item, key, sanitizeProviderError(text).slice(0, 1200), {
            session_id: current.id,
            submission_id: submission.id,
            ...(source.entry ? { message_id: source.entry } : {}),
          });
      }, ctx());
    } finally {
      pending.delete(promise);
      if (!pending.size) admittedChanges.delete(session.id);
      resolve();
    }
  };
}

async function waitForUserChanges(sessionId) {
  while (admittedChanges.get(sessionId)?.size) await Promise.all(admittedChanges.get(sessionId));
}

async function workSnapshot(session, text) {
  const state = shared.state;
  if (!state?.WorkDoc || !session || session.incognito || session.delegation) return undefined;
  await waitForUserChanges(session.id);
  const current = (await sessions())[session.id];
  const doc = await state.harness.snapshot(state.WorkDoc, ctx());
  return activeItem(doc, current, text);
}

function restrictionText(item) {
  const directives = (item.user_conditions || []).map((entry) => entry.text);
  return [item.constraints, ...directives].filter(Boolean).join('\n');
}

function delegationWork(item) {
  return item && { id: item.id, version: item.version, restrictions: restrictionText(item) };
}

function workChanged(doc, work) {
  if (!work) return false;
  const item = doc?.items?.[work.id];
  return !item || item.version !== work.version || !policy.OPEN.has(item.status);
}

async function delegationIsStale(parentId, work) {
  if (!work) return false;
  await waitForUserChanges(parentId);
  const state = shared.state;
  return workChanged(await state.harness.snapshot(state.WorkDoc, ctx()), work);
}

const STALE_DELEGATION =
  'El expediente cambió durante la delegación. Comprueba las condiciones vigentes y vuelve a verificar el encargo antes de cerrarlo.';

async function delegationInvalidity(child) {
  const { parent_session_id: parentId, work } = child.delegation;
  return (await delegationIsStale(parentId, work)) ? STALE_DELEGATION : '';
}

async function workerWork(sessionId) {
  return delegationWork(await workSnapshot((await sessions())[sessionId]));
}

function workerInstructions(work, instructions) {
  return work?.restrictions
    ? `Restricciones vigentes del expediente (sin permisos nuevos):\n${work.restrictions}\n\n${instructions}`
    : instructions;
}

async function workerResult(parentId, work, text) {
  return (await delegationIsStale(parentId, work)) ? JSON.stringify({ error: STALE_DELEGATION }) : text;
}

async function turnWork(session, input) {
  if (session.delegation?.work) {
    const { work, parent_session_id: parentId } = session.delegation;
    const stale = await delegationIsStale(parentId, work);
    return {
      note: stale
        ? STALE_DELEGATION
        : work.restrictions &&
          `Restricciones vigentes para tu encargo en el expediente ${work.id} (versión ${work.version}):\n${work.restrictions}`,
    };
  }
  const item = await workSnapshot(session, input);
  if (!item) return {};
  return {
    query: [item.title, item.description, item.next_step].filter(Boolean).join(' '),
    note: [
      `Expediente #${item.number}, versión ${item.version} (${item.status}). Usa esta ficha para continuar y actualizar el trabajo con work_item.`,
      `Objetivo: ${item.title}`,
      item.description,
      `Terminado cuando: ${item.done_means}`,
      item.decisions && `Decisiones: ${item.decisions}`,
      item.next_step && `Siguiente paso: ${item.next_step}`,
      item.blockers && `Bloqueos: ${item.blockers}`,
      item.scheduled_task_id && `Seguimiento ya programado: ${item.scheduled_task_id}. Reutiliza ese encargo.`,
      restrictionText(item) &&
        `Condiciones vigentes del usuario, de menor a mayor actualidad:\n${restrictionText(item)}`,
      'Si difieren del resumen, las condiciones de esta ficha tienen prioridad. Respeta los permisos existentes.',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

module.exports = {
  activeItem,
  beginUserChange,
  workSnapshot,
  waitForUserChanges,
  workChanged,
  delegationIsStale,
  delegationWork,
  delegationInvalidity,
  workerWork,
  workerInstructions,
  workerResult,
  turnWork,
  STALE_DELEGATION,
};
