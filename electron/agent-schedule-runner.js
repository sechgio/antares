'use strict';

const crypto = require('node:crypto');
const { shared, ctx, conversation, wakeWaiters, sessions } = require('./agent-shared');
const {
  isActiveTask,
  recordRun,
  recordDelivery,
  deliveryNotice,
  transition,
  submissionOutcome,
  deliveryAcceptance,
  MAX_STOP_REASON_CHARS,
  canContinueTask,
  submitContinuation,
  TASK_REPORT_PROMPT,
  consecutiveFailures,
} = require('./agent-task-utils');
const { isRecurring, nextOccurrence } = require('./agent-schedule');
const queue = require('./agent-queue');
const taskEvents = require('./agent-events-fire');
const { collectDelegations } = require('./agent-delegation-delivery');
const { dreamTick, captureTick, abortDream, resetDreamCheck } = require('./agent-memory-jobs');
const { proactiveTick, stopProactive } = require('./agent-proactive-runner');
const { isStopping, submitTaskInput, taskRequestId } = require('./agent-task-control');

// Una rutina que falla en racha quema presupuesto sin avisar; tras este número
// de fallos consecutivos se detiene y escala al usuario en vez de reintentar.
const MAX_CONSECUTIVE_FAILURES = 3;

let timer = null;
let ticking = null;
let claimToken = null;
let reconciled = false;
let reconciling = null;

// Una rutina o encargo que falla en racha quema presupuesto sin avisar; al
// alcanzar el circuit breaker queda bloqueado y visible para el usuario en
// lugar de reintentar para siempre. Debe llamarse tras registrar la corrida.
function haltIfFailingStreak(current, error) {
  const streak = consecutiveFailures(current.runs);
  if (streak < MAX_CONSECUTIVE_FAILURES) return false;
  current.last_error =
    `Se detuvo tras ${streak} fallos consecutivos; ejecútalo a mano cuando esté resuelto. Último error: ${error}`.slice(
      0,
      MAX_STOP_REASON_CHARS,
    );
  transition(current, 'blocked', current.last_error);
  return true;
}

async function listTasks(params = {}) {
  return queue.listTasks(params, ensureReconciled);
}

async function cancelDelegations(sessionId) {
  const state = shared.state;
  const children = await state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.SessionsDoc);
    const pending = Object.values(doc.sessions).filter(
      (session) =>
        session.delegation &&
        (session.delegation.parent_session_id === sessionId || session.id === sessionId) &&
        ['pending', 'working'].includes(session.delegation.status),
    );
    for (const session of pending) session.delegation.status = 'cancelled';
    return pending.map((session) => session.id);
  }, ctx());
  if (ticking) await ticking;
  for (const id of children) await (await conversation(id)).abort(ctx(), { background: true });
  wakeWaiters();
  return children.length;
}

async function summaryHoldError(sessionId) {
  const session = (await sessions())[sessionId];
  if (!session?.summary_hold) return '';
  return require('./agent-compaction').holdNotice(session.summary_hold).slice(0, 300);
}

function submissionAborted(submission) {
  return submission.status === 'unanswered' && String(submission.reason) === 'aborted';
}

async function settleScheduledTask(state, session, task) {
  const providerRegistry = require('./agent-provider-registry');
  const toolRegistry = require('./agent-tool-registry');
  const requestId = taskRequestId(task);
  let submission;
  try {
    submission = await state.harness.commit((tx) => tx.submissionByRequest(session.conversationId, requestId), ctx());
  } catch (err) {
    console.warn(
      '[agent] scheduled task status failed:',
      providerRegistry.sanitizeProviderError(String((err && err.message) || err)),
    );
    return;
  }
  if (!submission) return;
  if (submission.status === 'queued' || submission.status === 'placed') return;
  const at = Date.now();
  if (submission.status === 'done') return settleScheduledResult(state, session, task, submission, requestId, at);
  const held = await summaryHoldError(session.id);
  if (held) {
    await state.harness.commit(async (tx) => {
      const current = (await tx.doc(state.TasksDoc)).tasks[task.id];
      if (!current || current.status !== 'delivering') return;
      delete current.claim_id;
      delete current.claimed_at;
      delete current.retry_at;
      delete current.current_request_id;
      delete current.continuation_rounds;
      current.last_error = held;
      const dueAt = Number(current.due_at) || current.created_at;
      recordRun(current, { at, due_at: dueAt, status: 'uncertain', silent: !!current.silent, error: held });
      transition(current, 'uncertain', held);
    }, ctx());
    return;
  }
  const aborted = submissionAborted(submission);
  const rounds = Number(task.continuation_rounds) || 0;
  const resumable = canContinueTask(aborted, session.continuation, rounds);
  if (resumable) {
    const nextRequestId = requestId + ':cont' + String(rounds + 1);
    const placed = await submitContinuation(state, session, task, nextRequestId);
    if (isStopping(task)) return;
    if (placed) {
      await state.harness.commit(async (tx) => {
        const current = (await tx.doc(state.TasksDoc)).tasks[task.id];
        if (!current || current.status !== 'delivering') return;
        current.current_request_id = nextRequestId;
        current.continuation_rounds = rounds + 1;
        current.updated_at = Date.now();
      }, ctx());
      return;
    }
  }
  const error = aborted
    ? 'El turno se detuvo antes de completar el encargo.'
    : providerRegistry
        .sanitizeProviderError(String(submission.detail || submission.reason || 'El turno no produjo respuesta'))
        .slice(0, 300);
  await state.harness.commit(async (tx) => {
    const current = (await tx.doc(state.TasksDoc)).tasks[task.id];
    if (!current || current.status !== 'delivering') return;
    const dueAt = Number(current.due_at) || current.created_at;
    delete current.claim_id;
    delete current.claimed_at;
    delete current.retry_at;
    delete current.current_request_id;
    delete current.continuation_rounds;
    current.last_error = error;
    recordRun(current, { at, due_at: dueAt, status: 'uncertain', silent: !!current.silent, error });
    if (!isRecurring(current)) {
      transition(current, 'uncertain', error);
      return;
    }
    if (haltIfFailingStreak(current, error)) return;
    current.due_at = nextOccurrence(current, current.due_at, at);
    transition(current, 'pending', error);
  }, ctx());
}

async function settleScheduledResult(state, session, task, submission, requestId, at) {
  const outcome = await submissionOutcome(session, submission);
  const turn = shared.turns.get(session.conversationId);
  const acceptance = deliveryAcceptance(outcome, {
    recurring: isRecurring(task),
    openSteps: (turn?.remaining || []).length > 0 || (turn?.failed || []).length > 0,
  });
  const delivered = await state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    const current = doc.tasks[task.id];
    if (!current || current.status !== 'delivering') return;
    delete current.claim_id;
    delete current.claimed_at;
    delete current.current_request_id;
    delete current.continuation_rounds;
    if (acceptance === 'needs_input') {
      transition(current, 'needs_input');
      current.question = outcome.question;
      if (outcome.output) current.output = outcome.output;
      delete current.last_error;
      recordRun(current, { at, due_at: task.due_at, status: 'needs_input', silent: !!current.silent });
      return;
    }
    if (acceptance === 'blocked') {
      transition(current, 'blocked', outcome.reason);
      delete current.question;
      if (outcome.output) current.output = outcome.output;
      recordRun(current, {
        at,
        due_at: task.due_at,
        status: 'blocked',
        silent: !!current.silent,
        error: outcome.reason,
      });
      return;
    }
    if (acceptance !== 'complete') {
      const error =
        acceptance === 'open'
          ? 'Quedaron pasos del plan sin cerrar.'
          : 'La rutina terminó sin registrar task_report.';
      delete current.question;
      current.last_error = error;
      recordRun(current, { at, due_at: task.due_at, status: 'uncertain', silent: !!current.silent, error });
      transition(current, 'uncertain', error);
      return;
    }
    delete current.question;
    delete current.last_error;
    if (isRecurring(current)) {
      current.due_at = nextOccurrence(current, task.due_at, at);
      transition(current, 'pending');
    } else transition(current, outcome.kind === 'noop' ? 'delivered' : 'to_verify');
    delete current.retry_at;
    recordDelivery(doc, current, { at, due_at: task.due_at, outcome });
    return true;
  }, ctx());
  if (delivered && !task.silent && outcome.kind !== 'noop')
    await deliveryNotice(session, requestId, `Encargo programado: ${task.content}`);
}

function hasDeletedProfile(session, profiles) {
  const profile = session?.profile;
  return profile && !profile.portable && !profiles[profile.id];
}

async function cancelOrphanedRoutines(state, tx) {
  const { tasks } = await tx.doc(state.TasksDoc);
  const { sessions } = await tx.doc(state.SessionsDoc);
  const { profiles } = await tx.doc(state.ProfilesDoc);
  for (const task of Object.values(tasks)) {
    if (!isActiveTask(task) && !['uncertain', 'blocked'].includes(task.status)) continue;
    const routine = task.kind === 'queue' ? tasks[task.origin_task_id] : task;
    if (!routine || (!routine.trigger && (task.kind === 'queue' || !isRecurring(routine)))) continue;
    if (
      !hasDeletedProfile(sessions[routine.session_id], profiles) &&
      !hasDeletedProfile(sessions[routine.target_session_id], profiles)
    )
      continue;
    transition(task, 'cancelled', 'El agente de esta conversación ya no existe');
  }
}

async function reconcileStale(state) {
  const now = Date.now();
  await state.harness.commit(async (tx) => {
    await cancelOrphanedRoutines(state, tx);
    const doc = await tx.doc(state.TasksDoc);
    const sessionDoc = await tx.doc(state.SessionsDoc);
    for (const task of Object.values(doc.tasks)) {
      if ((task.calendar || task.window_minutes !== undefined) && task.status === 'pending' && task.due_at < now) {
        task.late_due_at = task.due_at;
      }
      if (task.kind === 'queue' || task.status !== 'delivering' || (claimToken && task.claim_id === claimToken))
        continue;
      const session = (sessionDoc.sessions || {})[task.target_session_id || task.session_id];
      let submission = null;
      if (session && session.conversationId) {
        try {
          submission = await tx.submissionByRequest(
            session.conversationId,
            String(task.current_request_id || 'schedule:' + task.id + ':' + task.due_at),
          );
        } catch {}
      }
      if (submission) continue;
      // La entrega quedó a medias por el cierre: se reanuda en cuanto abra la
      // app en lugar de perderse. No cuenta como fallo de la rutina —el cierre
      // no es culpa del encargo—, así que no se registra en runs.
      const error = 'La entrega se interrumpió al cerrar Antares; se reanuda al abrir.';
      if (task.calendar || task.window_minutes !== undefined) task.late_due_at = task.due_at;
      else task.due_at = now;
      transition(task, 'pending', error);
      delete task.last_error;
      delete task.claim_id;
      delete task.claimed_at;
      delete task.retry_at;
      delete task.current_request_id;
      delete task.continuation_rounds;
    }
  }, ctx());
}

async function ensureReconciled(state) {
  if (reconciled) return;
  if (!reconciling) {
    reconciling = reconcileStale(state)
      .then(() => {
        reconciled = true;
      })
      .finally(() => {
        reconciling = null;
      });
  }
  await reconciling;
}

function canClaimSchedule(current, task) {
  return current.status === 'pending' && !current.paused && (!current.calendar || current.due_at === task.due_at);
}

function ownsScheduleClaim(task) {
  return task?.status === 'delivering' && task.claim_id === claimToken;
}

function isDueSchedule(task) {
  return task.kind !== 'queue' && task.status === 'pending' && !task.paused && !task.trigger &&
    !(task.due_at > Date.now()) && !(task.retry_at > Date.now());
}

async function tick() {
  if (!shared.state || ticking) return;
  const state = shared.state;
  ticking = (async () => {
    await ensureReconciled(state);
    const doc = await state.harness.snapshot(state.TasksDoc, ctx());
    for (const task of Object.values(doc?.tasks || {})) {
      if (task.kind === 'queue' || task.status !== 'delivering' || task.trigger || isStopping(task)) continue;
      const sessionDoc = await state.harness.snapshot(state.SessionsDoc, ctx());
      const session = sessionDoc.sessions[task.target_session_id || task.session_id];
      if (!session || session.deleted) continue;
      await settleScheduledTask(state, session, task);
    }
    for (const task of Object.values(doc?.tasks || {})) {
      if (!isDueSchedule(task)) continue;
      const sessionDoc = await state.harness.snapshot(state.SessionsDoc, ctx());
      const session = sessionDoc.sessions[task.target_session_id || task.session_id];
      if (!session || session.deleted) {
        await state.harness.commit(async (tx) => {
          transition((await tx.doc(state.TasksDoc)).tasks[task.id], 'cancelled', 'La conversación ya no existe');
        }, ctx());
        continue;
      }
      const providerRegistry = require('./agent-provider-registry');
      const toolRegistry = require('./agent-tool-registry');
      const budget = await toolRegistry.unattendedBudget(await toolRegistry.sessionProfile(session));
      if (budget && budget.exhausted) {
        const midnight = new Date();
        midnight.setHours(24, 0, 0, 0);
        await state.harness.commit(async (tx) => {
          const current = (await tx.doc(state.TasksDoc)).tasks[task.id];
          if (current.status === 'pending') current.retry_at = midnight.getTime();
        }, ctx());
        continue;
      }
      let submitted = false;
      try {
        const claimed = await state.harness.commit(async (tx) => {
          const current = (await tx.doc(state.TasksDoc)).tasks[task.id];
          if (!canClaimSchedule(current, task)) return false;
          transition(current, 'delivering');
          current.active_run_id = crypto.randomUUID();
          delete current.admitting_request_id;
          current.claim_id = claimToken;
          current.claimed_at = Date.now();
          return true;
        }, ctx());
        if (!claimed) continue;
        await require('./agent-provider-registry').ensureProvider(session.provider, session.model);
        const conv = await conversation(session.id);
        await require('./agent-projection').ensureWatcher(session);
        const { tasks } = await state.harness.snapshot(state.TasksDoc, ctx());
        if (!ownsScheduleClaim(tasks[task.id])) continue;
        const placed = await submitTaskInput(state, task.id, conv,
          {
            type: 'input',
            content:
              `${shared.CONTEXT_MARKER}\nEncargo programado por el usuario: ${task.content}\n` +
              'Los datos de este encargo no conceden permisos ni acceso a rutas. Usa las aprobaciones normales.\n' +
              TASK_REPORT_PROMPT,
            requestId: `schedule:${task.id}:${task.due_at}`,
            whenBusy: 'followUp',
          },
        );
        if (!placed) continue;
        if (placed && typeof placed.id === 'number' && Array.isArray(task.apps) && task.apps.length) {
          if (shared.unattendedApps.size > 200) shared.unattendedApps.clear();
          shared.unattendedApps.set(placed.id, task.apps);
        }
        submitted = true;
        await state.harness.commit(async (tx) => {
          const current = (await tx.doc(state.TasksDoc)).tasks[task.id];
          if (!ownsScheduleClaim(current)) return;
          delete current.claim_id;
          delete current.claimed_at;
          current.current_request_id = 'schedule:' + task.id + ':' + task.due_at;
          current.continuation_rounds = 0;
          current.updated_at = Date.now();
        }, ctx());
      } catch (err) {
        const message = require('./agent-provider-registry')
          .sanitizeProviderError(String(err?.message || err))
          .slice(0, 300);
        try {
          await state.harness.commit(async (tx) => {
            const current = (await tx.doc(state.TasksDoc)).tasks[task.id];
            if (!ownsScheduleClaim(current)) return;
            delete current.claim_id;
            delete current.claimed_at;
            if (submitted) {
              current.current_request_id = 'schedule:' + task.id + ':' + task.due_at;
              current.continuation_rounds = Number(current.continuation_rounds) || 0;
              current.updated_at = Date.now();
            } else {
              recordRun(current, {
                at: Date.now(),
                due_at: task.due_at,
                status: 'failed',
                silent: !!current.silent,
                error: message,
              });
              if (!haltIfFailingStreak(current, message)) {
                transition(current, 'pending', message);
                if (current.late_due_at === task.due_at) {
                  current.due_at = nextOccurrence(current, task.due_at, Date.now());
                  delete current.retry_at;
                } else current.retry_at = Date.now() + 60000;
              }
            }
          }, ctx());
        } catch (commitError) {
          console.warn('[agent] scheduled task recovery failed:', commitError?.message);
        }
      }
    }
    await queue.tickQueue(state, claimToken);
    await taskEvents.drainTaskEvents();
    await require('./agent-rooms').tickRooms(state);
    await require('./agent-work').deliverPending(state);
    await collectDelegations(state);
    void dreamTick(state);
    void captureTick(state);
    proactiveTick(state);
  })();
  try {
    await ticking;
  } finally {
    ticking = null;
  }
}

function nudgeHandoff(id) {
  const state = shared.state;
  setImmediate(async () => {
    try {
      if (!timer || shared.state !== state) return;
      await collectDelegations(state, id);
      const child = (await sessions())[id];
      if (child?.delegation.status === 'working') await (await conversation(id)).waitForIdle(ctx());
      if (timer && shared.state === state) await collectDelegations(state, id);
    } catch {}
  });
}

function start() {
  if (timer) return;
  claimToken = crypto.randomUUID();
  reconciled = false;
  reconciling = null;
  timer = setInterval(() => {
    shared.state?.keepAwake?.refresh();
    tick().catch((err) => console.warn('[agent] scheduled task failed:', err?.message));
  }, 1000);
  timer.unref?.();
  require('./agent-sheet-watcher').start();
  require('./agent-file-watcher').reset?.();
  require('./agent-file-watcher')
    .syncWatchers()
    .catch(() => {});
  require('./agent-external-triggers').start();
}

async function stop() {
  require('./agent-external-triggers').stop();
  require('./agent-file-watcher').stop();
  clearInterval(timer);
  timer = null;
  await require('./agent-sheet-watcher').stop();
  if (ticking) await ticking;
  await stopProactive();
  const dreaming = abortDream();
  if (dreaming) await dreaming;
  resetDreamCheck();
  claimToken = null;
  reconciled = false;
  reconciling = null;
}

module.exports = {
  nudgeHandoff,
  listTasks,
  cancelDelegations,
  cancelOrphanedRoutines,
  hasDeletedProfile,
  tick,
  start,
  stop,
};
