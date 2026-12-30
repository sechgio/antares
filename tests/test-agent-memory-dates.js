'use strict';

const assert = require('node:assert/strict');
const { hash } = require('node:crypto');
const { test } = require('node:test');
const { shared } = require('../electron/agent-shared');
const { prepareTurnRequest } = require('../electron/agent-memory-context');
const { searchSessions } = require('../electron/agent-tool-dispatch');
const { readSessionTurns } = require('../electron/agent-session-history');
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
  const others = {};
  const own = [];
  let marker;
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
      snapshot: async () => ({ sessions: { new: current, old: source, ...others } }),
      commit: async (fn) => fn({ latestHeadMarker: async () => marker }),
      conversation: async (id) => ({
        entries: async ({ minEntryId = 1, maxEntryId = Infinity }) => ({
          items: (id === current.id ? own : others[id]?.items ?? items).filter((item) => item.id >= minEntryId && item.id <= maxEntryId),
        }),
      }),
    },
  };
  shared.deps = { chord: { BACKGROUND_CONTEXT: {} }, bridge: async () => selected };
  const context = async (content) => {
    const { messages } = await prepareTurnRequest([{ role: 'user', content }], current, null, {});
    return messages[0].content[1]?.text || '';
  };
  await t.test('filtra la semana local anterior antes del límite, incluso en la consulta automática', async (t) => {
    t.mock.method(Date, 'now', () => new Date(2026, 11, 23, 12).getTime());
    items.push(entry(4, new Date(2026, 11, 14).getTime(), 'Acordamos entregar los planos.'),
      entry(5, new Date(2026, 11, 21).getTime(), 'Acordamos entregar mañana.'),
      entry(6, new Date(2026, 10, 2).getTime(), 'Acordamos entregar en Lima.'));
    try {
      const query = '¿Qué acordamos la semana pasada?';
      const note = await context(query);
      assert.match(note, /planos/);
      assert.doesNotMatch(note, /mañana|Lima/);
      const find = async (query) => (await searchSessions({ query, limit: 1 }, current.id, {})).matches[0];
      assert.equal((await find(query)).fecha_local_mensaje, '2026-12-14');
      assert.equal((await find('en noviembre acordamos')).message_id, 6);
      assert.equal((await find('la última vez que acordamos')).message_id, 5);
      assert.equal(await find('ayer acordamos'), undefined);
    } finally {
      items.splice(3);
    }
  });
  await t.test('retoma un trabajo por nombre o código solo si falta en memoria y se abstiene sin evidencia', async () => {
    items.push(entry(7, timestamp, 'OT-98765 lista para firma.'));
    try {
      assert.match(await context('Retoma el proyecto Mirador Azul'), /Olvida el/);
      assert.match(await context('Sigue con OT-98765'), /lista para firma/);
      assert.match(await context('Continuemos con el proyecto mirador azul'), /Olvida el/);
      assert.match(await context('Retoma el proyecto Mirador Dorado'), /no puedes comprobar/);
      assert.doesNotMatch(await context('Consulta el clima de Lima'), /no puedes comprobar/);
      assert.match(await context('Retoma el proyecto Quimera'), /no puedes comprobar/);
      assert.doesNotMatch(await context('Crea un proyecto Mirador Azul'), /Olvida el/);
      selected = { matched: true, context: 'Vigente' };
      assert.doesNotMatch(await context('Retoma el proyecto Mirador Azul'), /Olvida el/);
      selected = { matched: false };
      source.incognito = true;
      assert.match(await context('Retoma el proyecto Mirador Azul'), /no puedes comprobar/);
    } finally {
      selected = { matched: false };
      delete source.incognito;
      items.pop();
    }
  });
  await t.test('la similitud recibe solo texto autorizado y encuentra citas sin palabras comunes', async (t) => {
    selected = { matched: false, semantic_search: true };
    items.push(entry(7, timestamp, 'Vehículo azul token=oculto'), entry(8, timestamp + 1, 'privado'));
    source.incognito_periods = [[timestamp + 1, timestamp + 2]];
    let sent = [];
    t.mock.method(shared.deps, 'bridge', async (method, params) => {
      if (method !== 'agent_internal_memory_similarity') return selected;
      sent = params.texts;
      return { scores: sent.map(text => text.includes('Vehículo') ? 0.9 : 0) };
    });
    try {
      const note = await context('¿Recuerdas el auto?');
      assert.match(note, /Vehículo azul/);
      assert.doesNotMatch(sent.join(' '), /privado|oculto/);
      assert.match(sent.join(' '), /REDACTADO/);
      source.incognito = true;
      sent = [];
      assert.match(await context('¿Recuerdas el auto?'), /no puedes comprobar/);
      assert.deepEqual(sent, []);
    } finally {
      selected = { matched: false };
      items.splice(3);
      delete source.incognito;
      delete source.incognito_periods;
    }
  });
  await t.test('si cambia el acceso mientras se calcula la similitud se descartan las citas', async (t) => {
    selected = { matched: false, semantic_search: true };
    let sent = false;
    let episodeIds = [];
    t.mock.method(shared.deps, 'bridge', async (method, params) => {
      if (method === 'agent_internal_memory_episodes') episodeIds = params.session_ids;
      if (method !== 'agent_internal_memory_similarity') return selected;
      sent = true;
      source.incognito = true;
      return { scores: params.texts.map(() => 1) };
    });
    try {
      const result = await searchSessions({ query: 'Mirador' }, current.id, {});
      assert.ok(sent);
      assert.deepEqual(episodeIds, []);
      assert.deepEqual(result.matches, []);
    } finally {
      selected = { matched: false };
      delete source.incognito;
    }
  });
  await t.test('combina acuerdos de varias sesiones sin mezclar preguntas ni fechas', async (t) => {
    t.mock.method(Date, 'now', () => new Date(2026, 11, 20, 10).getTime());
    others.extra = { id: 'extra', conversationId: 'extra', items: [
      entry(1, timestamp + 90000, 'Decidimos enviar el reporte por correo.'),
      entry(2, timestamp, 'Acordamos descartarlo.'),
    ] };
    items.push(entry(9, timestamp + 70000, 'Acordamos enviar el plano.'), entry(10, timestamp + 80000, '¿Qué acordamos?'));
    try {
      const note = await context('¿Qué acordamos ayer?');
      assert.match(note, /plano/);
      assert.match(note, /correo/);
      assert.doesNotMatch(note, /descartarlo|¿Qué acordamos/);
      const result = await searchSessions({ query: 'última vez que acordamos' }, current.id, {});
      assert.equal(result.matches.length, 1);
      assert.equal(result.matches[0].session_id, 'extra');
    } finally {
      items.splice(3);
      delete others.extra;
    }
  });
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
  await t.test('solo la búsqueda explícita recupera episodios de chats autorizados', async () => {
    const previous = shared.deps.bridge;
    let calls = 0;
    shared.deps.bridge = async (method, params) => {
      if (method !== 'agent_internal_memory_episodes') return previous(method, params);
      calls++;
      assert.deepEqual(params.session_ids, ['old']);
      assert.deepEqual(params.matched_sessions, ['old']);
      return { episodes: [{ session_id: 'old', journal_id: 'j1', excerpt: 'Entregables: Informe.pdf' }] };
    };
    try {
      assert.doesNotMatch(await context('¿Recuerdas Informe.pdf?'), /Entregables/);
      assert.equal(calls, 0);
      const result = await searchSessions({ query: 'Informe.pdf' }, current.id, {});
      assert.equal(result.episodes[0].journal_id, 'j1');
      assert.equal(result.episodes[0].kind, 'journal');
      assert.equal(calls, 1);
    } finally {
      shared.deps.bridge = previous;
    }
  });
  await t.test('una cita retirada tampoco aporta una fecha para la petición', async () => {
    selected = { matched: true, context: 'Dato vigente', withdrawn: ['2:' + hash('sha256', 'mirador azul')] };
    const note = await context('¿Qué día te pedí olvidar el identificador de Mirador Azul?');
    assert.match(note, /No hay una cita verificable/);
    assert.doesNotMatch(note, /2026-12-18|Olvida el/);
    selected = { matched: false };
  });
  await t.test('la búsqueda incluye solo lo compactado del chat actual y admite excluirlo', async () => {
    own.push(entry(8, timestamp, 'OT-7432 activa'), entry(2, timestamp, 'OT-7432 inicial'));
    const find = async (args) => (await searchSessions({ query: '7432', ...args }, current.id, {})).matches;
    assert.deepEqual(await find(), []);
    marker = { id: 10, kind: 'pi.compaction', head: 8 };
    assert.deepEqual((await find()).map((m) => m.message_id), [2]);
    assert.deepEqual(await find({ include_current: false }), []);
    await assert.rejects(find({ include_current: 'false' }), /include_current/);
    marker = { id: 12, kind: 'pi.reset', head: 12 };
    assert.deepEqual(await find(), []);
  });
  await t.test('la ventana cuenta solo mensajes visibles y conserva el texto completo en orden', async () => {
    const long = 'Detalle '.repeat(120);
    own.splice(0, own.length, entry(12, timestamp, 'fin'), entry(11, timestamp, 'cierre'),
      entry(10, timestamp, 'respuesta'), entry(9, timestamp, '[Contexto de Antares]\ninterno'),
      { id: 8, kind: 'pi.assistant', model: [{ role: 'assistant', timestamp, content: [
        { type: 'thinking', thinking: 'oculto' }, { type: 'text', text: long + 'Mirador Azul password=privada' },
      ] }] },
      entry(7, timestamp + 1, 'privado'), entry(6, timestamp, 'pregunta'),
      { id: 5, kind: 'pi.tool-result' }, entry(4, timestamp, 'inicio'), entry(3, timestamp, 'fuera'));
    current.incognito_periods = [[timestamp + 1, timestamp + 2]];
    selected = { withdrawn: ['2:' + hash('sha256', 'mirador azul')] };
    const read = (args) => readSessionTurns({ session_id: current.id, message_id: 8, ...args }, current.id, {});
    const { turns } = await read();
    assert.deepEqual(turns.map((m) => m.message_id), [4, 6, 8, 10, 11]);
    assert.equal(turns[2].content, long + '[recuerdo no disponible] password=[REDACTADO]');
    assert.deepEqual((await read({ before: 0, after: 0 })).turns, [turns[2]]);
    const fields = '{"password":"valor con espacios","ok":true}';
    own.find((e) => e.id === 8).model[0].content.push({ type: 'text', text: ' ' + fields + ' sk-' + 'x'.repeat(24) });
    assert.equal((await read()).turns[2].content, turns[2].content + ' {"password":"[REDACTADO]","ok":true} [REDACTADO]');
    await assert.rejects(read({ before: -1 }), /before/);
    await assert.rejects(read({ message_id: 7 }), /disponible/);
    source.profile = { id: 'other' };
    await assert.rejects(read({ session_id: source.id, message_id: 1 }), /disponible/);
    delete source.profile;
    current.incognito = true;
    await assert.rejects(read(), /disponible/);
    current.incognito = false;
    selected = {};
  });
  await t.test('si cambia la memoria durante una lectura no se devuelve el texto anterior', async (t) => {
    t.mock.method(shared.deps, 'bridge', async (method) => ({
      revision: method === 'agent_internal_memory_revision' ? 2 : 1,
    }));
    await assert.rejects(readSessionTurns({ session_id: current.id, message_id: 8 }, current.id, {}), /disponible/);
    const result = await searchSessions({ query: 'Mirador Azul' }, current.id, {});
    assert.deepEqual(result.matches, []);
  });
  await t.test('las pistas locales identifican códigos, nombres y rutas solo antes del corte', async () => {
    own.splice(0, own.length, entry(20, timestamp, 'OT-12345 reciente'),
      entry(15, timestamp, 'OT-12345 privado'), entry(14, timestamp, 'OT-123456 distinta'),
      entry(12, timestamp, 'OT-12345 Mirador Azul token=oculto'), entry(11, timestamp, 'NIS 7654321'),
      entry(10, timestamp, 'Persona: Águeda'), entry(9, timestamp, 'Usa C:\\datos\\sur.csv'));
    marker = { id: 25, kind: 'pi.compaction', head: 20 };
    own[1].model[0].timestamp += 1;
    selected = { withdrawn: ['2:' + hash('sha256', 'mirador azul')] };
    const note = await context('Consulta OT-12345');
    assert.match(note, /session_read_turns/);
    assert.match(note, /"session_id":"new"/);
    assert.match(note, /"message_id":12/);
    assert.doesNotMatch(note, /reciente|privado|distinta|Mirador|oculto/);
    assert.match(await context('revisa NIS 7654321'), /"message_id":11/);
    assert.match(await context('consulta con Águeda'), /"message_id":10/);
    assert.match(await context('lee C:\\datos\\sur.csv'), /"message_id":9/);
    assert.doesNotMatch(await context('continúa con el informe'), /session_read_turns/);
    current.incognito = true;
    assert.doesNotMatch(await context('Consulta OT-12345'), /session_read_turns/);
    current.incognito = false;
    marker = undefined;
    selected = {};
  });
  await t.test('un mensaje sin fecha y una consulta privada no inventan evidencia', async () => {
    const unknown = await context('¿Cuándo te pedí usar ODT para Bosque Verde?');
    assert.match(unknown, /Bosque/);
    assert.doesNotMatch(unknown, /\d{4}-\d{2}-\d{2}/);
    current.incognito = true;
    assert.doesNotMatch(await context('¿En qué fecha te pedí olvidar Mirador Azul?'), /Olvida el|2026-12-18/);
  });
});
