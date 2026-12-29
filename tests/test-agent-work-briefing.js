'use strict';

const assert = require('node:assert/strict');

const { activeItem, withDelegationAssignment, userRequest } = require('../electron/agent-work-context');
const origin = userRequest([{ kind: 'pi.user', model: [{ content: 'a'.repeat(1300) }] }]);
assert.equal(origin.length, 1200);
const previous = { origin: 'anterior', work: { id: 'w1' }, round: 2 };
const next = { origin, work: { id: 'w2' } };
assert.deepEqual(withDelegationAssignment(previous, next), { ...next, round: 2 });
assert.deepEqual(withDelegationAssignment(previous, {}), { round: 2 });
const northItem = {
  id: 'w1',
  number: 1,
  home: 'p1',
  status: 'in_progress',
  title: 'Padrón Norte de noviembre',
  links: [],
};
const workDoc = { items: { w1: northItem } };
assert.equal(
  activeItem(workDoc, { id: 's2', profile: { id: 'p1' } }, 'Sigue con el padrón de noviembre'),
  northItem,
  'retoma el expediente aunque el título intercale otras palabras',
);
const delivery = require('../electron/agent-delegation-delivery');
const silent = delivery.delegationReport({ id: 'delegate-x', profile: { name: 'Auditor' }, delegation: {} }, []);
assert.match(silent, /sin respuesta/);
assert.match(silent, /silencio no prueba/);
const failed = delivery.delegationReport(
  {
    id: 'delegate-y',
    profile: { name: 'Auditor' },
    delegation: { report: { outcome: 'failed', summary: 'Faltó el anexo' } },
  },
  [{ kind: 'pi.assistant', model: [{ content: [{ type: 'text', text: 'No pude abrirlo' }] }] }],
);
assert.match(failed, /no pudo terminar/);
assert.match(failed, /Cierre registrado una vez: failed/);
assert.match(failed, /Faltó el anexo/);

const report = (output) => delivery.delegationReport(
  { id: 'delegate-z', delegation: {} },
  [{ kind: 'pi.tool-result', model: [{ toolName: 'canvas_list' }] }],
  { kind: 'done', output },
);
const short = report('Resumen ejecutivo.\r\n\r\nDesarrollo extenso.');
assert.match(short, /Resumen ejecutivo\./);
assert.doesNotMatch(short, /Desarrollo extenso/);
assert.match(short, /canvas_list/);
assert.match(short, /agent_read\(session_id="delegate-z"\)/);
assert.ok(report('x'.repeat(600)).match(/x+…/)[0].length <= 450);
const privateReport = delivery.delegationReport(
  { id: 'delegate-z', delegation: { done_when: 'Revisar token=privado' } },
  [],
  { kind: 'blocked', reason: 'Falta clave=oculta', output: 'Error' },
);
assert.doesNotMatch(privateReport, /privado|oculta/);
assert.match(privateReport, /agent_read/);
