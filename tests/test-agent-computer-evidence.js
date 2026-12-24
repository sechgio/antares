'use strict';

const assert = require('node:assert/strict');
const { completeObservation, tracksGenericEffect } = require('../electron/agent-output-evidence');
const read = { name: 'cua_window_state', kind: 'native', module: 'computer', gated: true };
const target = { pid: 7, window_id: 19 };
const field = { role: 'Edit', label: 'Cantidad', value: '12', element_token: 's00000001:1' };
const tree = { ...target, elements: [field], elements_complete: false, truncated: false };
const message = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });

assert.equal(completeObservation(read, message(tree)), true);
assert.equal(tracksGenericEffect(read, {}, target), false);
for (const change of [
  { elements: [] },
  { elements: [{}] },
  { pid: undefined },
  { window_id: undefined },
  { truncated: true },
  { cached: true },
  { projection_truncated: true },
  { degraded: true },
  { uncertain: true },
  { error: 'denegado' },
])
  assert.equal(completeObservation(read, message({ ...tree, ...change })), false);
assert.equal(completeObservation(read, { ...message(tree), isError: true }), false);
assert.equal(completeObservation(read, message({ image: { path: 'local' } })), false);
const wait = { ...read, name: 'web_wait' };
assert.equal(completeObservation(wait, message({ page: {}, met: false })), false);
assert.equal(completeObservation(wait, message({ page: {}, met: true })), true);
assert.equal(tracksGenericEffect(wait, {}, {}), false);

const {
  computerCheck,
  recordComputerResult,
  computerBlock,
  restoreComputerChecks,
  uncertainDestination,
  windowProgress,
} = require('../electron/agent-computer-evidence');
const { incompleteOutputPlan } = require('../electron/agent-output-evidence');
const edit = { ...target, value: '12' };
const receipt = { ...target, effect: 'unverifiable', target_label: 'Cantidad', target_role: 'Edit' };
const done = [{ status: 'done' }];
const turn = {};
assert.deepEqual(
  uncertainDestination('cua_click', {}, { uncertain: true, computerTarget: { ...target, label: 'privado' } }),
  target,
);
assert.deepEqual(uncertainDestination('web_fill', { context: { page_time_origin: 5 } }, { uncertain: true }), {
  page_time_origin: 5,
});
assert.deepEqual(uncertainDestination('web_fill', { context: { page_time_origin: 5 } }, {}), {});
recordComputerResult(turn, 'cua_set_value', edit, receipt);
assert.match(computerCheck(turn, false, 'CHECK').check.continue, /^CHECK .*cua_window_state/);
assert.match(computerCheck(turn, false, 'CHECK').message, /verificar/);
assert.match(computerBlock(turn, 'cua_click'), /comprueba/i);
assert.ok(incompleteOutputPlan(done, turn));
for (const change of [
  { pid: 9 },
  { window_id: 24 },
  { elements: [] },
  { truncated: true },
  { cached: true },
  { elements: [{ ...field, label: 'Precio' }] },
  { elements: [field, field] },
]) {
  recordComputerResult(turn, 'cua_window_state', target, { ...tree, ...change });
  assert.ok(incompleteOutputPlan(done, turn));
}
assert.ok(computerBlock(turn, 'desktop_type'));
assert.equal(computerBlock(turn, 'cua_window_state'), '');
recordComputerResult(turn, 'cua_window_state', target, tree);
assert.deepEqual(computerCheck(turn, false, 'CHECK'), {});
assert.equal(incompleteOutputPlan(done, turn), '');
assert.equal(computerBlock(turn, 'cua_click'), '');
const history = [
  { role: 'user', content: 'Editar cantidad' },
  { role: 'assistant', content: [{ type: 'toolCall', id: '1', name: 'cua_set_value', arguments: edit }] },
  { role: 'toolResult', toolName: 'cua_set_value', toolCallId: '1', ...message(receipt) },
];
const resumed = {};
const damaged = {};
restoreComputerChecks(damaged, [...history.slice(0, 2), { ...history[2], content: [{ type: 'text', text: '{' }] }]);
assert.ok(computerBlock(damaged, 'cua_click'));
restoreComputerChecks(resumed, history);
assert.ok(computerBlock(resumed, 'cua_click'));
recordComputerResult(resumed, read.name, target, { ...tree, elements: [{ ...field, value: '13' }] });
assert.ok(incompleteOutputPlan(done, resumed));
assert.equal(computerBlock(resumed, 'cua_click'), '');
recordComputerResult(resumed, 'cua_set_value', edit, { ...receipt, effect: 'confirmed' });
assert.ok(incompleteOutputPlan(done, resumed));
recordComputerResult(resumed, read.name, target, tree);
assert.equal(incompleteOutputPlan(done, resumed), '');

const web = {};
recordComputerResult(web, 'web_fill', {}, { unconfirmed: ['1'], page: {} });
recordComputerResult(web, 'web_wait', {}, { met: false, page: {} });
assert.ok(computerBlock(web, 'web_click'));
recordComputerResult(web, 'web_read', {}, { url: 'https://example.org', text: 'Contenido' });
assert.equal(computerBlock(web, 'web_click'), '');

const refreshed = { ...tree, snapshot_id: 's2', elements: [{ ...field, element_token: 's2:1' }] };
assert.deepEqual(windowProgress(tree), windowProgress(refreshed));
assert.notDeepEqual(windowProgress(tree), windowProgress({ ...tree, elements: [{ ...field, value: '11' }] }));

const form = {};
const confirmed = { ...receipt, effect: 'confirmed' };
recordComputerResult(form, 'cua_set_value', edit, confirmed);
recordComputerResult(form, 'cua_set_value', edit, { ...confirmed, target_label: 'Precio' });
recordComputerResult(form, 'cua_click', target, confirmed);
recordComputerResult(form, read.name, target, tree);
assert.ok(incompleteOutputPlan(done, form), 'Falta comprobar Precio aunque se haya pulsado otro control');
recordComputerResult(form, read.name, target, { ...tree, elements: [{ ...field, label: 'Precio' }] });
assert.equal(incompleteOutputPlan(done, form), '');
recordComputerResult(form, 'cua_click', target, { ...receipt, effect: 'refused' });
recordComputerResult(form, read.name, target, tree);
assert.match(computerBlock(form, 'desktop_click'), /rechazada/);
assert.ok(incompleteOutputPlan(done, form));

const desktop = {};
const desktopRead = { ...read, name: 'desktop_observe' };
const { invalidateEditedReceipts } = require('../electron/agent-output-evidence');
const saved = { method: 'fs_edit', verified: true };
for (const spec of [read, desktopRead]) invalidateEditedReceipts({ fileChecks: new Map([['a', saved]]) }, spec, {}, {});
assert.equal(saved.verified, true);
const observation = { active_window_id: '13', controls_summary: 'Edit «Cantidad» (10,10) = 12' };
assert.equal(completeObservation(desktopRead, message(observation)), true);
assert.equal(completeObservation(desktopRead, message({ ...observation, truncated: true })), false);
assert.equal(completeObservation(desktopRead, message({ active_window_id: '13', image: {} })), false);
recordComputerResult(desktop, 'desktop_type', {}, { uncertain: true, active_window_id: '13' });
recordComputerResult(desktop, 'desktop_observe', {}, { ...observation, active_window_id: '15' });
assert.ok(computerBlock(desktop, 'desktop_click'));
recordComputerResult(desktop, 'desktop_observe', {}, observation);
assert.equal(computerBlock(desktop, 'desktop_click'), '');
recordComputerResult(desktop, 'desktop_type', {}, { uncertain: true, active_window_id: '13' });
recordComputerResult(desktop, 'desktop_observe', {}, { active_window_id: '13', controls_summary: '', truncated: true });
assert.equal(computerBlock(desktop, 'desktop_click'), '');

const restoredAfterCheck = {};
const { CHECK_MARKER } = require('../electron/agent-shared').shared;
restoreComputerChecks(restoredAfterCheck, [
  ...history,
  { role: 'user', content: [{ type: 'text', text: `${CHECK_MARKER} Revisa el resultado` }] },
]);
assert.ok(computerBlock(restoredAfterCheck, 'cua_click'), 'la verificación pendiente sobrevive a un mensaje de comprobación');

const page = { url: 'https://example.org', text: 'Contenido', page_time_origin: 42 };
recordComputerResult(web, 'web_fill', {}, { unconfirmed: ['1'], page_time_origin: 42 });
recordComputerResult(web, 'web_read', {}, { ...page, page_time_origin: 43 });
assert.ok(computerBlock(web, 'web_type'));
recordComputerResult(web, 'web_wait', {}, { page, met: true });
assert.equal(computerBlock(web, 'web_type'), '');
const batch = { fields: [{ ref: '2', text: '12' }] };
recordComputerResult(web, 'web_fill', batch, { unconfirmed: ['2'], page_time_origin: 42 });
recordComputerResult(web, 'web_read', {}, { ...page, elements: ['3 input[text] «Precio» = 12'] });
assert.ok(computerBlock(web, 'web_type'));
recordComputerResult(web, 'web_read', {}, { ...page, elements: ['2 input[text] «Cantidad» = 13'] });
assert.equal(computerBlock(web, 'web_type'), '');
assert.ok(incompleteOutputPlan(done, web));
for (const row of ['2 input[text] «Cantidad» = 12 [marco]', '2 input[text] «Cantidad» = 12» = 12']) {
  recordComputerResult(web, 'web_read', {}, { ...page, elements: [row] });
  assert.ok(incompleteOutputPlan(done, web));
}
recordComputerResult(web, 'web_read', {}, { ...page, elements: ['2 input[text] «Cantidad» = 12'] });
assert.equal(incompleteOutputPlan(done, web), '');
recordComputerResult(web, 'web_check', { ref: '4', checked: true }, { unconfirmed: ['4'], page_time_origin: 42 });
recordComputerResult(web, 'web_read', {}, { ...page, elements: ['4 input[checkbox] «Sí» (sin marcar)'] });
assert.ok(incompleteOutputPlan(done, web));
recordComputerResult(web, 'web_read', {}, { ...page, elements: ['4 input[checkbox] «Sí» (marcado)'] });
assert.equal(incompleteOutputPlan(done, web), '');

const { compactMessages } = require('../electron/agent-request-budget');
const dense = { ...tree, snapshot_id: 's1', cached: true, elements: Array(40).fill(field) };
const [short] = compactMessages([{ role: 'toolResult', toolName: read.name, ...message(dense) }], {
  budget: 500,
  estimate: (list) => JSON.stringify(list).length,
});
assert.ok(short.content[0].text.length <= 400);
const compact = JSON.parse(short.content[0].text);
assert.equal(compact.projection_truncated, true);
assert.equal(compact.cached, true);
assert.deepEqual(compact.elements[0], field);
assert.equal(compact.elements_complete, false);
assert.equal(compact.total_element_count, undefined);
assert.equal(completeObservation(read, short), false);
const { trimWindowResult } = require('../electron/agent-computer-evidence');
const completePage = { ...tree, elements_complete: false, total_element_count: 1, returned_element_count: 1,
  next_cursor: 'a'.repeat(32), elements: [field] };
const completeShort = JSON.parse(trimWindowResult(
  { toolName: 'cua_window_state' },
  JSON.stringify(completePage),
  1000,
));
assert.equal(completeShort.next_cursor, completePage.next_cursor);
assert.equal(completeShort.total_element_count, 1);
const partialShort = JSON.parse(trimWindowResult(
  { toolName: 'cua_window_state' },
  JSON.stringify({ ...completePage, elements: Array(40).fill(field), returned_element_count: 40 }),
  500,
));
assert.equal(partialShort.next_cursor, undefined);
assert.match(partialShort.note, /query/);
assert.equal(partialShort.returned_element_count, 40);

const lookup = {};
recordComputerResult(lookup, 'web_find', {}, { matches: ['876543210 button «Factura 082»'] });
assert.deepEqual(computerCheck(lookup, false, 'CHECK', '082'), {});
assert.deepEqual(computerCheck(lookup, true, 'CHECK', '876543210'), {});
assert.match(computerCheck(lookup, false, 'CHECK', '876543210').check.continue, /referencia interna/);
assert.deepEqual(computerCheck(lookup, false, 'CHECK', '876543210'), {});
const sameNumber = {};
recordComputerResult(sameNumber, 'web_find', {}, { matches: ['12 button «Pedido 12»'] });
assert.deepEqual(computerCheck(sameNumber, false, 'CHECK', '12'), {});
