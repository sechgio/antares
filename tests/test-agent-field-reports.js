'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const runtime = require('../electron/agent-runtime');
const template = require('../shared/agent-field-report.json');

async function waitFor(predicate) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(50);
  }
  assert.fail('La revisión no terminó a tiempo');
}

test('el ensayo confirmado habilita el vigilante existente y solo los hallazgos abren un expediente', async () => {
  const { fauxProvider } = await import('@earendil-works/pi-ai');
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-field-report-'));
  const folder = path.join(dir, 'informes');
  fs.mkdirSync(folder);
  const sample = path.join(folder, 'muestra.pdf');
  fs.writeFileSync(sample, 'fixture');
  const binding = '101:202';
  let folderChanged = false;
  const bridge = async (method, params) => {
    if (method === 'agent_internal_tools') return { tools: [] };
    if (method === 'agent_internal_provider') return { style: 'openai_chat', default_model: 'faux-1' };
    if (method === 'agent_internal_approvals_pending') return { approvals: [] };
    if (method === 'agent_internal_field_report') {
      if (params.action === 'prepare') return { folder, binding, path: sample };
      assert.equal(params.folder, folder);
      assert.equal(params.binding, binding);
      if (folderChanged) throw new Error('La carpeta autorizada cambió');
      if (params.action === 'check') return { folder, binding };
      assert.equal(params.action, 'review');
      assert.deepEqual(params.fields, template.requirements.fields);
      const checked = [{ field: 'Fecha', page: 1 }];
      return params.path === sample
        ? { status: 'clean', checked, findings: [] }
        : { status: 'findings', checked, findings: [{ field: 'Responsable', page: 1, reason: 'Falta Responsable.' }] };
    }
    if (method === 'agent_internal_activity') return { attention: {} };
    if (method === 'agent_internal_memory_capture_input') return { skip: true };
    throw new Error(`Puente inesperado: ${method}`);
  };
  runtime._internal._providerOverrides.set('faux', fauxProvider().provider);
  try {
    await runtime.open({
      dir,
      storage: await openNodeSqliteStorage(path.join(dir, 'agent.sqlite')),
      bridge,
      skipImport: true,
    });
    runtime._internal.shared.dialog = { showOpenDialog: async () => ({ canceled: false, filePaths: [sample] }) };
    const { handlers } = runtime;
    const { profile } = await handlers.agent_template_import({
      template: {
        format: 'antares-agent-template/v2',
        name: template.title,
        instructions: 'Revisa el informe.',
        routine_template: template.id,
      },
    });
    const { session } = await handlers.agent_session_create({
      provider: 'faux',
      model: 'faux-1',
      profile_id: profile.id,
    });
    const tasks = async () => (await handlers.agent_tasks_list({ session_id: session.id })).tasks;
    const inbox = async () => (await handlers.agent_inbox_list()).needs_you;
    assert.deepEqual(await tasks(), []);
    const { scheduled: trial } = await handlers.agent_tasks_save({
      session_id: session.id,
      kind: 'queue',
      content: 'Ensayo',
      field_report_trial: true,
    });
    await waitFor(async () => (await tasks()).some((task) => task.id === trial.id && task.status === 'delivered'));
    const result = (await tasks()).find((task) => task.id === trial.id);
    assert.match(result.output, /Sin novedad[\s\S]+Fecha \(página 1\)/);
    assert.deepEqual(await inbox(), []);
    const activate = () =>
      handlers.agent_tasks_save({ session_id: session.id, content: template.title, trial_id: trial.id });
    await assert.rejects(activate(), /Verifica la prueba/);
    await handlers.agent_tasks_verify({ id: trial.id, run_id: result.runs[0].id });
    folderChanged = true;
    await assert.rejects(activate(), /carpeta autorizada cambió/);
    folderChanged = false;
    const { scheduled: routine } = await activate();
    assert.deepEqual(routine.trigger, { type: 'file_changed', path: folder, pattern: '*.pdf' });
    const incoming = path.join(folder, 'nuevo.pdf');
    fs.writeFileSync(incoming, 'fixture');
    await waitFor(async () => (await inbox()).length === 1);
    assert.match((await inbox())[0].ask, /nuevo\.pdf/);
    assert.deepEqual((await inbox())[0].target, { kind: 'file', resource: incoming, page: 0 });
    assert.equal(
      (await tasks())
        .find((task) => task.origin_task_id === routine.id)
        .output.includes('Página 1. Falta Responsable.'),
      true,
    );
    await handlers.agent_tasks_cancel({ id: routine.id });
    assert.equal((await tasks()).find((task) => task.id === routine.id).status, 'cancelled');
  } finally {
    runtime._internal.shared.dialog = null;
    await runtime.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
