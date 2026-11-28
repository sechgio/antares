'use strict';

const assert = require('node:assert/strict');
const { latestTaskOutcome } = require('../electron/agent-task-utils');

function report(result, isError = false) {
  return {
    kind: 'pi.tool-result',
    model: [{ toolName: 'task_report', isError, content: [{ type: 'text', text: result }] }],
  };
}

function answer(text) {
  return { kind: 'pi.assistant', model: [{ content: [{ type: 'text', text }] }] };
}

const first = latestTaskOutcome([
  report(JSON.stringify({ kind: 'done' })),
  report(JSON.stringify({ kind: 'blocked', reason: 'El segundo no sustituye' })),
  answer('Resultado definitivo'),
]);
assert.equal(first.kind, 'done', 'el primer reporte terminal válido es el que cuenta');
assert.equal(first.output, 'Resultado definitivo');

const corrected = latestTaskOutcome([
  report('error de validación', true),
  report(JSON.stringify({ kind: 'blocked', reason: 'Sin acceso' })),
  answer('No pude terminar'),
]);
assert.equal(corrected.kind, 'blocked', 'un reporte inválido no consume el terminal válido');
assert.equal(corrected.reason, 'Sin acceso');

const fallback = latestTaskOutcome([answer('Revisé parte.\nBLOQUEADO: Falta una credencial')]);
assert.equal(fallback.kind, 'blocked', 'el marcador textual sigue siendo fallback');
assert.equal(fallback.reason, 'Falta una credencial');

console.log('[PASS] task_report: primer terminal válido, corrección tras error y fallback textual.');
