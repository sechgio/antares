'use strict';

const { credential, local } = require('../shared/agent-portable-text.json');

const FORMAT = 'antares-agent-template/v3';
const WORKFLOW_PREFIX = 'portable-workflow:';
const KINDS = new Set(['file', 'connector', 'input']);
// Unlike a normal profile export, v3 carries only deliberately authored portable
// text. Resolved dependencies, secrets, grants and proof from the source do not travel.
const LOCAL_VALUE = new RegExp([credential, local].join('|'), 'i');

function exact(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} debe ser un objeto`);
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw new Error(`${label} tiene campos no reconocidos`);
}

function portable(value, label, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max || LOCAL_VALUE.test(text))
    throw new Error(`${label} debe ser texto portable, sin enlaces, rutas, ni credenciales`);
  return text;
}

function dependency(value) {
  exact(value, ['key', 'kind', 'label'], 'La dependencia');
  const { key, kind } = value;
  if (typeof key !== 'string' || !/^[a-z][a-z0-9_]{0,31}$/.test(key) || !KINDS.has(kind))
    throw new Error('La dependencia necesita un identificador y tipo válidos');
  return { key, kind, label: portable(value.label, 'La descripción de la dependencia', 120) };
}

function validateWorkflowBundle(raw) {
  exact(raw, ['format', 'name', 'description', 'workflow'], 'La plantilla');
  const { workflow } = raw;
  exact(workflow, ['version', 'title', 'dependencies', 'steps', 'sample', 'criterion'], 'El flujo');
  if (!Number.isInteger(workflow.version) || workflow.version < 1 || workflow.version > 1000000)
    throw new Error('La versión del flujo debe ser un entero positivo');
  if (!Array.isArray(workflow.steps) || !workflow.steps.length || workflow.steps.length > 8)
    throw new Error('El flujo debe tener de uno a ocho pasos');
  if (!Array.isArray(workflow.dependencies) || workflow.dependencies.length > 8)
    throw new Error('El flujo admite hasta ocho dependencias');
  const dependencies = workflow.dependencies.map(dependency);
  if (new Set(dependencies.map(({ key }) => key)).size !== dependencies.length)
    throw new Error('Los identificadores de dependencia no se pueden repetir');
  return {
    name: portable(raw.name, 'El nombre', 60),
    description: raw.description === undefined ? '' : portable(raw.description, 'La descripción', 200),
    workflow_template: {
      version: workflow.version,
      title: portable(workflow.title, 'El título', 120),
      dependencies,
      steps: workflow.steps.map((step) => portable(step, 'El paso', 500)),
      sample: portable(workflow.sample, 'La muestra', 1000),
      criterion: portable(workflow.criterion, 'El criterio de salida', 500),
    },
  };
}

function exportWorkflow(profile) {
  const raw = {
    format: FORMAT,
    name: profile.name,
    ...(profile.description?.trim() ? { description: profile.description } : {}),
    workflow: profile.workflow_template,
  };
  // Return a detached, validated bundle; no copies of profile tools or chat state.
  const { name, description, workflow_template } = validateWorkflowBundle(raw);
  return { format: FORMAT, name, ...(description ? { description } : {}), workflow: workflow_template };
}

function workflowProcedure(profile, id, version) {
  const workflow = profile?.workflow_template;
  if (!workflow || id !== WORKFLOW_PREFIX + profile.id || version !== workflow.version) return null;
  const dependencies = workflow.dependencies.map(({ key, label }) => `- {{${key}}}: ${label}`);
  return {
    receipt: { id, version, title: workflow.title },
    text: [
      `Flujo portable ${JSON.stringify(workflow.title)} (v${version}).`,
      ...(dependencies.length ? ['Entradas por resolver con los permisos actuales:', ...dependencies] : []),
      ...workflow.steps.map((step, index) => `${index + 1}. ${step}`),
      `Terminado cuando: ${workflow.criterion}`,
      'Si falta una entrada, pide que la indiquen. No sustituyas la fuente por otra ni amplíes permisos.',
    ].join('\n'),
  };
}

async function ensureProvenWorkflow(profile) {
  if (!profile.workflow_template) return;
  const { shared, ctx, sessions, validation } = require('./agent-shared');
  const { harness, TasksDoc } = shared.state;
  const [taskDoc, chats] = await Promise.all([harness.snapshot(TasksDoc, ctx()), sessions()]);
  const verified = Object.values(taskDoc?.tasks || {}).some((task) => {
    const current = chats[task.session_id];
    return (
      current?.profile?.id === profile.id && !current.incognito && !current.deleted && isWorkflowTrial(profile, task)
    );
  });
  if (!verified) throw validation('Verifica una prueba de esta versión antes de exportar el flujo.');
}

function isWorkflowTrial(profile, task) {
  return (
    task.procedure_trial?.id === WORKFLOW_PREFIX + profile.id &&
    task.procedure_trial.version === profile.workflow_template.version &&
    require('./agent-task-review').verifiedTrial(task)
  );
}

async function assertWorkflowTrial(tx, doc, executor, { agent, every_minutes }, task) {
  if (task && agent === undefined && !(every_minutes > 0)) return;
  const existingTarget = agent === undefined ? task?.target_session_id : undefined;
  if (!existingTarget && (!executor.profile || executor.profile.portable)) return;
  const { shared, validation } = require('./agent-shared');
  const { sessions } = await tx.doc(shared.state.SessionsDoc);
  const session = sessions[existingTarget || executor.id];
  if (!session?.profile || session.profile.portable) return;
  const { profiles } = await tx.doc(shared.state.ProfilesDoc);
  const profile = profiles[session.profile.id];
  if (!profile?.workflow_template) return;
  if (
    session.incognito ||
    session.delegation ||
    !Object.values(doc.tasks).some((task) => task.session_id === session.id && isWorkflowTrial(profile, task))
  )
    throw validation('Verifica una prueba de esta versión en esta conversación antes de programar el flujo.');
}

module.exports = {
  FORMAT,
  WORKFLOW_PREFIX,
  validateWorkflowBundle,
  exportWorkflow,
  workflowProcedure,
  assertWorkflowTrial,
  ensureProvenWorkflow,
};
