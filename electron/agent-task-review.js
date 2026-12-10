'use strict';

const crypto = require('node:crypto');
const { bridge, shared, ctx, validation } = require('./agent-shared');
const { quoted, transition } = require('./agent-task-utils');
const { pendTaskEvent } = require('./agent-events-fire');
const { WORKFLOW_PREFIX, workflowProcedure } = require('./agent-workflow-template');

async function procedureFor(session, id, version) {
  const profile = await require('./agent-tool-registry').sessionProfile(session);
  if (typeof id === 'string' && id.startsWith(WORKFLOW_PREFIX)) {
    const workflow = !session.incognito && !session.delegation && workflowProcedure(profile, id, version);
    if (!workflow) throw validation('El flujo cambió o no está disponible para este agente');
    return workflow;
  }
  if (session.incognito || profile?.memory_scope === 'none') throw validation('Esta conversación no usa memoria');
  const { item } = await bridge('agent_memory_explain', { id });
  if (
    item.kind !== 'procedure' ||
    item.status !== 'active' ||
    item.version !== version ||
    (item.profile_id ? item.profile_id !== session.profile?.id : profile?.memory_scope === 'own')
  ) {
    throw validation('El procedimiento cambió o no está disponible para este agente');
  }
  const steps = item.steps.map(
    (step, index) => `${index + 1}. ${quoted(step.tool, 120)}: ${quoted(step.purpose, 500)}`,
  );
  return {
    receipt: { id: item.id, version: item.version, title: item.title },
    text: [
      `Procedimiento «${quoted(item.title, 120)}» (v${item.version}).`,
      `Cuándo: ${quoted(item.when, 500)}`,
      ...steps,
    ].join('\n'),
  };
}

function verifiedTrial(trial) {
  const run = trial?.runs?.at(-1);
  if (trial?.status !== 'delivered' || !trial.procedure_trial) return false;
  if (run?.verified_at) return true;
  return !run?.id && !run?.noop && trial.events?.some(({ from, to }) => from === 'to_verify' && to === 'delivered');
}

async function verifyTask(params = {}) {
  const state = shared.state;
  const id = String(params.id || '');
  if (!id) throw validation('Indica el encargo que quieres verificar');
  return state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    const task = doc.tasks[id];
    if (!task) throw validation('El encargo programado no existe');
    const latest = task.runs?.at(-1);
    if (!params.run_id && task.status === 'delivered') return { verified: true, id };
    const run = params.run_id ? task.runs?.find((entry) => entry.id === params.run_id) : latest;
    const confirmingNoopTrial =
      run?.noop && task.procedure_trial && params.run_id === latest?.id && task.status === 'delivered';
    if (
      (!params.run_id && task.status !== 'to_verify') ||
      (params.run_id && !run) ||
      (run && (run.status !== 'delivered' || (run.noop && !confirmingNoopTrial)))
    )
      throw validation('La corrida no está pendiente de verificación');
    if (run && !run.verified_at) {
      run.id ||= crypto.randomUUID();
      run.verified_at = Date.now();
      if (!run.noop && !task.procedure_trial) pendTaskEvent(doc, task, run, 'task_result_verified');
    }
    if (task.status === 'to_verify' && (!params.run_id || params.run_id === latest?.id))
      transition(task, 'delivered', 'Verificado por el usuario');
    return { verified: true, id };
  }, ctx());
}

module.exports = { procedureFor, verifiedTrial, verifyTask };
