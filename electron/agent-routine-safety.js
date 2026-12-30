'use strict';

const { recordRun, transition, consecutiveFailures, MAX_STOP_REASON_CHARS } = require('./agent-task-utils');
const { isRecurring } = require('./agent-schedule');

function unavailable(error) {
  return /tope de gasto|insufficient_quota|credit balance|insufficient (credits|funds)|out of credits|sin (saldo|cr[eé]ditos)|cr[eé]ditos (insuficientes|agotados)|cuota agotada|ENOENT|EACCES|(?:file|resource) not found|(?:archivo|carpeta|recurso|conexi[oó]n|cuenta).{0,60}(?:no existe|no se encontr[oó]|no disponible|desconectad)|falta (?:el |la )?(?:archivo|carpeta|recurso|conexi[oó]n)/i.test(
    error,
  );
}

function pauseReason(streak, error) {
  if (streak >= 3)
    return (
      'Se detuvo tras ' +
      streak +
      ' fallos consecutivos. Vuelve a habilitarlo o ejecútalo a mano cuando esté resuelto. Último error: ' +
      error
    ).slice(0, MAX_STOP_REASON_CHARS);
  return unavailable(error) ? error : '';
}

function recordFailureAndCheckHalt(current, entry) {
  const { status, error } = recordRun(current, entry);
  const resumed = current.events?.findLast((event) => event.from === 'blocked' && event.to === 'pending');
  const runs = resumed ? current.runs.filter((run) => run.at >= resumed.at) : current.runs;
  const reason = pauseReason(consecutiveFailures(runs), error);
  if (reason) {
    current.paused = true;
    current.last_error = reason;
    transition(current, 'blocked', reason);
    return true;
  }
  if (status !== 'uncertain' || isRecurring(current)) return false;
  transition(current, 'uncertain', error);
  return true;
}

function trackEventResult(doc, task) {
  const parent = doc.tasks[task.origin_task_id];
  if (!parent?.trigger || parent.status !== 'pending') return;
  const run = task.runs.at(-1);
  if (run.status === 'delivered') {
    delete parent.event_failures;
    return;
  }
  if (!['uncertain', 'failed', 'blocked'].includes(run.status)) return;
  parent.event_failures = (parent.event_failures || 0) + 1;
  const reason = pauseReason(parent.event_failures, run.error || 'Error de ejecución');
  if (reason) pauseTrigger(parent, reason);
}

function deferBudget(current, midnight) {
  if (current?.status !== 'pending' || current.paused) return;
  if (isRecurring(current) || current.trigger)
    pauseTrigger(current, 'Sin presupuesto. Revisa el límite antes de reanudar.');
  else current.retry_at = midnight;
}

function pauseTrigger(task, reason) {
  task.paused = true;
  task.last_error = reason;
  task.updated_at = Date.now();
}

function requiresReview(args) {
  return args?.action === 'create' && (args.trigger?.type === 'webhook' || args.every_minutes < 30 || !!args.cron);
}

async function routinePermission(permission, spec, args, sessionId, context) {
  if (permission.level === 'blocked' || permission.manual) return permission;
  const review = spec.name === 'task_schedule' && requiresReview(args);
  if (spec.name === 'task_schedule' && ['list', 'pause', 'resume'].includes(args?.action)) return permission;
  if (!review) {
    if (!spec.gated || ['task_report', 'task_plan', 'task_reflect', 'status_set'].includes(spec.name))
      return permission;
    const { harness, TasksDoc } = require('./agent-shared').shared.state;
    const doc = await harness.snapshot(TasksDoc, context);
    if (
      !Object.values(doc?.tasks || {}).some(
        (task) => task.status === 'delivering' && (task.target_session_id || task.session_id) === sessionId,
      )
    )
      return permission;
  }
  return { ...permission, manual: true, direct: false, level: 'needs_approval' };
}

module.exports = {
  deferBudget,
  requiresReview,
  routinePermission,
  recordFailureAndCheckHalt,
  trackEventResult,
  pauseTrigger,
  unavailable,
};
