'use strict';

const assert = require('node:assert/strict');

const { activeItem } = require('../electron/agent-work-context');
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
