'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const ledger = require('../electron/agent-ledger');
const { userCondition } = require('../electron/agent-work-context');

test('una corrección no se captura ni se vuelve a insertar después de elegir Solo esta vez', () => {
  const { parseCapture } = require('../electron/agent-memory-capture');
  const text = 'Siempre usa PDF';
  const evidence = [{ id: '1', text }];
  const preferences = [{ title: 'Entrega', evidence: text }];
  assert.deepEqual(parseCapture(JSON.stringify({ facts: [], preferences }), evidence).preferences, []);
  const doc = { items: {} };
  const session = { id: 's' };
  const source = { session_id: 's', message_id: 1, submission_id: 2 };
  const add = () => ledger.update(ledger.store(doc, session), { rules_add: [text] }, source, 'global', 10, 'correction');
  add();
  assert.match(ledger.context(doc, session), /PDF/);
  ledger.retireCorrection(doc, session, 1);
  add();
  assert.equal(ledger.context(doc, session), '');
});

test('los marcadores del encargo prevalecen aunque también diga siempre', () => {
  assert.equal(ledger.correctionScope('Para este expediente siempre usa azul'), 'work');
  assert.equal(ledger.correctionScope('Para este encargo usa siempre PDF'), 'work');
  assert.equal(ledger.correctionScope('No, solo hoy usa PDF'), 'turn');
  assert.equal(ledger.correctionScope('Usa PDF por defecto'), 'durable');
});

test('la captura de fondo no convierte un cambio de formato en preferencia', () => {
  const { citeCandidate } = require('../electron/agent-memory-capture');
  const text = 'Mejor en PDF';
  assert.equal(citeCandidate('Formato', text, [{ id: '1', text }]), false);
  assert.equal(ledger.formatRequest('Pásalo a PDF'), 'PDF');
  assert.equal(ledger.formatRequest('En Excel, por favor'), 'XLSX');
  assert.equal(ledger.formatRequest('Compara el PDF con el Excel'), undefined);
});

test('la corrección dura en el encargo y nunca pasa sola a otra conversación', () => {
  const doc = {};
  const session = { id: 'a' };
  const book = ledger.store(doc, session);
  const rules_add = ['Solo hoy, usa rojo', 'No, así no, usa azul', 'Antepón siempre el día a la fecha'];
  ledger.update(book, { rules_add }, { session_id: 'a', submission_id: 1 }, 'global', 1, 'correction');
  assert.doesNotMatch(ledger.context(doc, session), /rojo/);
  assert.match(ledger.context(doc, session), /azul/);
  assert.match(ledger.context(doc, session), /fecha/);
  assert.equal(ledger.context(doc, { id: 'b' }), '');
  assert.ok(userCondition('Antepón siempre el día a la fecha'));
  assert.ok(userCondition('En adelante usa PDF'));
});

test('solo evita las preguntas resueltas por esta conversación', () => {
  const doc = {};
  const session = { id: 's' };
  const book = ledger.store(doc, session);
  const source = { session_id: 's', submission_id: 1 };
  ledger.update(book, { questions_add: ['¿Qué fecha?', '¿Qué formato?'] }, source, 'global', 1);
  ledger.update(book, { questions_resolve: ['Qué fecha'] }, source, 'global', 2);
  const items = [{ id: 'f', prompt: 'QUÉ  FECHA' }, { id: 'p', prompt: 'Qué formato' }];
  assert.deepEqual(ledger.resolvedQuestions(doc, session, null, items), ['f']);
  assert.deepEqual(ledger.resolvedQuestions(doc, { id: 'otra' }, null, items), []);
  assert.deepEqual(ledger.resolvedQuestions(doc, { ...session, incognito: true }, null, items), []);
});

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
    'Entrega en PDF',
    'Responde en inglés',
    'Por favor, prepara el informe y no envíes nada',
    'Devuelve solo texto',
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

test('el libro conserva prioridad sin duplicar condiciones en la vista compactada', () => {
  const book = ledger.render({ rules: [{ text: 'Entrega en PDF.', source: {}, at: 1 }], questions: [] });
  const message = { role: 'user', content: [{ type: 'text', text:
    'The conversation history before this point was compacted into the following summary:\n\n<summary>\n' +
    '## Extractos de mensajes del usuario\n"Entrega en PDF."\n"No envíes nada."\n\n' +
    '## Resumen generado para continuidad\n> ## Pendientes y pasos restantes\n> - Entrega en PDF.\n> Revisa el anexo.\n</summary>' }] };
  const view = ledger.mergeSummary([message], book);
  const text = view[0].content[0].text;
  assert.equal((text + book).split('Entrega en PDF').length, 2);
  assert.match(text, /No envíes nada/);
  assert.match(text, /Revisa el anexo/);
  assert.equal(ledger.mergeSummary([message], '')[0], message);
  assert.match(message.content[0].text, /Entrega en PDF/);
});

test('las condiciones de entrega del chat siguen vigentes tras repetirlas en otro chat', () => {
  const doc = {};
  const book = ledger.store(doc, { id: 'uno' });
  const rules_add = ['Entrega en PDF', 'Responde en inglés', 'No envíes nada'];
  for (const id of ['uno', 'dos']) {
    const session = { id };
    assert.equal(ledger.context(doc, session), '');
    ledger.update(book, { rules_add }, { session_id: id, submission_id: 1 }, 'global', 1);
  }
  for (const id of ['uno', 'dos']) {
    for (const rule of rules_add) assert.ok(ledger.context(doc, { id }).includes(rule));
  }
});
