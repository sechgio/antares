'use strict';

const policy = require('./agent-work-policy');
const ledger = require('./agent-ledger');
const { shared, ctx, sessions, conversation, validation } = require('./agent-shared');
const { quoted } = require('./agent-task-utils');
const { sanitizeProviderError } = require('./agent-provider-registry');

const RESUME = /^\s*(?:retoma(?:r)?|contin[uú]a(?:r)?|reanuda(?:r)?|sigue|seguir)\b(?:\s+con\b)?\s*(.*)/i;

function titleWords(text) {
  return text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\b(?:el|la|los|las|de|del|expediente)\b/g, ' ')
    .trim().replace(/ +/g, ' ');
}

function resolveItem(doc, session, text = '') {
  if (!session || session.deleted || session.incognito || session.delegation) return {};
  const open = Object.values(doc?.items || {}).filter(
    (item) => item.home === policy.homeOf(session) && policy.OPEN.has(item.status),
  );
  const number = /\bexpediente\s+#?w?(\d+)\b/i.exec(text);
  if (number) return { item: open.find((item) => item.number === Number(number[1])) };
  const resume = RESUME.exec(text);
  if (resume) {
    const title = titleWords(resume[1]);
    const words = title.split(' ');
    const matches = title
      ? open.filter((item) => {
          const itemWords = new Set(titleWords(item.title).split(' '));
          return words.every((word) => itemWords.has(word));
        })
      : open;
    if (matches.length === 1) return { item: matches[0] };
    if (title || matches.length > 1) return { candidates: matches };
  }
  const selected = open.find((item) => item.id === session.active_work_id);
  if (selected) return { item: selected };
  const linked = open.filter((item) => item.links.includes(session.id));
  return { item: linked.length === 1 ? linked[0] : undefined };
}

function activeItem(doc, session, text) {
  return resolveItem(doc, session, text).item;
}

function userCondition(text, correction) {
  const original = /\b(?:original|originales)\b/i.test(text);
  const edit = /\b(?:modific\w*|edit\w*|sobrescrib\w*|cambi\w*|alter\w*|toc\w*|toqu\w*)\b/i.test(text);
  if (original && edit) {
    if (/\b(?:no|sin|nunca)\s+(?:se\s+|lo\s+)?(?:modific|edit|sobrescrib|cambi|alter|toc|toqu)/i.test(text))
      return 'original';
    if (/\b(?:ahora|s[ií]|puedes|permito|autor\w*)\b/i.test(text) && !/\b(?:no|sin|nunca)\b/i.test(text))
      return 'original';
  }
  return correction || ledger.isCondition(text) ? 'correction' : '';
}

function recordCondition(item, key, text, source, at = Date.now()) {
  const list = item.user_conditions || [];
  if (
    list.some(
      (entry) =>
        entry.source.submission_id === source.submission_id ||
        (key !== 'correction' && entry.key === key && entry.source.submission_id > source.submission_id),
    )
  )
    return;
  const condition = { key, text, source };
  const next = [...list.filter((entry) => key === 'correction' || entry.key !== key), condition]
    .sort((a, b) => a.source.submission_id - b.source.submission_id)
    .slice(-12);
  if (!next.includes(condition)) return;
  item.user_conditions = next;
  policy.bump(item, at);
}

const admittedChanges = new Map();

function beginUserChange(session, text, correction) {
  const key = userCondition(text, correction);
  if (session.incognito || session.delegation || (!key && !RESUME.test(text) && !/\bexpediente\b/i.test(text)))
    return undefined;
  const { promise, resolve } = Promise.withResolvers();
  const home = policy.homeOf(session);
  const pending = admittedChanges.get(home) || new Set();
  pending.add(promise);
  admittedChanges.set(home, pending);
  return {
    key,
    release() {
      pending.delete(promise);
      if (!pending.size) admittedChanges.delete(home);
      resolve();
    },
  };
}

async function globalLedgerAllowed(tx, state, session) {
  if (!session.profile?.id || session.profile.portable) return true;
  const profile = (await tx.doc(state.ProfilesDoc)).profiles[session.profile.id];
  return !!profile && profile.memory_scope !== 'none';
}

async function prepareUserChange(tx, state, session, text, key) {
  const item = activeItem(await tx.doc(state.WorkDoc), session, text);
  if (!item && !(await globalLedgerAllowed(tx, state, session))) return null;
  return item || key ? { itemId: item?.id || null, key, text: key ? ledger.clean(text).slice(0, 1200) : '' } : null;
}

async function applyUserChange(tx, state, session, change, submission, at) {
  if (!change || session.incognito || session.delegation) return;
  const doc = await tx.doc(state.WorkDoc);
  const item = doc.items[change.itemId];
  if (change.itemId && (!item || item.home !== policy.homeOf(session) || !policy.OPEN.has(item.status))) return;
  if (!item && !(await globalLedgerAllowed(tx, state, session))) return;
  if (item && session.updated_at <= at) session.active_work_id = item.id;
  if (change.key && ledger.correctionScope(change.text) !== 'turn') {
    const source = {
      session_id: session.id,
      submission_id: submission.id,
      ...(submission.entry ? { message_id: submission.entry } : {}),
    };
    ledger.update(ledger.store(doc, session, item), { rules_add: [change.text] }, source,
      item?.id || ledger.globalScope(session), at, change.key);
    if (item) recordCondition(item, change.key, change.text, source, at);
  }
}

async function waitForUserChanges(sessionId) {
  const session = (await sessions())[sessionId];
  if (!session) return;
  const home = policy.homeOf(session);
  while (admittedChanges.get(home)?.size) await Promise.all(admittedChanges.get(home));
  await require('./agent-message-admission').reconcileWorkAdmissions(home);
}

async function resolveWork(session, text, global = true) {
  const state = shared.state;
  if (!state?.WorkDoc || !session || session.incognito || session.delegation) return {};
  await waitForUserChanges(session.id);
  const current = (await sessions())[session.id];
  const doc = await state.harness.snapshot(state.WorkDoc, ctx());
  const resolved = resolveItem(doc, current, text);
  if (!current || current.deleted || current.incognito || current.delegation) return {};
  const book = ledger.context(global ? doc : null, current, resolved.item);
  return { ...resolved, ledger: book, memorySessions: exclusiveWorkLinks(doc, resolved.item) };
}

function exclusiveWorkLinks(doc, active) {
  if (!active) return undefined;
  const otherLinks = new Set(Object.values(doc.items)
    .filter((item) => item.id !== active.id && item.home === active.home)
    .flatMap((item) => item.links));
  return active.links.filter((sessionId) => !otherLinks.has(sessionId));
}

async function workSnapshot(session) {
  return (await resolveWork(session)).item;
}

function restrictionText(item, book) {
  return [item.constraints, book ?? ledger.render(ledger.forItem(item))].filter(Boolean).join('\n');
}

const ORIGIN_MAX = 1200;

function userRequest(entries) {
  const pos = entries.findLastIndex(entry => entry.kind === 'pi.user' && entry.model?.[0]);
  if (pos < 0) return '';
  const notice = entries[pos + 1];
  const group = notice?.kind === shared.NOTICE_KIND && notice.data?.grouped;
  if (!Array.isArray(group) || group.at(-1) !== entries[pos].id) return originText(entries[pos]);
  const ids = new Set(group);
  const parts = entries.filter(e => e.kind === 'pi.user' && ids.has(e.id)).map(originText);
  return quoted(parts.filter(Boolean).join(' '), ORIGIN_MAX);
}

function originText(last) {
  const content = last?.model[0].content;
  const blocks =
    typeof content === 'string'
      ? [{ type: 'text', text: content }]
      : (content || []).filter((block) => block && block.type === 'text');
  const first = String(blocks[0]?.text || '');
  if (!first || first.startsWith(shared.CONTEXT_MARKER) || first.startsWith(shared.CHECK_MARKER)) return '';
  return quoted(require('./agent-compaction').redactSecrets(sanitizeProviderError(first)), ORIGIN_MAX);
}

function delegationWork(item, book) {
  return item && {
    id: item.id, version: item.version, restrictions: restrictionText(item, book),
    ...policy.brief(item), done_means: item.done_means || '',
  };
}

async function delegationAssignment(parent, fork) {
  const profile = await require('./agent-tool-registry').sessionProfile(parent);
  const resolved = await resolveWork(parent, '', require('./agent-memory-trace').allowsMemory(parent, profile));
  const work = delegationWork(resolved.item, resolved.ledger);
  if (work && fork) throw validation('Delega el paso y sus fuentes autorizadas sin copiar el chat del expediente.');
  const entries = await require('./agent-projection').allEntries(await conversation(parent.id));
  const origin = userRequest(entries);
  return { ...(origin && { origin }), ...(work && { work }) };
}

function withDelegationAssignment(previous, assignment) {
  const next = { ...previous, ...assignment };
  if (!assignment.origin) delete next.origin;
  if (!assignment.work) delete next.work;
  return next;
}

function delegationPlan(job, parentPlanText) {
  return job.work ? '' : parentPlanText(job.parent_session_id);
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

async function delegationReportFor(child, entries, readOutcome, formatReport) {
  const stale = await delegationInvalidity(child);
  if (stale) return { outcome: { kind: 'blocked', reason: stale }, report: stale };
  const outcome = await require('./agent-delegation-review').review(child, readOutcome(child, entries), entries);
  if (!outcome) return {};
  return { outcome, report: formatReport(child, entries, outcome) };
}

async function workerWork(spec, sessionId) {
  if (spec.kind === 'subagent') return delegationWork(await workSnapshot((await sessions())[sessionId]));
  return undefined;
}

function workerInstructions(work, instructions) {
  if (!work) return instructions;
  const restrictions = work.restrictions && `Restricciones vigentes del expediente (sin permisos nuevos):\n${work.restrictions}`;
  return [restrictions, ...briefNote(work), instructions].filter(Boolean).join('\n\n');
}

async function workerResult(parentId, work, text) {
  return (await delegationIsStale(parentId, work)) ? JSON.stringify({ error: STALE_DELEGATION }) : text;
}

function briefNote(item) {
  const { explored, decided } = policy.brief(item);
  return [explored && `Explorado (no aprobado): ${explored}`, decided && `Decisiones: ${decided}`];
}

async function turnWork(session, input, global) {
  if (session.delegation?.work) {
    const { work, parent_session_id: parentId } = session.delegation;
    const stale = await delegationIsStale(parentId, work);
    return {
      note: stale
        ? STALE_DELEGATION
        : [
            work.restrictions &&
              `Restricciones vigentes para tu encargo en el expediente ${work.id} (versión ${work.version}):\n${work.restrictions}`,
            ...briefNote(work),
            work.done_means && `Terminado cuando: ${work.done_means}`,
          ].filter(Boolean).join('\n'),
    };
  }
  const { item, candidates, memorySessions, ledger: book } = await resolveWork(session, input, global);
  if (candidates?.length) {
    const labels = candidates.slice(0, 8).map(({ number, title }) => ({ number, title }));
    return { ledger: book, memorySessions: [], note: `Hay varios expedientes que coinciden. Antes de continuar, pregunta cuál quiere retomar. Opciones: ${JSON.stringify(labels)}` };
  }
  if (candidates) return { ledger: book, memorySessions: [], note: 'No se encontró un expediente abierto autorizado con ese título. Pide el título exacto o el número antes de continuar.' };
  if (!item) return { ledger: book };
  return {
    ledger: book,
    workId: item.id,
    doneMeans: item.done_means,
    workVersion: item.version,
    workSince: memorySessions.includes(session.id) ? item.created_at : Infinity,
    query: [item.title, item.description, item.next_step].filter(Boolean).join(' '),
    memorySessions,
    note: [
      `Expediente #${item.number}, versión ${item.version} (${item.status}). Usa esta ficha para continuar y actualizar el trabajo con work_item.`,
      `Objetivo: ${item.title}`,
      item.description,
      `Terminado cuando: ${item.done_means}`,
      ...briefNote(item),
      item.next_step && `Siguiente paso: ${item.next_step}`,
      item.blockers && `Bloqueos: ${item.blockers}`,
      item.scheduled_task_id && `Seguimiento ya programado: ${item.scheduled_task_id}. Reutiliza ese encargo.`,
      item.constraints && `Condiciones vigentes del usuario:\n${item.constraints}`,
      'Si difieren del resumen, las condiciones de esta ficha tienen prioridad. Respeta los permisos existentes.',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

module.exports = {
  userCondition,
  ORIGIN_MAX,
  userRequest,
  delegationAssignment,
  withDelegationAssignment,
  delegationPlan,
  activeItem,
  beginUserChange,
  prepareUserChange,
  applyUserChange,
  workSnapshot,
  waitForUserChanges,
  workChanged,
  delegationIsStale,
  delegationWork,
  delegationInvalidity,
  delegationReportFor,
  workerWork,
  workerInstructions,
  workerResult,
  turnWork,
  STALE_DELEGATION,
};
