'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { shared } = require('../electron/agent-shared');
const { dreamTick, abortDream, resetDreamCheck } = require('../electron/agent-memory-jobs');

function setup(t) {
  const before = { state: shared.state, deps: shared.deps, notify: shared.notify };
  t.after(async () => {
    await abortDream();
    Object.assign(shared, before);
    resetDreamCheck();
  });
  const profile = { id: 'p', memory_scope: 'own', dreaming: true, model: { provider: 'faux', model: 'faux-1' } };
  const data = {
    journals: [],
    procedures: [{ id: 'procedure', title: 'Cierre', version: 1, applied: ['s1', 's2', 's3'] }],
    skill_links: [],
    skill_history: [],
  };
  const writes = [],
    notices = [],
    calls = [];
  const entries = {};
  const state = {
    ProfilesDoc: { profiles: { p: profile } },
    SessionsDoc: { sessions: {} },
    TasksDoc: { tasks: {} },
    WorkDoc: {
      ledgers: {
        'profile:p': {
          rules: [{ text: 'Conservar la copia', source: { submission_id: 1 } }],
          questions: [{ status: 'open', text: '¿Enviar a cobranza?' }],
        },
      },
      items: {},
    },
    harness: {
      snapshot: async (doc) => doc,
      commit: async (fn) => fn({ doc: async (doc) => doc, latestHeadMarker: async () => null }),
      conversation: async (id) => ({
        entries: async ({ minEntryId = 1, maxEntryId = Infinity }, limit) => ({
          items: entries[id]
            .filter((e) => e.id >= minEntryId && e.id <= maxEntryId)
            .reverse()
            .slice(0, limit),
        }),
      }),
    },
    models: {
      getModel: () => ({ contextWindow: 64000 }),
      completeSimple: async (_model, input) => {
        calls.push(input);
        return { stopReason: 'stop', content: [{ type: 'text', text: 'borrador' }] };
      },
    },
  };
  for (let i = 1; i <= 3; i++) {
    const id = 's' + i;
    state.SessionsDoc.sessions[id] = { id, profile, conversationId: id, active_work_id: 'w' };
    state.TasksDoc.tasks[id] = {
      id,
      session_id: id,
      runs: [{ id: 'r' + i, at: i, status: 'delivered', verified_at: 100 + i, message_id: 2, start_id: 1 }],
    };
    entries[id] = [
      { kind: 'pi.user', id: 1, model: [{ role: 'user', timestamp: 1, content: 'Informe mensual' }] },
      {
        kind: 'pi.assistant',
        id: 2,
        model: [
          {
            role: 'assistant',
            timestamp: 2,
            usage: { totalTokens: 500 },
            content: [{ type: 'text', text: 'Resultado confirmado ' + i + ' teléfono +51 987 654 321' }],
          },
        ],
      },
    ];
  }
  state.WorkDoc.items.w = {
    id: 'w',
    home: 'p',
    links: ['s1', 's2', 's3'],
    status: 'in_progress',
    decided: 'Usar formato azul',
    explored: 'Borrador naranja',
    done_means: 'Dos columnas',
  };
  shared.state = state;
  shared.deps = {
    chord: { BACKGROUND_CONTEXT: {} },
    bridge: async (method, params) => {
      if (method === 'agent_internal_memory_dream_input') return data;
      if (method === 'agent_internal_memory_context') return { context: '' };
      if (method === 'agent_internal_skill_suggest') {
        writes.push(params);
        return { key: params.evidence.key };
      }
      throw new Error(method);
    },
  };
  shared.notify = (_event, payload) => notices.push(payload);
  t.mock.method(require('../electron/agent-provider-registry'), 'ensureProvider', async () => {});
  t.mock.method(require('../electron/agent-tool-registry'), 'recordProfileUsage', async () => {});
  resetDreamCheck();
  const tick = () => dreamTick(state, new Date(2026, 11, 29, 4).getTime());
  return { entries, data, profile, state, calls, writes, notices, tick };
}

test('Dream redacta una vez con citas verificadas y decisiones, incluso sin diario', async (t) => {
  const { tick, writes, calls, notices } = setup(t);
  await tick();
  assert.equal(calls.length, 1);
  const prompt = JSON.stringify(calls[0]);
  for (const term of ['Resultado confirmado 2', 'Conservar la copia', 'Usar formato azul', 'Dos columnas'])
    assert.ok(prompt.includes(term), term);
  assert.doesNotMatch(prompt, /Borrador naranja|Enviar a cobranza|987 654 321/);
  assert.equal(writes[0].evidence.baseline, 500);
  assert.equal(writes[0].evidence.frequency, 3);
  assert.equal(notices[0].skill_suggestions, 1);
  await tick();
  assert.equal(calls.length, 1);
});
test('un perfil sin lectura de habilidades conserva las versiones de herramientas y no recibe pistas', async (t) => {
  const { profile, state } = setup(t);
  const { memoryContext } = require('../electron/agent-runtime');
  const original = shared.toolSpecs;
  shared.toolSpecs = new Map([['skills_read', { name: 'skills_read' }]]);
  t.after(() => {
    shared.toolSpecs = original;
  });
  shared.deps.bridge = async (_method, params) => params.tools[0];
  const read = () => memoryContext(state.SessionsDoc.sessions.s1, '', profile);
  const before = await read();
  profile.tools_deny = ['skills_read'];
  assert.deepEqual(await read(), { ...before, available: false });
  profile.tools_deny = [];
  assert.deepEqual(await read(), before);
});

test('Dream respeta la lectura de historial del perfil y descarta credenciales del proveedor', async (t) => {
  const { tick, profile, calls, state, writes } = setup(t);
  profile.tools_deny = ['session_read_turns'];
  await tick();
  assert.equal(calls.length, 0);
  profile.tools_deny = [];
  const secret = 'valor-ficticio-del-proveedor';
  shared.providers.set('prueba-dream', { info: { api_key: secret } });
  t.after(() => shared.providers.delete('prueba-dream'));
  const complete = state.models.completeSimple;
  state.models.completeSimple = async (...args) => {
    const result = await complete(...args);
    result.content[0].text = 'Resultado ' + secret;
    return result;
  };
  await dreamTick(state, new Date(2026, 11, 30, 4).getTime());
  assert.equal(calls.length, 1);
  assert.deepEqual(writes, []);
});

test('abortar Dream antes de terminar no escribe ni avisa', async (t) => {
  const { tick, writes, state, notices } = setup(t);
  const started = Promise.withResolvers();
  state.models.completeSimple = async (_m, _i, { signal }) => {
    started.resolve();
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    return { stopReason: 'stop', content: [{ type: 'text', text: 'cancelado' }] };
  };
  const working = tick();
  await Promise.race([working, started.promise]);
  await abortDream();
  await working;
  assert.deepEqual(writes, []);
  assert.deepEqual(notices, []);
});

test('una habilidad aprobada se usa en otra sesión, con pista final y ahorro medido', async (t) => {
  const { state } = setup(t);
  const link = { id: 'abc', name: 'cierre', description: 'Informe mensual Mirador', baseline: 500 };
  shared.deps.bridge = async () => ({ context: '', skill_links: [link] });
  const { prepareTurnRequest } = require('../electron/agent-memory-context');
  const session = { id: 's4', profile: state.ProfilesDoc.profiles.p, conversationId: 's4' };
  state.SessionsDoc.sessions.s4 = session;
  const { turnState } = require('../electron/agent-turn-state');
  const { withCacheTelemetry } = require('../electron/agent-cache-telemetry');
  const messages = [
    { role: 'system', content: 'Estable', timestamp: 0 },
    { role: 'user', content: 'Informe mensual Mirador', timestamp: 2 },
  ];
  const result = await prepareTurnRequest(messages, session, state.ProfilesDoc.profiles.p, {});
  assert.match(result.messages.at(-1).content.at(-1).text, /skills_read.*abc/);
  const telemetry = [];
  t.mock.method(require('../electron/app-log'), 'appendLogEvent', (_level, event, data) =>
    telemetry.push({ event, data }),
  );
  const stream = (_m, input, options) => ({ result: () => options.onPayload(input) });
  const api = withCacheTelemetry({ stream, streamSimple: stream });
  for (const request of [messages, result.messages]) {
    await api
      .streamSimple(
        {},
        { system: 'Estable', tools: [{ name: 'skills_read' }], messages: request.slice(1) },
        { sessionId: 's4', cacheRetention: 'long' },
      )
      .result();
  }
  const breaks = telemetry.filter((e) => e.event === 'agent.cache_prefix').map((e) => e.data.break);
  assert.equal(breaks.length, 2);
  assert.ok(!breaks.includes('system') && !breaks.includes('tools'));
  const usage = require('../electron/agent-skill-usage');
  const turn = turnState(session.conversationId);
  usage.answer(turn, { usage: { totalTokens: 200 } });
  usage.read(turn, 'abc');
  usage.answer(turn, { usage: { totalTokens: 100 } });
  usage.finish(turn);
  assert.deepEqual(telemetry.find((e) => e.event === 'agent.skill_use').data, {
    skill_id: 'abc',
    tokens: 300,
    baseline: 500,
    saved: 200,
  });
});
test('la ejecución conserva la versión leída y no reparte tokens entre habilidades', () => {
  const usage = require('../electron/agent-skill-usage');
  const turn = {};
  const page = { file_path: 'SKILL.md', id: 'a'.repeat(24), revision_id: 'a'.repeat(64), approval_number: 3 };
  usage.answer(turn, { usage: { totalTokens: 50 } });
  usage.read(turn, page.id, page);
  usage.read(turn, page.id, { ...page, offset: 100 });
  usage.answer(turn, { usage: { totalTokens: 75 } });
  const single = { outcome: 'fallo' };
  usage.annotate(turn, single);
  assert.equal(single.skillTokens, 125);
  assert.deepEqual(single.skillUses, [{ id: page.id, number: 3, hash: page.revision_id }]);
  const other = 'b'.repeat(24);
  usage.read(turn, other, { ...page, id: other, approval_number: 1 });
  const mixed = { outcome: 'exito' };
  usage.annotate(turn, mixed);
  assert.equal(mixed.skillTokens, undefined);
  assert.equal(mixed.skillUses.length, 2);
});

test('una actualización tras dos correcciones pasa por el mismo flujo de revisión', async (t) => {
  const { state, entries, data, tick, writes, calls, notices } = setup(t);
  const evidence = {
    key: require('node:crypto').hash('sha256', JSON.stringify(['p', ['procedure', 'procedure']])),
    version: 1,
    procedure: 'procedure',
    profile: 'p',
    runs: ['r1', 'r2'],
    sessions: ['s1', 's2', 's3'],
    frequency: 3,
    status: 'approved',
  };
  data.skill_history = [evidence];
  data.skill_links = [{ ...evidence, name: 'cierre', id: 'abc', approved_at: 10, content: 'Versión anterior' }];
  entries.s1.push(
    {
      id: 3,
      kind: 'pi.assistant',
      model: [{ timestamp: 11, content: [{ id: 'c', name: 'skills_read', arguments: { skill_id: 'abc' } }] }],
    },
    { id: 4, kind: 'pi.tool-result', model: [{ timestamp: 12, toolName: 'skills_read', toolCallId: 'c' }] },
    ...['En vez de azul usa verde', 'Nunca omitas los totales'].map((content, n) => ({
      id: 5 + n,
      kind: 'pi.user',
      model: [{ timestamp: 13 + n, role: 'user', content }],
    })),
  );
  shared.live.set('s1', { run: {} });
  t.after(() => shared.live.delete('s1'));
  await tick();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].evidence.corrections.length, 2);
  assert.match(JSON.stringify(calls), /Versión anterior.*Nunca omitas los totales/);
  assert.equal(state.ProfilesDoc.pendingSkillNotice, 1);
  assert.deepEqual(notices, []);
  shared.live.delete('s1');
  const { announce } = require('../electron/agent-skill-dream');
  const signal = new AbortController().signal;
  await announce(state, '2026-12-29', signal);
  state.ProfilesDoc.pendingSkillNotice = 2;
  await announce(state, '2026-12-29', signal);
  await announce(state, '2026-12-30', signal);
  assert.deepEqual(
    notices.map((n) => n.skill_suggestions),
    [1, 2],
  );
});

test('los criterios incumplidos alimentan la revisión sin sumar éxitos ni dudas como correcciones', async (t) => {
  const { entries, data, tick, writes, calls } = setup(t);
  const evidence = { key: 'prueba', version: 1, profile: 'p', runs: [], sessions: ['s1'], status: 'approved' };
  data.skill_history = [evidence];
  data.skill_links = [{ ...evidence, id: 'abc', approved_at: 1, content: 'Versión anterior' }];
  data.procedures = [];
  for (const [i, verdict] of ['no cumple', 'no comprobable', 'cumple', 'no cumple'].entries()) {
    entries.s1.push({ id: i + 3, kind: 'pi.assistant', model: [{ timestamp: i + 3, role: 'assistant',
      content: [{ type: 'text', text: 'Informe' }], assessments: [{ skill: 'abc', verdict, checks: [verdict] }] }] });
  }
  await tick();
  assert.equal(writes[0].evidence.corrections.length, 2);
  assert.match(JSON.stringify(calls), /criterio incumplido.*no cumple/);
});

test('combina un fallo durante la ejecución con un criterio incumplido sin copiar la salida de la herramienta', async (t) => {
  const { entries, data, tick, writes, calls } = setup(t);
  const evidence = { key: 'prueba', version: 1, profile: 'p', runs: ['chat:s1:2'], sessions: ['s1'], status: 'approved' };
  data.skill_history = [evidence];
  data.skill_links = [{ ...evidence, id: 'abc', approved_at: 1, baseline: null, content: 'Anterior' }];
  data.procedures = [];
  const add = (id, role, extra) => entries.s1.push({
    id, kind: 'pi.' + role, model: [{ role, timestamp: id, content: [], ...extra }],
  });
  const error = { toolName: 'fs_read', isError: true, content: [{ type: 'text', text: 'detalle privado' }] };
  add(3, 'tool-result', error);
  add(4, 'assistant', { content: [{ id: 'a', name: 'skills_read', arguments: { skill_id: 'abc' } }] });
  add(5, 'tool-result', { toolName: 'skills_read', toolCallId: 'a' });
  add(6, 'tool-result', error);
  add(7, 'assistant', { outcome: 'fallo', content: [{ type: 'text', text: 'Informe' }],
    assessments: [{ skill: 'abc', verdict: 'no cumple' }] });
  add(8, 'tool-result', error);
  await tick();
  assert.equal(writes[0].evidence.corrections.length, 2);
  assert.match(JSON.stringify(calls), /fallo de herramienta.*fs_read.*criterio incumplido/);
  assert.equal(writes[0].evidence.baseline, undefined);
  assert.doesNotMatch(JSON.stringify(calls), /detalle privado/);
});

test('dos correcciones de una habilidad manual proponen revisar únicamente la versión usada', async (t) => {
  const { state, entries, data, profile, tick, writes } = setup(t);
  const id = 'b'.repeat(24);
  const hash = 'd'.repeat(64);
  data.procedures = [];
  state.SkillUsageDoc = { sessions: { s1: true }, stats: { [id + ':1:' + hash]: { uses: 1 } } };
  const bridge = shared.deps.bridge;
  const review = { hash, editable: true, skill: { name: 'cierre' }, versions: [{ number: 2, approved_at: 1 }] };
  shared.deps.bridge = async (method, params) => method === 'agent_skill_review'
    ? { review: params.portable ? { hash, portable_body: 'Lee los importes.' } : review }
    : bridge(method, params);
  entries.s1.push(
    { id: 3, kind: 'pi.assistant', model: [{ timestamp: 3, content: [{ id: 'a', name: 'skills_read', arguments: { skill_id: id } }] }] },
    { id: 4, kind: 'pi.tool-result', model: [{ timestamp: 4, toolName: 'skills_read', toolCallId: 'a' }] },
    { id: 5, kind: 'pi.assistant', model: [{ timestamp: 5, outcome: 'exito', skillUses: [{ id, hash, number: 1 }] }] },
    ...['Nunca omitas la fecha', 'En vez de azul usa verde'].map((content, i) => ({
      id: 6 + i, kind: 'pi.user', model: [{ timestamp: 6 + i, role: 'user', content }],
    })),
  );
  const collect = () => require('../electron/agent-skill-evidence').collect(state, profile, data, new AbortController().signal);
  assert.deepEqual(await collect(), []);
  review.versions[0].number = 1;
  await tick();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].evidence.corrections.length, 2);
  assert.deepEqual(writes[0].evidence.runs, ['usage:s1:5']);
});

test('un borrador rechazado no vuelve a consumir tokens con la misma evidencia', async (t) => {
  const { state, tick, calls, writes } = setup(t);
  const complete = state.models.completeSimple;
  state.models.completeSimple = async (...args) => {
    const response = await complete(...args);
    response.content[0].text = 'TODO';
    return response;
  };
  await tick();
  await dreamTick(state, new Date(2026, 11, 30, 4).getTime());
  assert.equal(calls.length, 1);
  assert.deepEqual(writes, []);
  state.TasksDoc.tasks.s3.runs.push({ ...state.TasksDoc.tasks.s3.runs[0], id: 'r4' });
  await dreamTick(state, new Date(2026, 11, 31, 4).getTime());
  assert.equal(calls.length, 2);
});

test('dos pruebas del flujo del perfil aportan pasos y criterio, sin copiar la muestra', async (t) => {
  const { profile, state, data, tick, writes, calls } = setup(t);
  data.procedures = [];
  profile.workflow_template = {
    version: 2,
    title: 'Cierre del padrón',
    steps: ['Comparar los totales'],
    dependencies: [],
    sample: 'Ejemplo local',
    criterion: 'Saldo igual a cero',
  };
  for (const task of Object.values(state.TasksDoc.tasks))
    task.procedure_trial = { id: 'portable-workflow:p', version: task.id === 's3' ? 1 : 2 };
  await tick();
  assert.equal(writes[0].evidence.procedure, 'portable-workflow:p');
  assert.equal(writes[0].evidence.frequency, 2);
  assert.match(JSON.stringify(calls), /Comparar los totales.*Saldo igual a cero/);
  assert.doesNotMatch(JSON.stringify(calls), /Ejemplo local/);
});
