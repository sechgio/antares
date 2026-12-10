'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { shared } = require('../electron/agent-shared');
const { taskRunEvidence } = require('../electron/agent-task-evidence');
const { deliveryAcceptance, recordDelivery } = require('../electron/agent-task-utils');
const { verifyTask } = require('../electron/agent-task-review');

const writePath = path.resolve('result.txt');
const pdfPath = path.resolve('report.pdf');
const digest = createHash('sha256').update('Final text.').digest('hex');
const write = { path: writePath, content: 'Final text.' };
const writeResult = { saved_path: writePath, criterion: 'file_content', verified: true, sha256: digest };

const call = (id, name, args) => ({
  kind: 'pi.assistant',
  model: [{ content: [{ type: 'toolCall', id, name, arguments: args }] }],
});
const result = (id, name, value, isError = false) => ({
  kind: 'pi.tool-result',
  model: [{ toolCallId: id, toolName: name, isError, content: [{ type: 'text', text: JSON.stringify(value) }] }],
});
const checkedWrite = [call('w', 'fs_write', write), result('w', 'fs_write', writeResult)];
assert.deepEqual(taskRunEvidence(checkedWrite), {
  status: 'checked',
  changed: true,
  outputs: [{ criterion: 'file_content', target: writePath, version: digest }],
});
const unrelatedPath = path.resolve('different.txt');
const uncheckedWrite = [call('w', 'fs_write', write), result('w', 'fs_write', { ...writeResult, verified: false })];
const checkedRead = (readPath, sha256 = digest) => [
  call('r', 'fs_read', { path: readPath, verify_content: true }),
  result('r', 'fs_read', { path: readPath, criterion: 'file_content', sha256 }),
];
assert.equal(taskRunEvidence([...uncheckedWrite, ...checkedRead(unrelatedPath)]).status, 'unverified');
assert.equal(taskRunEvidence([...uncheckedWrite, ...checkedRead(writePath, 'a'.repeat(64))]).status, 'unverified');
assert.equal(taskRunEvidence([...uncheckedWrite, ...checkedRead(writePath)]).status, 'checked');
assert.equal(
  taskRunEvidence([call('w', 'fs_write', write), result('other', 'fs_write', writeResult)]).status,
  'unverified',
);
assert.equal(
  taskRunEvidence([call('w', 'fs_write', write), result('w', 'mcp_result', writeResult)]).status,
  'unverified',
);
assert.equal(
  taskRunEvidence([call('w', 'fs_write', write), result('w', 'fs_write', writeResult, true)]).status,
  'unverified',
);
assert.equal(taskRunEvidence([...checkedWrite, call('edit', 'fs_edit', { path: writePath })]).status, 'unverified');
const checkedEdit = [
  call('edit', 'fs_edit', { path: writePath }),
  result('edit', 'fs_edit', {
    path: writePath,
    criterion: 'file_content',
    verified: true,
    expected_sha256: digest,
    sha256: digest,
  }),
];
assert.deepEqual(taskRunEvidence(checkedEdit), taskRunEvidence(checkedWrite));
const afterExternalEffect = [...checkedEdit, call('other', 'mcp_call', {}), result('other', 'mcp_call', { ok: true })];
assert.equal(taskRunEvidence(afterExternalEffect).status, 'unverified');
assert.equal(
  taskRunEvidence([
    { kind: 'pi.assistant', model: [{ content: [{ type: 'text', text: JSON.stringify(writeResult) }] }] },
  ]).status,
  'unverified',
);

const reconcile = [
  { path: path.resolve('left.xlsx'), sheet: 'Input', key: 'ID' },
  { path: path.resolve('right.xlsx'), sheet: 'Input', key: 'ID' },
];
const excel = (id, offset, next, version, size = 320) => [
  call(id, 'file_read', { reconcile, detail_offset: offset }),
  result(id, 'file_read', {
    criterion: 'excel_reconciliation',
    complete: true,
    sources: reconcile.map((source) => ({ ...source, value: null, mtime_ns: version, size })),
    ...(next === undefined ? {} : { next_offset: next }),
  }),
];
assert.equal(taskRunEvidence(excel('p0', 0, 2, '1')).status, 'unverified');
assert.equal(taskRunEvidence([...excel('p0', 0, 2, '1'), ...excel('p1', 3, undefined, '1')]).status, 'unverified');
assert.equal(taskRunEvidence([...excel('p0', 0, 2, '1'), ...excel('p1', 2, undefined, '2')]).status, 'unverified');
assert.equal(taskRunEvidence([...excel('p0', 0, 2, '1'), ...excel('p1', 2, undefined, '1', 321)]).status, 'unverified');
const reconciliation = taskRunEvidence([...excel('p0', 0, 2, '1'), ...excel('p1', 2, undefined, '1')]);
assert.equal(reconciliation.status, 'checked');
assert.deepEqual(
  reconciliation.outputs[0].sources,
  reconcile.map(({ path: target, sheet }) => ({
    target,
    sheet,
    version: '1',
    size: 320,
  })),
);
assert.equal(
  deliveryAcceptance({ kind: 'noop', evidence: reconciliation }),
  'complete',
  'leer fuentes no impide un noop',
);
assert.equal(deliveryAcceptance({ kind: 'noop', evidence: taskRunEvidence(checkedWrite) }), 'evidence_conflict');
assert.equal(deliveryAcceptance({ kind: 'noop', evidence: taskRunEvidence(uncheckedWrite) }), 'evidence_conflict');
assert.equal(
  deliveryAcceptance({ kind: 'done', evidence: taskRunEvidence(uncheckedWrite) }),
  'complete',
  'la entrega queda disponible para revisión, sin darla por verificada',
);

const artifact = (pages) => ({
  generated: true,
  artifact: { id: 'exact-pdf', files: [{ path: pdfPath, sha256: digest, mime: 'application/pdf', pages, size: 234 }] },
});
const pdf = (pages) => [call('pdf', 'document_generate', {}), result('pdf', 'document_generate', artifact(pages))];
assert.equal(taskRunEvidence(pdf(0)).status, 'unverified');
assert.deepEqual(taskRunEvidence(pdf(2)).outputs, [
  {
    criterion: 'pdf_structure',
    artifact_id: 'exact-pdf',
    files: [{ target: pdfPath, version: digest, pages: 2 }],
  },
]);

async function verifyDoesNotFireOnDone() {
  const task = { id: 'source', status: 'to_verify', runs: [] };
  const waiting = { id: 'child', status: 'pending', trigger: { type: 'task_result_verified', task_id: task.id } };
  const doc = { tasks: { [task.id]: task, [waiting.id]: waiting } };
  const deps = shared.deps;
  const state = shared.state;
  shared.deps = { chord: { BACKGROUND_CONTEXT: {} } };
  shared.state = { TasksDoc: {}, harness: { commit: (f) => f({ doc: async () => doc }) } };
  try {
    const unverified = taskRunEvidence(uncheckedWrite);
    const run = recordDelivery(doc, task, { at: 100, due_at: 100, outcome: { kind: 'done', evidence: unverified } });
    assert.equal(run.evidence.status, 'unverified');
    assert.equal(run.verified_at, undefined);
    assert.equal(Object.keys(doc.pending_task_events || {}).length, 0);
    await verifyTask({ id: task.id, run_id: run.id });
    assert.ok(run.verified_at > 0);
    assert.deepEqual(
      Object.values(doc.pending_task_events).map(({ type, run_id }) => [type, run_id]),
      [['task_result_verified', run.id]],
    );
    await verifyTask({ id: task.id, run_id: run.id });
    assert.equal(Object.keys(doc.pending_task_events).length, 1);
  } finally {
    shared.deps = deps;
    shared.state = state;
  }
}

verifyDoesNotFireOnDone()
  .then(() => console.log('[PASS] Recibos exactos, estado sin verificar y aprobación por corrida.'))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
