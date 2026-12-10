'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { exportTemplate, validateTemplate, TEMPLATE_FORMAT } = require('../electron/agent-profile-templates');

const profile = {
  id: 'abc123',
  name: 'Revisor fiscal',
  color: '#FFAA00',
  description: 'Revisa facturas',
  role: 'reviewer',
  instructions: 'Sé riguroso',
  starter: 'Hola',
  tools: ['fs_read', 'fs_write'],
  tools_deny: ['shell_run'],
  memory_scope: 'own',
  daily_tokens: 50000,
  max_routines: 5,
  routine_min_minutes: 15,
  model: { provider: 'openai', model: 'gpt-4' },
  created_at: 1,
  updated_at: 2,
};

test('export omite identidad local y estado, conserva configuración', () => {
  const bundle = exportTemplate(profile);
  assert.equal(bundle.format, TEMPLATE_FORMAT);
  assert.equal(bundle.name, 'Revisor fiscal');
  assert.deepEqual(bundle.tools, ['fs_read', 'fs_write']);
  assert.deepEqual(bundle.tools_deny, ['shell_run']);
  assert.equal(bundle.memory_scope, 'own');
  assert.deepEqual(bundle.model, { provider: 'openai', model: 'gpt-4' });
  assert.ok(
    !('id' in bundle) && !('created_at' in bundle) && !('updated_at' in bundle),
    'sin identidad ni timestamps locales',
  );
});

test('export de perfil mínimo no inventa campos', () => {
  const bundle = exportTemplate({ id: 'x', name: 'n', role: 'explorer', instructions: 'i', tools: null });
  assert.deepEqual(
    Object.keys(bundle)
      .filter((k) => k !== 'format')
      .sort(),
    ['instructions', 'name', 'role'],
  );
  assert.ok(!('tools' in bundle), 'tools null significa todas: no se exporta');
});

test('validate acepta exportación roundtrip y produce params de creación', () => {
  const params = validateTemplate(exportTemplate(profile));
  assert.equal(params.name, 'Revisor fiscal');
  assert.equal(params.role, 'reviewer');
  assert.deepEqual(params.tools, ['fs_read', 'fs_write']);
  assert.equal(params.daily_tokens, 50000);
  assert.equal(params.max_routines, 5);
  assert.equal(params.routine_min_minutes, 15);
});

test('validate rechaza límites de rutinas fuera del rango o no enteros', () => {
  const minimal = { format: TEMPLATE_FORMAT, name: 'x' };
  for (const value of [0, 11, 1.5, '5']) {
    assert.throws(() => validateTemplate({ ...minimal, max_routines: value }), /máximo de rutinas/);
  }
  for (const value of [4, 1441, 5.5, '30']) {
    assert.throws(() => validateTemplate({ ...minimal, routine_min_minutes: value }), /intervalo mínimo/);
  }
});

test('validate rechaza formato desconocido, campos extra y tipos malos', () => {
  assert.throws(() => validateTemplate(null), /objeto JSON/);
  assert.throws(() => validateTemplate({ format: 'otro/v9', name: 'x' }), /Formato de plantilla no reconocido/);
  assert.throws(() => validateTemplate({ format: TEMPLATE_FORMAT }), /necesita un nombre/);
  assert.throws(
    () => validateTemplate({ format: TEMPLATE_FORMAT, name: 'x', api_key: 'secreto' }),
    /campos no reconocidos/,
  );
  assert.throws(() => validateTemplate({ format: TEMPLATE_FORMAT, name: 'x', tools: 'fs_read' }), /lista de texto/);
  assert.throws(() => validateTemplate({ format: TEMPLATE_FORMAT, name: 'x', tools: [1] }), /lista de texto/);
  assert.throws(
    () => validateTemplate({ format: TEMPLATE_FORMAT, name: 'x', model: { provider: 1 } }),
    /proveedor y modelo/,
  );
  assert.throws(() => validateTemplate({ format: TEMPLATE_FORMAT, name: 'x', daily_tokens: 'mil' }), /entero/);
});

test('validate rechaza plantillas gigantes', () => {
  const big = { format: TEMPLATE_FORMAT, name: 'x', instructions: 'y'.repeat(70 * 1024) };
  assert.throws(() => validateTemplate(big), /tamaño máximo/);
});

test('export incluye IDENTITY y excluye USER por defecto al compartir', () => {
  const identity = '# Identidad\n- Nombre: Antares';
  const withIdentity = { ...profile, soul: 'Tono cálido', identity, user: 'Firma como Ana' };
  assert.equal(exportTemplate(withIdentity).soul, 'Tono cálido');
  assert.equal(exportTemplate(withIdentity).identity, identity);
  assert.equal('user' in exportTemplate(withIdentity), false);
  const shared = exportTemplate(withIdentity);
  assert.equal(shared.soul, 'Tono cálido');
  assert.equal('user' in shared, false);
  assert.deepEqual(validateTemplate(shared).soul, 'Tono cálido');
  assert.equal(validateTemplate(exportTemplate(withIdentity, { includeUser: true })).user, 'Firma como Ana');
  assert.throws(() => validateTemplate({ format: TEMPLATE_FORMAT, name: 'x', user: 1 }), /user debe ser texto/);
});

test('la plantilla de informes viaja sin permisos, rutas, resultados ni credenciales', () => {
  const bundle = exportTemplate({
    ...profile, routine_template: 'field_report', workspace: 'C:/Informes', field_report: { binding: 'grant' },
    trial_id: 'private-trial', api_key: 'secret',
  });
  assert.equal(bundle.format, 'antares-agent-template/v2');
  assert.equal(validateTemplate(bundle).routine_template, 'field_report');
  for (const key of ['workspace', 'field_report', 'trial_id', 'api_key']) {
    assert.equal(key in bundle, false);
    assert.throws(() => validateTemplate({ ...bundle, [key]: 'local' }), /campos no reconocidos/);
  }
  assert.throws(() => validateTemplate({ ...bundle, format: TEMPLATE_FORMAT }), /campos no reconocidos/);
});

const recipe = {
  format: 'antares-agent-template/v3',
  name: 'Revisor portable',
  workflow: {
    title: 'Comprobar una entrega',
    version: 2,
    dependencies: [{ key: 'documento', kind: 'file', label: 'Documento aportado por el usuario' }],
    steps: ['Lee {{documento}} y enumera omisiones.'],
    sample: 'Documento inventado sin fecha.',
    criterion: 'El resultado identifica la fecha como pendiente.',
  },
};

test('un flujo portable no incluye perfil privado, prueba, credenciales ni accesos', () => {
  const { workflow_template } = validateTemplate(recipe);
  const exported = exportTemplate({
    ...profile, name: recipe.name, description: '', workflow_template, grants: ['private'],
    instructions: 'private', tools: ['fs_write'], user: 'private',
  });
  assert.deepEqual(exported, recipe);
  for (const field of ['grants', 'api_key', 'trial_id', 'tools', 'active']) {
    assert.throws(() => validateTemplate({ ...recipe, [field]: true }), /campos no reconocidos/);
  }
  assert.throws(() => validateTemplate({
    ...recipe, workflow: { ...recipe.workflow, sample: 'abre C:\\Users\\privado.txt' },
  }), /texto portable/);
  assert.throws(() => validateTemplate({
    ...recipe, workflow: { ...recipe.workflow, dependencies: [
      { key: 'file', kind: 'file', label: 'Archivo', path: '/private/sample.txt' },
    ] },
  }), /campos no reconocidos/);
});

test('el flujo rechaza campos de texto con formato de credencial', () => {
  const credential = ['Bearer', 'ejemplo'.repeat(4)].join(' ');
  assert.throws(() => validateTemplate({ ...recipe, workflow: { ...recipe.workflow, criterion: credential } }), /texto portable/);
});

test('importar un flujo inactivo exige ensayo confirmado de esa versión antes de exportar y programar', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { setTimeout: delay } = require('node:timers/promises');
  const runtime = require('../electron/agent-runtime');
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-workflow-template-'));
  const faux = fauxProvider();
  runtime._internal._providerOverrides.set('faux', faux.provider);
  const bridge = async (method) => {
    if (method === 'agent_internal_tools') return { tools: [] };
    if (method === 'agent_internal_provider') return { style: 'openai_chat', default_model: 'faux-1' };
    if (method === 'agent_internal_approvals_pending') return { approvals: [] };
    if (method === 'agent_internal_activity') return { attention: {} };
    if (method === 'agent_internal_memory_capture_input') return { skip: true };
    throw new Error(`Puente inesperado: ${method}`);
  };
  try {
    await runtime.open({ dir, storage: await openNodeSqliteStorage(path.join(dir, 'agent.sqlite')), bridge, skipImport: true });
    const { handlers } = runtime;
    const { profile: imported } = await handlers.agent_template_import({ template: recipe });
    const share = () => handlers.agent_template_export({ id: imported.id });
    assert.equal(imported.proactive.level, 'off');
    const { session } = await handlers.agent_session_create({ profile_id: imported.id, provider: 'faux', model: 'faux-1' });
    const tasks = async () => (await handlers.agent_tasks_list({ session_id: session.id })).tasks;
    assert.deepEqual(await tasks(), []);
    await assert.rejects(share(), /Verifica una prueba/);
    const schedule = (extra = {}) => handlers.agent_tasks_save({
      session_id: session.id, content: 'Revisar las entregas seleccionadas',
      due_at: new Date(Date.now() + 60000).toISOString(), every_minutes: 60, ...extra,
    });
    await assert.rejects(schedule(), /Verifica una prueba/);
    const { session: owner } = await handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    const { scheduled: previous } = await schedule({ session_id: owner.id, every_minutes: null });
    const { harness, TasksDoc, ctx } = runtime._internal.state();
    await harness.commit(async (tx) => {
      (await tx.doc(TasksDoc)).tasks[previous.id].target_session_id = session.id;
    }, ctx);
    await assert.rejects(schedule({ session_id: owner.id, id: previous.id }), /Verifica una prueba/);
    await handlers.agent_tasks_cancel({ id: previous.id });
    const draft = {
      session_id: session.id, kind: 'queue', procedure_id: `portable-workflow:${imported.id}`,
      procedure_version: recipe.workflow.version, content: 'Ejemplo local, no para exportar.',
    };
    await assert.rejects(handlers.agent_tasks_save({ ...draft, procedure_version: 1 }), /flujo cambió/);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('task_report', { status: 'done' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('La fecha está pendiente.'),
    ]);
    const { scheduled: trial } = await handlers.agent_tasks_save(draft);
    assert.match(trial.content, /Terminado cuando: El resultado identifica la fecha/);
    const activate = () => schedule({ trial_id: trial.id });
    await assert.rejects(activate(), /Verifica la prueba/);
    const deadline = Date.now() + 10000;
    let completed;
    while (Date.now() < deadline && !completed) {
      completed = (await tasks()).find(({ id, status }) => id === trial.id && status === 'to_verify');
      if (!completed) await delay(30);
    }
    assert.ok(completed, 'debe terminar el ensayo');
    await assert.rejects(share(), /Verifica una prueba/);
    await handlers.agent_tasks_verify({ id: trial.id, run_id: completed.runs[0].id });
    assert.deepEqual((await share()).template, recipe);
    const { scheduled } = await activate();
    assert.match(scheduled.content, /Revisar las entregas seleccionadas/);
    assert.doesNotMatch(scheduled.content, /Ejemplo local/);
    const other = await handlers.agent_session_create({ profile_id: imported.id, provider: 'faux', model: 'faux-1' });
    await assert.rejects(schedule({ session_id: other.session.id }), /Verifica una prueba/);
    const { scheduled: direct } = await schedule();
    await handlers.agent_tasks_cancel({ id: direct.id });
  } finally {
    await runtime.shutdown().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
