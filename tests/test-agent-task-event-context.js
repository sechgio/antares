'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

const source = { id: 'source' };
const receiver = { id: 'receiver' };
const deniedSessions = new Set();
const shared = { toolSpecs: new Map([['fs_read', { kind: 'backend', module: 'computer' }]]) };
function stub(relative, exports) {
  const id = require.resolve(relative);
  require.cache[id] = { id, loaded: true, exports };
}
stub('../electron/agent-shared', {
  shared,
  ctx: () => ({}),
  sessions: async () => ({ source, receiver }),
  bridge: async (_, { session_id, path: file }) => ({
    granted: !deniedSessions.has(session_id),
    path: file,
    size: statSync(file).size,
  }),
});
stub('../electron/agent-tool-registry', { toolEnabled: async () => true });
stub('../electron/agent-loop', { toolOutputBlock: (_, json) => json });

const { taskEventResult, taskEventContext, taskEventBlock } = require('../electron/agent-task-event-context');
const { pendTaskEvent, drainTaskEvents } = require('../electron/agent-events-fire');
const destination = {
  id: 'dep',
  status: 'pending',
  session_id: 'receiver',
  content: 'Revisa',
  trigger: { type: 'task_result_new', task_id: 'origin' },
};
const event = { task_id: 'origin', run_id: 'first', type: 'task_result_new' };

async function main() {
  // The grants backend requires canonical paths; TEMP may be a Windows short name.
  const dir = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'antares-task-event-'));
  try {
    const file = path.join(dir, 'report.txt');
    writeFileSync(file, 'original');
    const version = createHash('sha256').update('original').digest('hex');
    const run = {
      id: 'first',
      output: 'private original',
      evidence: { status: 'checked', outputs: [{ criterion: 'file_content', target: file, version }] },
    };
    const origin = { id: 'origin', session_id: 'source', runs: [run] };
    const doc = { tasks: { origin, dep: destination } };
    shared.state = {
      TasksDoc: {},
      harness: {
        snapshot: async () => doc,
        commit: async (fn) => fn({ doc: async () => doc }),
      },
    };
    pendTaskEvent(doc, origin, run, 'task_result_new');
    destination.paused = true;
    await drainTaskEvents();
    assert.equal(Object.keys(doc.tasks).length, 2, 'pausing before admission retains rather than consumes the event');
    origin.runs = [{ id: 'second', output: 'private newer' }];
    destination.paused = false;
    await drainTaskEvents();
    const queued = Object.values(doc.tasks).find((task) => task.kind === 'queue');
    assert.equal(queued.source_run.run_id, 'first');
    assert.equal(queued.source_run.result.output, 'private original', 'snapshot survives eviction of source history');
    pendTaskEvent(doc, origin, run, 'task_result_new');
    await drainTaskEvents();
    assert.equal(
      Object.values(doc.tasks).filter((task) => task.kind === 'queue').length,
      1,
      'redelivery stays idempotent',
    );
    const unavailable = taskEventContext({ tasks: { origin } }, event);
    assert.equal(unavailable.result.status, 'unavailable', 'legacy events never substitute the latest run');
    assert.deepEqual(taskEventResult(origin, { id: 'noop', noop: true, output: 'ignored' }).references, []);
    const authorized = await taskEventBlock(queued.source_run, receiver);
    assert.ok(authorized.includes(version) && authorized.includes(JSON.stringify(file)));
    assert.ok(!authorized.includes('private original'), 'private source text does not cross conversations');
    const channel = require('../electron/agent-channels').channelFor('fs_read', 'computer');
    receiver.approval_rules = { [channel]: 'ask' };
    assert.match(await taskEventBlock(queued.source_run, receiver), /"references_unavailable":true/);
    delete receiver.approval_rules;
    deniedSessions.add('receiver');
    const denied = await taskEventBlock(queued.source_run, receiver);
    assert.ok(
      denied.includes('"references_unavailable":true') && !denied.includes(version) && !denied.includes('report.txt'),
    );
    deniedSessions.clear();
    writeFileSync(file, 'modified');
    const stale = await taskEventBlock(queued.source_run, receiver);
    assert.ok(stale.includes('"references_unavailable":true') && !stale.includes(version));
    await assert.rejects(
      taskEventBlock({ ...queued.source_run, condition: 'task_result_verified' }, receiver),
      /referencia exacta/,
    );
    const sameSession = await taskEventBlock(queued.source_run, source);
    assert.ok(sameSession.includes('private original') && !sameSession.includes('private newer'));
    shared.toolSpecs.set('file_read', { kind: 'backend', module: 'documents' });
    const pdf = path.join(dir, 'review.pdf');
    writeFileSync(pdf, 'original');
    const reviewed = taskEventContext(
      { tasks: {} },
      {
        ...event,
        result: taskEventResult(origin, {
          id: 'first',
          evidence: {
            status: 'checked',
            outputs: [
              {
                criterion: 'pdf_field_review',
                target: pdf,
                version,
                page: 1,
                findings: [{ field: 'Responsable', page: 1, excerpt: 'private document text' }],
              },
            ],
          },
        }),
      },
    );
    const pdfAllowed = await taskEventBlock(reviewed, receiver);
    assert.ok(pdfAllowed.includes('Responsable') && pdfAllowed.includes(version));
    assert.ok(!pdfAllowed.includes('private document text'));
    deniedSessions.add(source.id);
    assert.ok(!(await taskEventBlock(reviewed, receiver)).includes('Responsable'));
    deniedSessions.clear();
    const spreadsheet = path.join(dir, 'inventario.xlsx');
    writeFileSync(spreadsheet, 'datos del inventario');
    const sheetVersion = String(statSync(spreadsheet, { bigint: true }).mtimeNs);
    const sheetSize = statSync(spreadsheet).size;
    const sheetReview = (size) =>
      taskEventContext(
        { tasks: {} },
        {
          ...event,
          type: 'task_result_verified',
          result: taskEventResult(origin, {
            id: 'first',
            verified_at: 1,
            evidence: {
              status: 'checked',
              outputs: [
                {
                  criterion: 'excel_reconciliation',
                  sources: [{ target: spreadsheet, sheet: 'Inventario', version: sheetVersion, size }],
                },
              ],
            },
          }),
        },
      );
    assert.ok((await taskEventBlock(sheetReview(sheetSize), receiver)).includes('Inventario'));
    await assert.rejects(taskEventBlock(sheetReview(sheetSize + 1), receiver), /referencia exacta/);
    await assert.rejects(taskEventBlock(sheetReview(undefined), receiver), /referencia exacta/);
    source.incognito_periods = [{ from: 1 }];
    assert.ok(!(await taskEventBlock(queued.source_run, source)).includes('private original'));
    console.log('[PASS] Traspaso exacto, pausa, deduplicación, permisos vigentes y versión modificada.');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
