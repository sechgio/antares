'use strict';

const { validation } = require('./agent-shared');
const { DEFAULT_ROUTINE_MIN_MINUTES } = require('./agent-profiles');

function normalizeRoutine(args) {
  if (args.action !== 'create' && args.action !== 'update') return args;
  const input = { ...args };
  if (args.action === 'create') input.timezone ??= 'America/Lima';
  if (input.condition !== undefined) {
    if (typeof input.condition !== 'string' || !input.condition.trim() || input.condition.length > 2000)
      throw validation('Describe la condición en un máximo de 2000 caracteres.');
    if (!input.content?.trim()) throw validation('Indica el encargo que quieres ejecutar.');
    input.condition = input.condition.trim();
    if (args.action === 'update') return input;
    if (!input.trigger && !input.cron && !input.at_local_time && !input.due_at && !input.spreadsheet_id)
      input.every_minutes ??= DEFAULT_ROUTINE_MIN_MINUTES;
  }
  if (
    input.action === 'create' &&
    input.due_at === undefined &&
    Number.isInteger(input.every_minutes) &&
    input.every_minutes > 0 &&
    input.every_minutes <= 525600
  )
    input.due_at = new Date(Date.now() + input.every_minutes * 60000).toISOString();
  return input;
}

function minimumMinutes(profile, api) {
  return profile?.routine_min_minutes ?? (api?.reviewed ? 1 : DEFAULT_ROUTINE_MIN_MINUTES);
}

function userWebhook(trigger, api) {
  return api?.byUser || (api?.reviewed && trigger?.type === 'webhook');
}

function conditionPrefix(condition) {
  return (
    'Comprueba primero con lecturas si se cumple esta condición: ' +
    condition +
    '\nSi es falsa, registra task_report con status noop sin hacer cambios. Si no puedes comprobarla, solicita ayuda. ' +
    'Solo si se cumple, realiza el encargo: '
  );
}

function setCondition(task, args, content) {
  const condition = args.condition ?? task.condition;
  if (!condition) {
    task.content = content;
    return;
  }
  const previous = task.condition && conditionPrefix(task.condition);
  const instruction = previous && content.startsWith(previous) ? content.slice(previous.length) : content;
  task.condition = condition;
  task.content = conditionPrefix(condition) + instruction;
  if (task.content.length > 12000) throw validation('Acorta el encargo o su condición.');
}

function prepareManualRun(task) {
  if (task.status === 'blocked') delete task.paused;
  if (task.paused) throw validation('Reanuda el encargo antes de ejecutarlo');
}

module.exports = { normalizeRoutine, minimumMinutes, userWebhook, setCondition, prepareManualRun };
