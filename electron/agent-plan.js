'use strict';

const { shared } = require('./agent-shared');
const { quoted, unmarked } = require('./agent-task-utils');

const MAX_PLAN_STEPS = 8;
const MAX_PLAN_STEP_CHARS = 120;
const PLAN_STATUS = { pending: 'pendiente', in_progress: 'en curso', done: 'hecho', failed: 'fallado' };

async function parentPlanText(parentId) {
  try {
    return planBrief(await require('./agent-runtime').latestPlan(parentId));
  } catch (err) {
    console.warn(
      '[agent] shared plan unavailable:',
      require('./agent-provider-registry').sanitizeProviderError(String(err?.message || err)),
    );
    return '';
  }
}

function planBrief(plan) {
  if (!plan || !Array.isArray(plan.steps) || !plan.steps.length) return '';
  const steps = plan.steps
    .slice(0, MAX_PLAN_STEPS)
    .map(
      (step, index) =>
        `${index + 1}. [${PLAN_STATUS[step.status] || PLAN_STATUS.pending}] ${quoted(unmarked(step.title), MAX_PLAN_STEP_CHARS)}` +
        (step.id ? ` (id: ${quoted(step.id, 64)})` : ''),
    );
  const rest =
    plan.steps.length > MAX_PLAN_STEPS ? `\n(+${plan.steps.length - MAX_PLAN_STEPS} pasos más en el plan)` : '';
  return (
    `Plan compartido de la conversación principal${plan.goal ? ` («${quoted(unmarked(plan.goal), 200)}»)` : ''}:\n` +
    `${steps.join('\n')}${rest}\n` +
    'Sitúa tu encargo dentro de ese plan y devuelve evidencia del paso que te toca; no lo des por hecho. ' +
    `${shared.PLAN_TITLE_TRUST}`
  );
}

module.exports = {
  parentPlanText,
  planBrief,
  PLAN_STATUS,
};
