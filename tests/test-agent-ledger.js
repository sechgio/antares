'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const ledger = require('../electron/agent-ledger');
const { userCondition } = require('../electron/agent-work-context');

test('no guarda una regla global si se revoca el acceso antes de confirmar el envío', async () => {
  const { applyUserChange } = require('../electron/agent-work-context');
  const state = { WorkDoc: { items: {} }, ProfilesDoc: { profiles: { p: { memory_scope: 'none' } } } };
  const tx = { doc: async (doc) => doc };
  const session = { id: 's', profile: { id: 'p' } };
  const save = () => applyUserChange(tx, state, session, { key: 'correction', text: 'No uses CSV' }, { id: 1 }, 50);
  await save();
  assert.equal(state.WorkDoc.ledgers, undefined);
  state.ProfilesDoc.profiles.p.memory_scope = 'own';
  await save();
  assert.equal(state.WorkDoc.ledgers['profile:p'].rules[0].text, 'No uses CSV');
});

test('distingue restricciones y correcciones de saludos, negaciones de hechos y preguntas', () => {
  for (const text of [
    'No borres el PDF',
    '¡No uses el original!',
    'Por favor, no borres los archivos',
    'Por favor no uses la carpeta',
    'Please never print',
    '¿Puedes hacer una tabla? Nunca borres el original.',
    'Nunca borres archivos de X',
    'Siempre cita el NIS',
    'Deja de guardar copias',
    'Usa PDF en vez de Word',
    'Te dije que uses Excel',
    'Corrige el título',
    'Corrección: usa la copia',
    'Correction: use the copy',
    'No uses rojo',
    'Solo usa datos locales',
    "Don't open the original",
    'Always use CSV',
    'Save as PDF instead',
    'Do not overwrite',
    'Never print',
  ])
    assert.ok(userCondition(text), text);
  for (const text of [
    'Hola',
    'No sé',
    'Por favor, ¿puedes revisar esto?',
    'Por favor no hay más datos',
    'No hay archivos',
    'No pude abrirlo',
    'Un solo archivo',
    '¿Siempre falla?',
    'I don’t know',
    'Nobody knows',
    'Es un ejemplo de corrección',
  ])
    assert.equal(userCondition(text), '', text);
});

test('prioriza reglas duras, presta cuota en ambos sentidos y conserva las entradas fuera de ventana', () => {
  const book = { rules: [], questions: [] };
  const source = { session_id: 's', submission_id: 1 };
  const rows = (name) => Array.from({ length: 40 }, (_, i) => name + String(i).padStart(2, '0') + 'x'.repeat(32));
  ledger.update(book, { rules_add: ['Nunca borrar', ...rows('regla')], questions_add: rows('duda') }, source, 'w1', 1);
  ledger.update(book, { rules_add: ['NUNCA   borrar.'] }, source, 'w1', 2);
  assert.equal(book.rules.length, 41);
  const render = (rules, questions) => ledger.render({ rules, questions }, 300);
  const both = render(book.rules, book.questions);
  assert.ok(both.length <= 1200 && both.includes('NUNCA') && both.includes('regla39') && !both.includes('regla00'));
  const rules = (both.match(/regla\d/g) || []).length;
  const questions = (both.match(/duda\d/g) || []).length;
  assert.ok(rules / (rules + questions) > 0.62 && rules / (rules + questions) < 0.77);
  assert.ok(render(book.rules, []).match(/regla\d/g).length > rules);
  assert.ok(render([], book.questions).match(/duda\d/g).length > questions);
  ledger.update(book, { questions_resolve: [rows('duda')[39]], rules_remove: ['Nunca borrar'] }, source, 'w1', 3);
  assert.doesNotMatch(render(book.rules, book.questions), /duda39|NUNCA/);
  assert.equal(book.questions.at(-1).status, 'resolved');
  assert.equal(book.questions.length, 40);
  assert.equal(book.rules[0].source.session_id, 's');
  assert.equal(book.rules[0].scope, 'w1');
});

test('aísla perfiles, conserva el ámbito y descarta reenvíos antiguos tras retirar una regla', () => {
  const doc = {};
  const session = { profile: { id: 'norte' } };
  const source = { session_id: 's1', submission_id: 4 };
  const book = ledger.store(doc, session);
  const entry = { rules_add: ['Nunca borres el original'] };
  for (let i = 0; i < 2; i++) ledger.update(book, entry, source, ledger.globalScope(session), 100, 'original');
  assert.match(ledger.context(doc, session), /Nunca borres/);
  assert.equal(ledger.context(doc, { profile: { id: 'sur' } }), '');
  assert.equal(ledger.context(doc, {}), '');
  ledger.update(
    book,
    { rules_remove: entry.rules_add },
    { ...source, submission_id: 5 },
    ledger.globalScope(session),
    120,
  );
  ledger.update(book, entry, source, ledger.globalScope(session), 100);
  assert.equal(ledger.context(doc, session), '');
});

test('lee el formato anterior, prefiere decided y mantiene ambos nombres al editar', () => {
  const policy = require('../electron/agent-work-policy');
  const { delegationWork } = require('../electron/agent-work-context');
  const doc = policy.emptyDoc();
  const act = (action, fields) => policy.applyItem(doc, { action, ...fields }, { home: 'ana' }).result.item;
  const { id } = act('add', { title: 'Entrega', done_means: 'PDF', decisions: 'CSV' });
  assert.equal(doc.items[id].decided, 'CSV');
  delete doc.items[id].decided;
  assert.equal(act('show', { id }).decided, 'CSV');
  doc.items[id].decided = 'PDF';
  const item = act('set', { id, expected_version: 1, explored: 'Excel' });
  assert.equal(item.decided, 'PDF');
  assert.equal(doc.items[id].decisions, 'PDF');
  assert.equal(delegationWork(item).explored, 'Excel');
  act('set', { id, expected_version: 2, decided: 'TXT' });
  assert.equal(doc.items[id].decisions, 'TXT');
  act('set', { id, expected_version: 3, decisions: 'PDF' });
  assert.equal(doc.items[id].decided, 'PDF');
});
