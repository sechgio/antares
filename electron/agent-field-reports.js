'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const template = require('../shared/agent-field-report.json');
const { bridge, ctx, shared, validation } = require('./agent-shared');
const { recordDelivery, recordRun, transition } = require('./agent-task-utils');

async function enqueueTrial(session) {
  const profile = await require('./agent-tool-registry').sessionProfile(session);
  if (session.incognito || profile?.routine_template !== template.id)
    throw validation('El ensayo está disponible en un chat del Revisor de informes de campo.');
  const dialog = shared.dialog || require('electron').dialog;
  const win = shared.dialog ? undefined : require('./window-manager').getMainWindow();
  const result = await dialog.showOpenDialog(win || undefined, {
    title: 'Seleccionar PDF de muestra',
    properties: ['openFile'],
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (result.canceled || !result.filePaths?.[0]) return { cancelled: true };
  const selection = await bridge('agent_internal_field_report', {
    action: 'prepare',
    session_id: session.id,
    path: result.filePaths[0],
  });
  return require('./agent-queue').enqueue(
    `Ensayo · ${path.basename(selection.path)}`,
    session.id,
    crypto.randomUUID(),
    session,
    { id: template.id, title: template.title, version: template.version, field_report: selection },
  );
}

async function activate(session, trial) {
  const profile = await require('./agent-tool-registry').sessionProfile(session);
  if (
    session.incognito ||
    profile?.routine_template !== template.id ||
    trial.procedure_trial.version !== template.version
  )
    throw validation('El procedimiento cambió. Vuelve a ensayar la rutina.');
  const { folder, binding } = trial.procedure_trial.field_report;
  await bridge('agent_internal_field_report', { action: 'check', session_id: session.id, folder, binding });
  return { folder, binding, version: template.version };
}

function addDecision(doc, session, filePath, findings, summary) {
  const policy = require('./agent-work-policy');
  const actor = {
    sessionId: session.id,
    home: policy.homeOf(session),
    profileId: session.profile.id,
    name: session.profile.name,
  };
  const add = policy.applyItem(
    doc,
    {
      action: 'add',
      title: `Revisar ${path.basename(filePath)}`.slice(0, 120),
      done_means: 'Decidir cómo atender los datos obligatorios faltantes.',
      description: summary,
    },
    actor,
  );
  if (!add.ok) return;
  const { id, version } = add.result.item;
  policy.applyItem(
    doc,
    {
      action: 'set',
      id,
      expected_version: version,
      status: 'needs_you',
      ask: `¿Cómo quieres atender los datos faltantes en ${path.basename(filePath)}?`.slice(0, 400),
      options: ['Solicitar corrección', 'Revisar el PDF'],
      recommended: 'Solicitar corrección',
    },
    actor,
  );
  doc.items[id].evidence = { resource: filePath, page: findings[0].page - 1 };
  return true;
}

function reviewEvidence(result, target) {
  const { page, fields } = template.requirements;
  if (result.status === 'unreadable' || !/^[a-f0-9]{64}$/.test(result.source_sha256 || '')) return;
  const findings = fields.filter((field) =>
    (result.findings || []).some((finding) => finding.field === field && finding.page === page),
  ).map((field) => ({ field, page }));
  return {
    status: 'checked',
    outputs: [{ criterion: 'pdf_field_review', target, version: result.source_sha256, page, findings }],
  };
}

async function settle(state, session, task) {
  const trial = task.procedure_trial;
  const setup = trial?.field_report || task.field_report;
  let result;
  try {
    const profile = await require('./agent-tool-registry').sessionProfile(session);
    if (
      session.incognito ||
      profile?.routine_template !== template.id ||
      (trial?.version ?? setup.version) !== template.version
    )
      throw validation('El procedimiento cambió. Vuelve a ensayar la rutina.');
    result = await bridge('agent_internal_field_report', {
      action: 'review',
      session_id: session.id,
      ...setup,
      page: template.requirements.page,
      fields: template.requirements.fields,
    });
  } catch (err) {
    result = {
      status: 'unreadable',
      reason: err?.category === 'VALIDATION_ERROR' ? err.message : 'No se pudo leer el PDF autorizado.',
    };
  }
  const filename = path.basename(setup.path);
  const checked = (result.checked || []).map(({ field, page }) => `${field} (página ${page})`);
  const findings = (result.findings || []).map(({ reason, page }) => `Página ${page}. ${reason}`);
  const output = [filename, ...(checked.length ? [`Comprobado: ${checked.join(', ')}.`] : []), ...findings].join('\n');
  const evidence = reviewEvidence(result, setup.path);
  const changed = await state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    const current = doc.tasks[task.id];
    if (current?.status !== 'delivering') return;
    delete current.claim_id;
    delete current.claimed_at;
    if (!trial && doc.tasks[current.origin_task_id]?.status !== 'pending') {
      transition(current, 'cancelled');
      return;
    }
    const at = Date.now();
    if (result.status === 'unreadable') {
      const error = `No se pudo comprobar ${filename}. ${result.reason}`;
      transition(current, 'uncertain', error);
      recordRun(current, { at, due_at: current.created_at, status: 'uncertain', error });
      current.output = error;
      return;
    }
    const clean = result.status === 'clean';
    transition(current, clean ? 'delivered' : 'to_verify');
    recordDelivery(doc, current, {
      at,
      due_at: current.created_at,
      outcome: { kind: clean ? 'noop' : 'done', output, evidence },
    });
    if (trial) current.output = clean ? `Sin novedad\n${output}` : output;
    else if (!clean)
      return addDecision(await tx.doc(state.WorkDoc), session, setup.path, result.findings, findings.join('\n'));
  }, ctx());
  if (changed) require('./agent-work').notifyInbox();
}

module.exports = { enqueueTrial, activate, settle };
