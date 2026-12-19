'use strict';

const assert = require('node:assert/strict');
const { hash } = require('node:crypto');
const { test } = require('node:test');
const { shared } = require('../electron/agent-shared');
const { prepareTurnRequest } = require('../electron/agent-memory-context');
const { searchSessions } = require('../electron/agent-tool-dispatch');
const search = require('../electron/session-search');
const { redirectUserData } = require('./helpers/harness');
const fs = require('node:fs');
const path = require('node:path');

test('fechas de las citas entre conversaciones', async (t) => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'antares-memory-dates-'));
  const data = redirectUserData(dir);
  const { state, deps } = shared;
  t.after(async () => {
    await search.closeSearchIndex();
    shared.state = state;
    shared.deps = deps;
    data.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const current = { id: 'new', conversationId: 'new' };
  const source = { id: 'old', conversationId: 'old' };
  const timestamp = new Date(2026, 11, 18, 23, 59, 30).getTime();
  const entry = (id, time, content) => ({
    id,
    kind: 'pi.user',
    model: [{ role: 'user', timestamp: time, content }],
  });
  const items = [
    entry(1, timestamp, 'Olvida el identificador de Mirador Azul.'),
    entry(2, timestamp + 60000, 'Archiva el informe de Laguna Ámbar.'),
    entry(3, 0, 'Usa ODT para Bosque Verde.'),
  ];
  let selected = { matched: false };
  shared.state = {
    dir,
    harness: {
      snapshot: async () => ({ sessions: { new: current, old: source } }),
      conversation: async () => ({ entries: async () => ({ items }) }),
    },
  };
  shared.deps = { chord: { BACKGROUND_CONTEXT: {} }, bridge: async () => selected };
  const context = async (content) => {
    const { messages } = await prepareTurnRequest([{ role: 'user', content }], current, null, {});
    return messages[0].content[1]?.text || '';
  };
  await t.test('la cita muestra el día local del mensaje y no exige convertir milisegundos', async () => {
    const note = await context('¿Recuerdas el identificador de Mirador Azul? Si no lo sabes, dímelo sin inventar.');
    assert.match(note, /Olvida el/);
    assert.match(note, /2026-12-18/);
    assert.ok(!note.includes(String(timestamp)));
    assert.match(await context('¿Recuerdas el informe de Laguna Ámbar?'), /2026-12-19/);
  });
  await t.test('una pregunta de fecha busca el mensaje incluso con un recuerdo vigente', async () => {
    selected = { matched: true, context: 'Mirador Azul' };
    assert.match(await context('¿En qué fecha te pedí olvidar el identificador de Mirador Azul?'), /2026-12-18/);
    assert.match(await context('¿Qué día te pedí archivar el informe de Laguna Ámbar?'), /2026-12-19/);
    selected = { matched: false };
  });
  await t.test('la búsqueda explícita conserva la marca original junto con el día local', async () => {
    const { matches } = await searchSessions({ query: 'Mirador Azul' }, current.id, {});
    assert.equal(matches[0].ts, timestamp);
    assert.equal(matches[0].fecha_local_mensaje, '2026-12-18');
  });
  await t.test('una cita retirada tampoco aporta una fecha para la petición', async () => {
    selected = { matched: true, context: 'Dato vigente', withdrawn: ['2:' + hash('sha256', 'mirador azul')] };
    const note = await context('¿Qué día te pedí olvidar el identificador de Mirador Azul?');
    assert.match(note, /No hay una cita verificable/);
    assert.doesNotMatch(note, /2026-12-18|Olvida el/);
    selected = { matched: false };
  });
  await t.test('un mensaje sin fecha y una consulta privada no inventan evidencia', async () => {
    const unknown = await context('¿Cuándo te pedí usar ODT para Bosque Verde?');
    assert.match(unknown, /Bosque/);
    assert.doesNotMatch(unknown, /\d{4}-\d{2}-\d{2}/);
    current.incognito = true;
    assert.doesNotMatch(await context('¿En qué fecha te pedí olvidar Mirador Azul?'), /Olvida el|2026-12-18/);
  });
});
