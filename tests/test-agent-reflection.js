'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { observeSkill } = require('../electron/agent-skill-result');
const { finishOutcome, observeTool } = require('../electron/agent-turn-outcome');
const { shared } = require('../electron/agent-shared');
const { schedule, abort } = require('../electron/agent-reflection');

function setup(t) {
  const original = { state: shared.state, deps: shared.deps };
  t.after(async () => {
    await abort();
    shared.convToSession.delete('conv');
    Object.assign(shared, original);
  });
  const input = 'Corrección, prefiero totales con dos decimales';
  const session = { id: 's', conversationId: 'conv', profile: { id: 'p' } };
  const profile = { id: 'p', memory_scope: 'own', internal_model: { provider: 'local', model: 'small' } };
  const items = [
    { kind: 'pi.user', id: 3, model: [{ role: 'user', timestamp: 30, content: input }] },
    {
      kind: 'pi.assistant',
      id: 2,
      model: [{ role: 'assistant', timestamp: 20, content: 'Total 34', stopReason: 'stop' }],
    },
    { kind: 'pi.user', id: 1, model: [{ role: 'user', timestamp: 10, content: 'Suma las ventas' }] },
  ];
  const writes = [];
  const output = {
    goal: 'Sumar ventas',
    result: 'Se corrigió la precisión.',
    next_step: 'Aplicar los dos decimales',
    lesson: { kind: 'preference', title: 'Decimales', quote: input },
  };
  const calls = [];
  const state = {
    SessionsDoc: { sessions: { s: session } },
    ProfilesDoc: { profiles: { p: profile } },
    harness: { snapshot: async (doc) => doc, conversation: async () => ({ entries: async () => ({ items }) }) },
    models: {
      getModel: (provider, model) => ({ provider, model }),
      completeSimple: async (...args) => {
        calls.push(args);
        return { content: [{ type: 'text', text: JSON.stringify(output) }], stopReason: 'stop' };
      },
    },
  };
  shared.state = state;
  shared.deps = {
    chord: { BACKGROUND_CONTEXT: {} },
    bridge: async (name, payload) => {
      writes.push({ name, payload });
      return { saved: 1 };
    },
  };
  const budget = { used: 10, limit: 5000 };
  const registry = require('../electron/agent-tool-registry');
  t.mock.method(registry, 'unattendedBudget', async () => budget);
  const usage = t.mock.method(registry, 'recordProfileUsage', async () => {});
  t.mock.method(require('../electron/agent-provider-registry'), 'ensureProvider', async () => {});
  const job = { session, profile, turn_id: 'turn_1', inputTime: 30, input, answer: 'Total 34.00', calls: [] };
  return { state, job, writes, output, calls, budget, usage };
}

test('una corrección cita el mensaje real, usa el modelo interno y contabiliza una sola llamada', async (t) => {
  const { state, job, writes, calls, usage, output } = setup(t);
  await schedule(state, job);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][0], job.profile.internal_model);
  assert.match(JSON.stringify(calls[0][1]), /Suma las ventas.*Total 34/);
  assert.equal(usage.mock.callCount(), 1);
  assert.equal(writes[0].name, 'agent_internal_memory_capture');
  assert.equal(writes[0].payload.reflection.message_id, '3');
  assert.equal(writes[0].payload.reflection.lesson.quote, job.input);
  output.lesson.quote = 'Prefiero cinco decimales';
  await schedule(state, { ...job, turn_id: 'turn_2' });
  assert.equal(writes[1].payload.reflection.lesson, undefined);
});

test('solo los fallos y las acciones pendientes consumen presupuesto sin corrección', async (t) => {
  const { state, job, writes, calls, budget } = setup(t);
  Object.assign(job, {
    calls: [{ name: 'fs_read', failed: true, id: 'read' }],
    inputTime: 10,
    input: 'Suma las ventas',
  });
  for (const outcome of ['exito', 'fallo', 'requiere_accion']) await schedule(state, { ...job, outcome });
  assert.deepEqual(
    writes.map((w) => w.payload.reflection.outcome),
    ['fallo', 'requiere_accion'],
  );
  budget.limit = 11;
  await schedule(state, { ...job, outcome: 'fallo' });
  assert.equal(calls.length, 2);
  assert.equal(writes[2].payload.reflection.lesson, undefined);
});

test('el modo privado impide la lectura y cancela el guardado si cambia durante el análisis', async (t) => {
  const { state, job, writes, calls } = setup(t);
  await schedule(state, { ...job, session: { ...job.session, incognito: true } });
  await schedule(state, { ...job, profile: { ...job.profile, memory_scope: 'none' } });
  assert.equal(calls.length, 0);
  const original = state.models.completeSimple;
  state.models.completeSimple = async (...args) => {
    state.SessionsDoc.sessions.s = { ...job.session, incognito: true };
    return original(...args);
  };
  await schedule(state, job);
  assert.equal(calls.length, 1);
  assert.equal(writes.length, 0);
});

function finish(turn, text) {
  const answer = { stopReason: 'stop', content: [{ type: 'text', text }] };
  finishOutcome(turn, answer);
  return answer;
}

test('el cierre evalúa la sección completa de una habilidad paginada sin inventar verificaciones', () => {
  const turn = { usedTools: true, observed: true, doneMeans: 'Lista de 2' };
  const page = { file_path: 'SKILL.md', id: 'informe' };
  observeSkill(turn, { ...page, content: '## Cómo verificar el res', next_offset: 23 });
  observeSkill(turn, {
    ...page,
    content: 'ultado\n- Debe incluir «Total»\n- Tabla: Nombre | Total\n## Origen\nEjemplo',
    offset: 23,
  });
  const matching = finish(turn, '| Nombre | Total |\n|---|---|\n| A | 3 |');
  assert.deepEqual(matching.assessments, [{ skill: 'informe', checks: ['cumple', 'cumple'], verdict: 'cumple' }]);
  assert.equal(finish(turn, 'Total 3').assessments[0].verdict, 'no cumple');
  assert.equal(finish({ doneMeans: 'Lista de 2' }, '- uno\n- dos').assessments[0].verdict, 'cumple');
  assert.equal(finish({ doneMeans: 'El informe es convincente' }, 'Hecho').assessments[0].verdict, 'no comprobable');
});

test('el cierre usa el criterio actualizado del expediente y los archivos comprobados', () => {
  const turn = { fileChecks: new Map([['a', { verified: true, path: 'informe.pdf' }]]) };
  observeTool(
    turn,
    { name: 'work_item', kind: 'meta' },
    { action: 'set' },
    { item: { done_means: 'Entregar un PDF' } },
    false,
  );
  assert.equal(finish(turn, 'Guardado').assessments[0].verdict, 'cumple');
  turn.doneMeans = 'Entregar un CSV';
  assert.equal(finish(turn, 'Guardado').assessments[0].verdict, 'no cumple');
});
