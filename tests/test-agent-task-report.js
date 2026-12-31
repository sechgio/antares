'use strict';

const assert = require('node:assert/strict');
const { latestTaskOutcome, deliveryAcceptance, queueBudgetHold, canContinueTask } = require('../electron/agent-task-utils');

function report(result, isError = false) {
  return {
    kind: 'pi.tool-result',
    model: [{ toolName: 'task_report', isError, content: [{ type: 'text', text: result }] }],
  };
}

function answer(text) {
  return { kind: 'pi.assistant', model: [{ content: [{ type: 'text', text }] }] };
}

const last = latestTaskOutcome([
  report(JSON.stringify({ kind: 'done' })),
  report(JSON.stringify({ kind: 'blocked', reason: 'El segundo sustituye al primero' })),
  answer('Resultado definitivo'),
]);
assert.equal(last.kind, 'blocked', 'el último reporte terminal válido es el que cuenta');
assert.equal(last.reason, 'El segundo sustituye al primero');
assert.equal(last.reported, true);
assert.equal(last.output, 'Resultado definitivo');

const corrected = latestTaskOutcome([
  report('error de validación', true),
  report(JSON.stringify({ kind: 'blocked', reason: 'Sin acceso' })),
  answer('No pude terminar'),
]);
assert.equal(corrected.kind, 'blocked', 'un reporte inválido no consume el terminal válido');
assert.equal(corrected.reason, 'Sin acceso');
assert.equal(corrected.reported, true);

const fallback = latestTaskOutcome([answer('Revisé parte.\nBLOQUEADO: Falta una credencial')]);
assert.equal(fallback.kind, 'blocked', 'el marcador textual sigue siendo fallback');
assert.equal(fallback.reason, 'Falta una credencial');
assert.equal(fallback.reported, true);

const prose = latestTaskOutcome([answer('Listo, sin reporte')]);
assert.equal(prose.kind, 'done');
assert.equal(prose.reported, false, 'un párrafo suelto no cuenta como cierre declarado');
for (const outcome of ['fallo', 'requiere_accion']) {
  const final = answer('Listo');
  Object.assign(final.model[0], { outcome, summary: 'Falta comprobar el archivo' });
  const task = latestTaskOutcome([report('{"kind":"done"}'), final]);
  assert.equal(task.kind, 'blocked');
  assert.equal(task.reason, 'Falta comprobar el archivo');
}

console.log('[PASS] task_report: último terminal válido, corrección tras error y fallback textual.');

const noopOutcome = latestTaskOutcome([
  report(JSON.stringify({ kind: 'noop' })),
  answer('Repasé el panel; no hay nada nuevo.'),
]);
assert.equal(noopOutcome.kind, 'noop', 'el reporte noop se reconoce como salida terminal');
assert.equal(noopOutcome.reported, true);
assert.equal(noopOutcome.output, 'Repasé el panel; no hay nada nuevo.');

assert.equal(deliveryAcceptance({ kind: 'done', reported: true }, { openSteps: true }), 'open');
assert.equal(deliveryAcceptance({ kind: 'done', reported: false }, { recurring: true }), 'unreported');
assert.equal(deliveryAcceptance({ kind: 'done', reported: false }), 'complete');
assert.equal(deliveryAcceptance({ kind: 'noop', reported: true }, { recurring: true }), 'complete');
assert.equal(deliveryAcceptance({ kind: 'noop', reported: true }, { recurring: true, openSteps: true }), 'open');
assert.equal(deliveryAcceptance({ kind: 'needs_input', reported: true }), 'needs_input');
assert.equal(deliveryAcceptance({ kind: 'blocked', reported: true }), 'blocked');
assert.equal(queueBudgetHold(true, { reason: 'tool_budget' }, 3), true);
assert.equal(queueBudgetHold(true, { reason: 'tool_budget' }, 2), false);
assert.equal(queueBudgetHold(true, { reason: 'token_budget' }, 3), false);
assert.equal(queueBudgetHold(true, { reason: 'usd_budget' }, 3), false);
assert.equal(queueBudgetHold(false, { reason: 'tool_budget' }, 3), false);
assert.equal(queueBudgetHold(true, { reason: 'stalled_read' }, 0), true);
assert.equal(canContinueTask(true, { reason: 'stalled_read' }, 0), false);

const { normalizeTaskReport, consecutiveFailures } = require('../electron/agent-task-utils');
assert.deepEqual(normalizeTaskReport({ status: 'noop' }), { kind: 'noop' }, 'noop no exige detail');
assert.throws(() => normalizeTaskReport({ status: 'needs_input' }), /task_report/, 'needs_input sin detail se rechaza');

assert.equal(consecutiveFailures([]), 0);
assert.equal(consecutiveFailures([{ status: 'delivered' }]), 0);
assert.equal(
  consecutiveFailures([{ status: 'uncertain' }, { status: 'failed' }, { status: 'uncertain' }]),
  3,
  'la racha mezcla uncertain y failed al final del historial',
);
assert.equal(
  consecutiveFailures([{ status: 'uncertain' }, { status: 'delivered' }, { status: 'uncertain' }]),
  1,
  'un acierto rompe la racha',
);
assert.equal(
  consecutiveFailures([{ status: 'uncertain' }, { status: 'needs_input' }]),
  0,
  'una escalada al usuario no cuenta como fallo',
);

console.log('[PASS] noop terminal, normalización y racha de fallos consecutivos.');
