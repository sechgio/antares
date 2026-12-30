'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  delivery,
  isQuiet,
  localTime,
  next,
  normalizeSettings,
  parseOutput,
  reserveTurn,
  routineBrief,
  routineFailure,
} = require('../electron/agent-proactive');
const { proactivePass, runCheckin } = require('../electron/agent-proactive-runner');
const { makeTempDir, redirectUserData } = require('./helpers/harness');

const at = (hour) => localTime(Date.UTC(2026, 11, 2, hour + 5), 'America/Lima');
const bot = (id, level, options = {}) => ({
  profileId: id,
  sessionId: 'chat-' + id,
  settings: normalizeSettings({ level, ...options }),
  since: at(0).at,
  summary: [],
});

test('perfiles existentes apagados, ligero solo con resumen y revisiones a partir de 3 horas', () => {
  const available = [bot('a', 'off'), bot('b', 'light')];
  available[0].summary.push('Una novedad');
  assert.equal(next({}, at(8), 0, available), null);
  assert.equal(next({}, at(2), 0, [bot('c', 'active')]), null);
  assert.equal(next({}, at(3), 300, [bot('c', 'active')]).kind, 'checkin');
  assert.equal(next({}, at(3), 301, [bot('c', 'active')]), null);
  assert.equal(next({}, at(6), 301, [bot('c', 'active')]).kind, 'checkin');
  assert.equal(next({}, at(1), 0, [bot('c', 'active', { checkin_minutes: 60 })]).kind, 'checkin');
  assert.equal(normalizeSettings().level, 'off');
  assert.equal(normalizeSettings(undefined, 'light').level, 'light');
});

test('tres Bots comparten cuatro turnos y ceden turno al Bot que lleva más tiempo sin revisar', () => {
  const available = ['a', 'b', 'c'].map((id) => bot(id, 'active', { checkin_minutes: 1 }));
  const now = at(9);
  let state = {};
  const order = [];
  for (let i = 0; i < 4; i++) {
    const pass = { ...now, at: now.at + i * 60_000 };
    const decision = next(state, pass, 0, available);
    order.push(decision.target.profileId);
    state = reserveTurn(state, pass, decision.target.profileId);
  }
  assert.deepEqual(order, ['a', 'b', 'c', 'a']);
  assert.equal(next(state, at(20), 0, available), null);
  assert.equal(reserveTurn(state, at(20), 'c'), null);
  assert.equal(reserveTurn({ day: now.day }, now, 'a').turns, 1);
  assert.equal(next(state, at(33), 0, available).kind, 'checkin');
  assert.equal(reserveTurn(state, at(33), 'c').turns, 1);
  assert.equal(state.turns, 4);
});

test('el resumen espera al usuario, respeta el silencio y se entrega una vez por conversación', () => {
  const target = bot('a', 'light');
  target.summary.push('Primera novedad', 'Segunda novedad');
  assert.equal(isQuiet(target.settings, '22:00'), true);
  assert.equal(isQuiet(target.settings, '00:00'), true);
  assert.equal(isQuiet(target.settings, '07:00'), false);
  assert.deepEqual(at(7), { at: Date.UTC(2026, 11, 2, 12), day: '2026-12-02', time: '07:00' });
  assert.equal(next({}, at(6), 0, [target]), null);
  assert.equal(next({}, at(7), 301, [target]), null);
  assert.deepEqual(next({}, at(8), 0, [target]), { kind: 'brief', target });
  assert.equal(next({}, at(8), 0, [{ ...target, briefPending: true }]), null);
  assert.equal(next({ briefs: { [target.sessionId]: at(7).day } }, at(8), 0, [target]), null);
});

test('silencio: preguntas y recordatorios pasan, novedades e Ideas esperan al resumen', () => {
  const { settings } = bot('a', 'active');
  for (const kind of ['needs_input', 'reminder']) {
    assert.equal(delivery(settings, '23:30', { kind }), 'immediate');
  }
  for (const kind of ['update', 'ideas', 'failure']) {
    assert.equal(delivery(settings, '23:30', { kind }), 'brief');
    assert.equal(delivery(settings, '08:00', { kind }), 'immediate');
  }
  assert.equal(delivery(settings, '08:00', { kind: 'nothing' }), null);
  assert.equal(delivery({ ...settings, level: 'off' }, '08:00', { kind: 'update' }), null);
});

test('solo una alerta por racha hasta que la rutina vuelve a entregar', () => {
  const first = { at: 10, status: 'failed' };
  const second = { at: 20, status: 'failed' };
  const recovered = { at: 30, status: 'delivered' };
  const later = { at: 40, status: 'blocked' };
  assert.equal(routineFailure([first]), first);
  assert.equal(routineFailure([first, second], first.at), null);
  assert.equal(routineFailure([first, second, recovered], first.at), null);
  assert.equal(routineFailure([first, second, recovered, later], first.at), later);
});

test('una rutina explícita en la ventana del resumen reemplaza al ciclo proactivo al entregar', () => {
  const now = at(7);
  const routine = {
    id: 'r',
    content: 'Prepara el resumen matutino de informes',
    interval_ms: 86_400_000,
    due_at: now.at,
    status: 'pending',
  };
  const match = (task, briefAt = '07:00') => routineBrief([task], now, briefAt, 'America/Lima');
  assert.deepEqual(match(routine), { pending: true });
  assert.deepEqual(match(routine, '08:00'), { pending: false });
  assert.deepEqual(match({ ...routine, content: 'Verifica los informes' }), { pending: false });
  assert.deepEqual(match({ ...routine, status: 'blocked' }), { pending: false });
  assert.deepEqual(
    match({ ...routine, due_at: at(31).at, runs: [{ status: 'delivered', due_at: now.at, at: now.at + 4000 }] }),
    { id: 'r' },
  );
});

test('las marcas son exclusivas, NOTHING es exacto y hay como máximo tres Ideas distintas', () => {
  assert.deepEqual(parseOutput('NOTHING'), { kind: 'nothing' });
  assert.equal(parseOutput(' NOTHING '), null);
  assert.deepEqual(parseOutput('UPDATE: Hay un informe nuevo'), { kind: 'update', text: 'Hay un informe nuevo' });
  assert.deepEqual(parseOutput('NECESITA ENTRADA: ¿Cuál es el plazo?'), {
    kind: 'needs_input',
    text: '¿Cuál es el plazo?',
  });
  assert.deepEqual(parseOutput('IDEA: A\nIDEA: A\nIDEA: B\nIDEA: C\nIDEA: D'), {
    kind: 'ideas',
    ideas: ['A', 'B', 'C'],
  });
  for (const mixed of [
    'NOTHING\nUPDATE: X',
    'UPDATE: X\nNECESITA ENTRADA: Y',
    'IDEA: X\nUPDATE: Y',
    'UPDATE:',
    'UPDATE: X\rY',
  ]) {
    assert.equal(parseOutput(mixed), null);
  }
});

test('sin señales nuevas no se llama al modelo; un plazo que vence sí cuenta como cambio', async () => {
  const { fauxProvider, fauxAssistantMessage } = await import('@earendil-works/pi-ai');
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const path = require('node:path');
  const dir = makeTempDir('antares-proactive-');
  const data = redirectUserData(dir);
  const runtime = require('../electron/agent-runtime');
  const scheduler = require('../electron/agent-tasks');
  const { shared, ctx } = require('../electron/agent-shared');
  const faux = fauxProvider();
  const usage = [];
  const notifications = [];
  const previousNotify = shared.notify;
  const previousTimezone = process.env.TZ;
  const provider = { provider: 'faux', model: 'faux-1' };
  const reply = (context) => {
    assert.equal(context.tools?.length ?? 0, 0);
    assert.match(JSON.stringify(context), /⟦Antares⟧/);
    assert.match(JSON.stringify(context.messages), /estado_local/);
    return fauxAssistantMessage('NOTHING');
  };
  try {
    process.env.TZ = 'America/Lima';
    runtime._internal._providerOverrides.set('faux', faux.provider);
    const open = async () =>
      runtime.open({
        dir,
        storage: await openNodeSqliteStorage(path.join(dir, 'agent.sqlite')),
        skipImport: true,
        bridge: async (method, params) => {
          if (method === 'agent_internal_profile_usage_record') usage.push(params.usage);
          if (method === 'agent_internal_profile_usage') return { tokens: 0 };
          if (method === 'agent_internal_tools') return { tools: [] };
          if (method === 'agent_internal_memory_capture_input') return { since_ts: Date.now() };
          return {};
        },
      });
    let state = await open();
    await scheduler.stop();
    const base = {
      name: 'Bot de prueba',
      instructions: 'Verifica novedades',
      daily_tokens: 5000,
    };
    const { profile } = await runtime.handlers.agent_profile_save(base);
    assert.equal(profile.proactive.level, 'light');
    const { session } = await runtime.handlers.agent_session_create({ ...provider, profile_id: profile.id });
    shared.notify = (...event) => notifications.push(event);
    const start = localTime(Date.now(), 'America/Lima');
    const midnight = Date.parse(start.day + 'T00:00:00-05:00') + 86_400_000;
    const pass = (hour, minutes = 0, idle = 0) => proactivePass(state, midnight + (hour * 60 + minutes) * 60_000, idle);
    const list = () => runtime.handlers.agent_tasks_list({ session_id: session.id });
    const settings = (proactive) => runtime.handlers.agent_profile_save({ ...base, id: profile.id, proactive });
    await settings({ level: 'off' });
    await pass(8);
    assert.equal(usage.length, 0);
    await settings({ level: 'active', checkin_minutes: 1 });
    await pass(8);
    await pass(8, 1);
    assert.equal(usage.length, 0);
    const tasks = await list();
    assert.deepEqual(tasks.tasks, []);
    assert.equal(tasks.notices, undefined);
    assert.equal(tasks.ideas, undefined);
    assert.deepEqual((await runtime.handlers.agent_messages_list({ session_id: session.id })).messages, []);
    assert.deepEqual(notifications, []);

    let claimed = 0;
    const options = {
      now: at(8).at,
      claimTurn: () => {
        claimed++;
        return true;
      },
    };
    const input = { profile, session, signals: [] };
    assert.deepEqual(await runCheckin(state, input, options), { kind: 'nothing' });
    assert.equal(claimed, 0);
    const full = Array.from({ length: 8 }, () => 'a'.repeat(490));
    assert.equal(
      await runCheckin(state, { ...input, profile: { ...profile, daily_tokens: 1000 }, signals: full }, options),
      null,
    );
    assert.equal(claimed, 0);
    let remembered;
    faux.setResponses([reply]);
    const fresh = { ...input, signals: ['Por verificar: Revisar acta'] };
    const remember = (print) => {
      remembered = print;
    };
    assert.deepEqual(await runCheckin(state, fresh, { ...options, remember }), { kind: 'nothing' });
    assert.equal(claimed, 1);
    assert.equal(usage.length, 1);
    assert.ok((await state.harness.snapshot(state.ProfilesDoc)).usage[profile.id].tokens > 0);
    assert.deepEqual(await runCheckin(state, { ...fresh, seen: remembered }, options), { kind: 'nothing' });
    assert.equal(claimed, 1);
    assert.deepEqual(notifications, []);
    usage.length = 0;

    await settings({ level: 'active', checkin_minutes: 1, brief_at: '07:00' });
    await runtime.handlers.agent_settings_set({ proactive_daily_turns: 4 });
    const taskAt = midnight + 22 * 60 * 60_000;
    await state.harness.commit(async (tx) => {
      (await tx.doc(state.TasksDoc)).tasks.evidence = {
        id: 'evidence',
        session_id: session.id,
        status: 'to_verify',
        content: 'Revisar informe de abril',
        due_at: taskAt,
        interval_ms: 0,
        created_at: taskAt,
        updated_at: taskAt,
      };
      (await tx.doc(state.TasksDoc)).tasks.deadline = {
        id: 'deadline',
        session_id: session.id,
        status: 'pending',
        content: 'Enviar el acta firmada',
        due_at: taskAt + 90_000,
        interval_ms: 0,
        created_at: taskAt,
        updated_at: taskAt,
      };
    }, ctx());
    faux.setResponses([
      fauxAssistantMessage('UPDATE: El informe está pendiente de revisión'),
      fauxAssistantMessage('NECESITA ENTRADA: ¿Qué fecha corresponde al informe?'),
    ]);
    await pass(22, 1);
    assert.equal((await list()).notices, undefined);
    assert.deepEqual(notifications, []);
    await pass(22, 2);
    const parked = (await list()).tasks.find((task) => task.status === 'needs_input');
    assert.equal(parked.question, '¿Qué fecha corresponde al informe?');
    assert.equal(parked.claim_id, undefined);
    assert.equal(parked.current_request_id, undefined);
    assert.equal(notifications.filter(([, event]) => event.attention).length, 1);
    assert.equal(usage.length, 2);
    await pass(22, 3);
    assert.equal(usage.length, 2);
    assert.equal((await state.harness.snapshot(state.TasksDoc, ctx())).proactive.turns, 2);

    await runtime.shutdown();
    state = await open();
    await scheduler.stop();
    assert.equal((await runtime.handlers.agent_settings_get()).proactive_daily_turns, 4);
    assert.equal((await state.harness.snapshot(state.TasksDoc, ctx())).proactive.turns, 2);
    assert.equal((await list()).tasks.find((task) => task.id === parked.id).status, 'needs_input');
    await settings({ level: 'light' });
    await pass(31, 1, 301);
    assert.equal((await list()).notices, undefined);
    await pass(31, 2);
    await pass(31, 3);
    const notices = (await list()).notices;
    assert.equal(notices.length, 1);
    assert.equal(notices[0].kind, 'brief');
    assert.match(notices[0].text, /pendiente de revisión/);
    assert.match(notices[0].text, /Por verificar/);
    assert.match(notices[0].text, /Espera tu decisión/);
    await settings({ level: 'active' });
    await pass(31, 30);
    assert.equal(usage.length, 2);
    await state.harness.commit(async (tx) => {
      (await tx.doc(state.TasksDoc)).tasks.annex = {
        id: 'annex',
        session_id: session.id,
        status: 'to_verify',
        content: 'Confirmar los anexos',
        due_at: taskAt,
        interval_ms: 0,
        created_at: taskAt,
        updated_at: taskAt,
      };
    }, ctx());
    faux.setResponses([fauxAssistantMessage('IDEA: Preparar una lista de anexos\nIDEA: Revisar la fecha del informe')]);
    await pass(32);
    const ideas = (await list()).ideas;
    assert.equal(ideas.length, 2);
    const [accepted, dismissed] = ideas;
    const accept = () => runtime.handlers.agent_tasks_run({ id: accepted.id, idea: true });
    assert.equal((await accept()).scheduled.status, 'pending');
    assert.equal((await accept()).scheduled.id, accepted.id);
    const dismiss = () => runtime.handlers.agent_tasks_cancel({ id: dismissed.id, idea: true });
    assert.equal((await dismiss()).cancelled, true);
    assert.equal((await dismiss()).cancelled, true);
    assert.equal((await list()).ideas, undefined);
    assert.equal((await list()).tasks.filter((task) => task.id === accepted.id).length, 1);
    assert.equal(
      (await list()).tasks.some((task) => task.id === dismissed.id),
      false,
    );
    await state.harness.commit(async (tx) => {
      const task = (await tx.doc(state.TasksDoc)).tasks[accepted.id];
      task.status = 'needs_input';
      task.question = '¿Qué anexos debo incluir?';
    }, ctx());
    assert.equal((await list()).ideas, undefined);
    assert.equal((await list()).tasks.find((task) => task.id === accepted.id).question, '¿Qué anexos debo incluir?');
  } finally {
    await runtime.shutdown();
    runtime._internal._providerOverrides.delete('faux');
    shared.notify = previousNotify;
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
    data.restore();
  }
});
