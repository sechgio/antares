'use strict';

const { shared } = require('./agent-shared');
const { hasTools } = require('./agent-turn-outcome');

async function prepareSteps(api, context, profile, turn) {
  turn.closeStep = profile?.close_step;
  delete turn.startStep;
  if (!profile?.start_step || turn.segments || shared.rounds.get(api.conversationId)) return;
  const first = await shared.state.harness.commit(async (tx) => {
    const budget = await tx.doc(shared.state.BudgetDoc, api.conversationId);
    budget.startTask ??= api.taskId;
    return budget.startTask === api.taskId;
  }, context);
  if (first)
    turn.startStep =
      'Al iniciar esta sesión, antes del encargo y con los permisos vigentes, ejecuta una vez este paso.\n' +
      profile.start_step;
}

async function closingStep(answer, turn, api, context) {
  if (!turn.closeStep || !hasTools(turn) || answer.stopReason !== 'stop' || answer.errorMessage) return;
  const run = await shared.state.harness.commit(async (tx) => {
    const budget = await tx.doc(shared.state.BudgetDoc, api.conversationId);
    if (budget.closeRun === budget.run && budget.closeTask !== api.taskId) return false;
    budget.closeRun = budget.run;
    budget.closeTask = api.taskId;
    return true;
  }, context);
  if (!run) return;
  answer.content = [];
  return {
    continue:
      shared.CHECK_MARKER +
      ' Antes de responder ejecuta el cierre del agente con los permisos vigentes. ' +
      'Usa lo ya realizado sin repetir escrituras. Si falta una comprobación, indícala.\n' +
      turn.closeStep,
  };
}

module.exports = { prepareSteps, closingStep };
