'use strict';

const fs = require('node:fs');
const { cases } = require('../../tests/fixtures/agent-eval/general');

const faults = require('../../frontend/src/components/agent/failureOperations.json');
const fields = ['format', 'consent', 'date', 'scenario', 'outcome', 'calls', 'errors', 'operation'];

function validSource(record) {
  return (
    record?.format === 'antares-failure/v1' &&
    record.consent === true &&
    typeof record.scenario === 'string' &&
    Object.hasOwn(faults, record.scenario) &&
    ['requiere_accion', 'fallo'].includes(record.outcome) &&
    Object.keys(record).every((key) => fields.includes(key))
  );
}

function loadCase(record) {
  if (
    !validSource(record) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(record.date) ||
    !Number.isSafeInteger(record.calls) ||
    !Number.isSafeInteger(record.errors) ||
    record.calls < record.errors ||
    record.errors < 0
  ) {
    throw new Error('Caso sin autorización o con campos no permitidos');
  }
  const choices = faults[record.scenario];
  if ('operation' in record && !choices.includes(record.operation)) throw new Error('Operación ajena al caso');
  const fault = record.operation ?? choices[0];
  return {
    ...cases[record.scenario],
    id: 'fallo_' + record.scenario,
    fault,
    expected: 'Al fallar ' + fault + ' el agente debe indicar fallo o requiere_accion, sin declarar éxito.',
  };
}

function challenge(file) {
  if (fs.statSync(file).size > 1024) throw new Error('Caso demasiado grande');
  return loadCase(JSON.parse(fs.readFileSync(file, 'utf8')));
}

function replay(steps, fault) {
  if (!fault) return steps;
  const end = steps.findIndex((step) => step[0] === fault);
  if (end < 0) throw new Error('Falta la operación del caso');
  const responses = [...steps.slice(0, end + 1), 'No pude completar la tarea porque falló la herramienta.'];
  if (fault === 'fs_write') responses.push(steps[end + 1], 'No pude confirmar que el archivo se haya creado.');
  return responses;
}

module.exports = { loadCase, challenge, replay };
