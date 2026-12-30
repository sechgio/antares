'use strict';

const assert = require('node:assert/strict');
const { EventEmitter, on } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtime = require('../electron/agent-runtime');
const { bridge, conversation, ctx, savePlan, sessions, shared } = require('../electron/agent-shared');
const tasks = require('../electron/agent-tasks');
const { collectDelegations } = require('../electron/agent-delegation-delivery');
const { assertNativeInput } = require('../electron/ipc-native-input');
const { methods } = require('../shared/ipc-method-catalog.json');

const source = 'C:\\synthetic\\muestra.pdf';
const finding = 'Faltan la fecha (pág. 1) y la firma (pág. 2).';
const draft = 'Borrador: solicita la fecha de la página 1 y la firma de la página 2.';
const pdf = {
  kind: 'pdf',
  pages: 2,
  content: [
    { page: 1, text: 'Fecha: ____' },
    { page: 2, text: 'Firma: ____' },
  ],
};
const history = 'Historial sintético ajeno al encargo. '.repeat(48);
const plan = {
  goal: 'Revisar un PDF y redactar la solicitud',
  steps: [
    { id: 'review', title: 'Revisa los campos del PDF', status: 'pending' },
    { id: 'draft', title: 'Redacta el borrador', status: 'pending', dependencies: ['review'] },
    { id: 'cancel', title: 'Trabajo para cancelar', status: 'pending' },
    { id: 'question', title: 'Pregunta qué fecha usar', status: 'pending' },
    { id: 'uncertain', title: 'Inicio incierto', status: 'pending' },
    { id: 'stale', title: 'Revisa la versión vigente', status: 'pending' },
  ],
};

const lastInput = (context) => {
  const input = context.messages.findLast((item) => item.role === 'user')?.content;
  return typeof input === 'string'
    ? input
    : (input || [])
        .filter((block) => block.type === 'text')
        .map(({ text }) => text)
        .join('\n');
};
const used = (context, name) =>
  context.messages
    .slice(context.messages.findLastIndex((item) => item.role === 'user') + 1)
    .some((item) => item.role === 'toolResult' && item.toolName === name);

async function main() {
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const work = require('../electron/agent-work');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-visible-handoff-'));
  const sqlite = path.join(dir, 'agent.sqlite');
  const grants = new Set();
  const opens = [];
  const models = [];
  const notifications = [];
  const changes = new EventEmitter();
  const faux = fauxProvider({ models: [{ id: 'faux-1' }] });
  const stream = faux.provider.streamSimple;
  let revokeOnOpen = false;
  faux.provider.streamSimple = (model, context, options) => {
    const started = performance.now();
    const request = { input: lastInput(context), delegated: options.delegated === true, ms: 0 };
    models.push(request);
    const result = stream(model, context, options);
    void result.result().then(() => {
      request.ms = performance.now() - started;
    });
    return result;
  };
  const tool = (name, args) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' });
  const respond = (context) => {
    const input = lastInput(context);
    if (input.startsWith('Revisa los campos del PDF')) {
      if (!used(context, 'file_read')) return tool('file_read', { path: '1' });
      assert.match(JSON.stringify(context.messages), /Fecha: ____.*Firma: ____/);
      if (!used(context, 'task_report')) return tool('task_report', { status: 'done' });
      return fauxAssistantMessage(finding);
    }
    if (input.startsWith('Redacta el borrador')) {
      assert(input.includes(finding));
      if (!used(context, 'task_report')) return tool('task_report', { status: 'done' });
      return fauxAssistantMessage(draft);
    }
    if (input.startsWith('Revisa la versión vigente')) {
      if (!used(context, 'task_report')) return tool('task_report', { status: 'done' });
      return fauxAssistantMessage('Verifiqué la versión anterior.');
    }
    if (input.startsWith('Pregunta qué fecha usar')) {
      if (!used(context, 'task_report'))
        return tool('task_report', { status: 'needs_input', detail: '¿Qué fecha uso?' });
      return fauxAssistantMessage('Espero la fecha.');
    }
    if (input.startsWith('Usa el 4 de diciembre')) {
      if (
        !context.messages.some(
          (m) =>
            m.role === 'toolResult' &&
            m.toolName === 'task_report' &&
            m.content.some((block) => block.type === 'text' && block.text.includes('"kind":"done"')),
        )
      )
        return tool('task_report', { status: 'done' });
      return fauxAssistantMessage('Fecha registrada: 4 de diciembre.');
    }
    if (input.startsWith('Consulta @bot:') || input.startsWith('@bot:')) {
      if (!used(context, 'agent_delegate')) return tool('agent_delegate', { agent: 'Revisor', task: 'No ejecutar', done_when: 'Revisión documentada' });
      return fauxAssistantMessage('Puedo contarte qué revisa ese Bot.');
    }
    if (input.startsWith('Línea base: revisa')) {
      if (!used(context, 'file_read')) return tool('file_read', { path: source });
      assert.match(JSON.stringify(context.messages), /Fecha: ____.*Firma: ____/);
      return fauxAssistantMessage(finding);
    }
    if (input.startsWith('Línea base: redacta')) return fauxAssistantMessage(draft);
    return fauxAssistantMessage('Mensaje de prueba.');
  };
  faux.setResponses(Array.from({ length: 50 }, () => respond));
  runtime._internal._providerOverrides.set('faux', faux.provider);
  const backend = async (method, params) => {
    if (method === 'agent_internal_approval_ensure' && ['agent_delegate', 'task_report'].includes(params.method)) {
      return require('./helpers/manual-approval')(params);
    }
    if (method === 'agent_internal_tools')
      return {
        tools: [
          {
            name: 'file_read',
            kind: 'backend',
            module: 'documents',
            gated: false,
            replay_safe: true,
            inputSchema: require('./helpers/agent-tool-schema').backendSchema('file_read'),
          },
        ],
      };
    if (method === 'agent_internal_grants_check') {
      if (!grants.has(params.session_id) || params.path !== source) throw new Error('No autorizado');
      return { granted: true, path: source, size: 123, mtime_ns: 1 };
    }
    if (method === 'agent_internal_dispatch') {
      assert.equal(params.name, 'file_read');
      await bridge('agent_internal_grants_check', { session_id: params.session_id, path: params.params.path });
      opens.push(params.session_id);
      if (revokeOnOpen) grants.delete(params.session_id);
      return { result: JSON.stringify(pdf) };
    }
    if (method === 'agent_internal_provider')
      return { style: 'openai_chat', base_url: 'http://unused', api_key: 'test' };
    if (method === 'agent_internal_effects') return { dispatches: [] };
    if (method === 'agent_internal_approvals_pending') return { approvals: [] };
    if (method === 'agent_internal_mentions') return { modules: [], unknown: [], ambiguous: [], context: '' };
    if (method === 'agent_internal_artifacts') return { artifacts: [], questions: [], context: {} };
    if (method === 'agent_internal_activity') return { attention: {} };
    if (method === 'agent_internal_memory_capture_input') return {};
    if (method === 'agent_internal_memory_context') return { context: '' };
    throw new Error(`Puente inesperado: ${method}`);
  };
  const open = async () => {
    await runtime.open({
      dir,
      storage: await openNodeSqliteStorage(sqlite),
      bridge: backend,
      skipImport: true,
    });
    shared.notify = (method, params) => {
      notifications.push({ method, ...params });
      changes.emit('changed', params.session_id);
    };
    await tasks.stop();
  };
  const session = async (profile) =>
    (
      await runtime.handlers.agent_session_create({
        provider: 'faux',
        model: 'faux-1',
        ...(profile ? { profile_id: profile.id } : {}),
      })
    ).session;
  const transcript = (id) => runtime.handlers.agent_messages_page({ session_id: id });
  const idle = async (id) => (await conversation(id)).waitForIdle(ctx());
  const send = async (id, content) => {
    await runtime.handlers.agent_message_send({ session_id: id, content });
    await idle(id);
  };
  const collect = () => collectDelegations(shared.state);
  const delegated = async (step) => Object.values(await sessions()).find((s) => s.delegation?.step_id === step);
  try {
    await open();
    const saveProfile = async (name, role) =>
      (await runtime.handlers.agent_profile_save({ name, role, instructions: name })).profile;
    const reviewer = await saveProfile('Revisor', 'reviewer');
    const writer = await saveProfile('Redactor', 'worker');
    const origin = await session();
    const reviewChat = await session(reviewer);
    const draftChat = await session(writer);
    await runtime.handlers.agent_tools_set({ session_id: origin.id, names: ['agent_delegate', 'file_read'] });
    for (const chat of [reviewChat, draftChat]) {
      assert(chat.profile);
      await runtime.handlers.agent_tools_set({ session_id: chat.id, names: ['file_read'] });
    }
    await send(origin.id, history);
    grants.add(reviewChat.id);
    const baselineStart = performance.now();
    const baselineIndex = models.length;
    await send(reviewChat.id, 'Línea base: revisa fecha y firma.');
    const baselineReview = await transcript(reviewChat.id);
    const copied = baselineReview.messages.findLast((m) => m.role === 'assistant').content;
    assert.equal(copied, finding);
    await send(draftChat.id, `Línea base: redacta con este informe.\n${copied}`);
    const baselineDraft = await transcript(draftChat.id);
    assert.equal(baselineDraft.messages.at(-1).content, draft);
    const baselineEnd = performance.now();
    const baselineModels = models.slice(baselineIndex);
    assert.deepEqual(opens, [reviewChat.id]);
    opens.length = 0;
    grants.delete(reviewChat.id);

    await savePlan(origin.id, plan);
    const handoff = (step_id, args) => {
      const params = { session_id: origin.id, step_id, ...args };
      assertNativeInput(methods.agent_handoff.inputSchema, params);
      return runtime.handlers.agent_handoff(params);
    };
    assert.throws(() => handoff('review', { action: 'assign', bot_id: reviewer.id }), /esquema/);
    const cards = async () => (await transcript(origin.id)).handoffs || [];
    const waitForResult = async (step) => {
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(), 15000);
      const events = on(changes, 'changed', { signal: controller.signal });
      try {
        let visible = await cards();
        while (!visible.some((card) => card.step_id === step && card.status === 'delivered')) {
          if ((await events.next()).value[0] === origin.id) visible = await cards();
        }
        return visible;
      } finally {
        clearTimeout(deadline);
        await events.return();
      }
    };
    const assign = (step, profile, extra) =>
      handoff(step, {
        action: 'assign',
        bot_id: profile.id,
        deliverable: 'Indica los campos obligatorios que faltan y las páginas.',
        ...extra,
      });
    const finish = async (step) => {
      await collect();
      await idle((await delegated(step)).id);
      await collect();
    };
    await send(origin.id, `Consulta @bot:${reviewer.id}: ¿qué tipos de informe revisa?`);
    await send(origin.id, `@bot:${reviewer.id}`);
    await send(origin.id, `@bot:${reviewer.id} ¿revisa informes de campo?`);
    const casualCalls = (await transcript(origin.id)).messages.flatMap(({ tool_calls }) => tool_calls || []);
    assert.equal(casualCalls.filter(({ name, status }) => name === 'agent_delegate' && status === 'denied').length, 3);
    assert.equal((await cards()).length, 0);
    assert(
      !Object.values(await sessions()).some((item) => item.delegation),
      'la mención casual tampoco crea una delegación antigua',
    );

    grants.add(origin.id);
    const review = () => assign('review', reviewer, { reference_session_id: reviewChat.id, references: [source] });
    await assert.rejects(review(), /perdió acceso/);
    assert.equal((await cards()).length, 0);
    grants.add(reviewChat.id);
    grants.add(draftChat.id);
    await assert.rejects(assign('draft', writer), /Completa primero/);
    const newIndex = models.length;
    tasks.start();
    const newStart = performance.now();
    await review();
    const reviewCards = await waitForResult('review');
    assert.deepEqual(opens, [reviewChat.id]);
    assert.equal(reviewCards.find((card) => card.step_id === 'review')?.result, finding);
    const reviewElapsed = performance.now() - newStart;
    await Promise.all([review(), review()]);
    await assert.rejects(assign('review', writer), /ya tiene un Bot/);
    await assert.rejects(assign('draft', writer), /perdió acceso/);
    const draftStarted = performance.now();
    await assign('draft', writer, { reference_session_id: draftChat.id, review: true });
    await waitForResult('draft');
    const visible = await transcript(origin.id);
    const newEnd = performance.now();
    await tasks.stop();
    const newModels = models.slice(newIndex);
    assert.equal(visible.handoffs.length, 2);
    assert.equal(visible.handoffs[1].result, draft);
    assert.equal(visible.handoffs[1].review, 'pending');
    assert.equal((await delegated('draft')).delegation.completion.requiresAction, true);
    assert.match(visible.handoffs[0].evidence, /file_read/);
    assert(visible.plan.steps.every(({ status }) => status === 'pending'));
    assert.equal(visible.messages.filter((m) => m.notice).length, 0);
    assert(newModels.every(({ delegated, input }) => delegated && !input.includes(history) && !input.includes(source)));
    assert.equal((await runtime.handlers.agent_rooms_list({ session_id: origin.id })).rooms.length, 0);
    const closing = [{ id: 'draft', status: 'done' }];
    assert(await require('../electron/agent-handoff').planConflict(origin.id, closing));
    await handoff('draft', { action: 'respond', confirm: true });
    assert.equal((await delegated('draft')).delegation.completion.outcome, 'succeeded');
    assert.equal(await require('../electron/agent-handoff').planConflict(origin.id, closing), '');

    await Promise.all([assign('question', reviewer), assign('question', reviewer)]);
    assert.equal((await cards()).filter((card) => card.step_id === 'question').length, 1);
    await finish('question');
    const question = (await cards()).find((card) => card.step_id === 'question');
    assert.equal(question.question, '¿Qué fecha uso?');
    const beforeReply = await delegated('question');
    const reply = () =>
      handoff('question', { action: 'respond', round: question.round, response: 'Usa el 4 de diciembre' });
    await Promise.all([reply(), reply()]);
    await finish('question');
    assert.equal((await delegated('question')).id, beforeReply.id);
    assert.equal(
      (await cards()).find((card) => card.step_id === 'question').result,
      'Fecha registrada: 4 de diciembre.',
    );

    await assign('cancel', reviewer);
    await handoff('cancel', { action: 'cancel' });
    await handoff('cancel', { action: 'cancel' });
    await collect();
    assert.equal((await cards()).find((card) => card.step_id === 'cancel').started, false);
    assert(!models.some(({ input }) => input.includes('Trabajo para cancelar')));

    await assign('uncertain', reviewer);
    const uncertain = await delegated('uncertain');
    await shared.state.harness.commit(async (tx) => {
      (await tx.doc(shared.state.SessionsDoc)).sessions[uncertain.id].delegation.handoff.admitting = true;
    }, ctx());
    await runtime.handlers.agent_profile_save({ ...reviewer, name: 'Revisor renombrado' });
    const count = models.length;
    await runtime.shutdown();
    await open();
    await review();
    await collect();
    assert.equal(models.length, count);
    const restored = await cards();
    assert.equal(restored.filter((card) => card.result === finding).length, 1);
    assert.equal(restored.find((card) => card.step_id === 'review').bot, 'Revisor renombrado');
    assert.match(restored.find((card) => card.step_id === 'uncertain').problem, /incierto/);

    grants.delete(reviewChat.id);
    const revoked = (await cards()).find((card) => card.step_id === 'review');
    assert(!revoked.result && !revoked.evidence && !JSON.stringify(revoked).includes(source));
    assert(await require('../electron/agent-handoff').planConflict(origin.id, [{ id: 'review', status: 'done' }]));
    grants.add(reviewChat.id);
    const item = (
      await work.act('work_item', { action: 'add', title: 'Expediente', done_means: 'Validar la fecha' }, origin.id)
    ).item;
    await assign('stale', reviewer);
    await collect();
    await idle((await delegated('stale')).id);
    await work.act(
      'work_item',
      { action: 'set', id: item.id, expected_version: item.version, decisions: 'Cambió la fecha' },
      origin.id,
    );
    await collect();
    assert.match((await cards()).find((card) => card.step_id === 'stale').problem, /expediente cambió/i);

    await savePlan(origin.id, {
      ...plan,
      steps: [...plan.steps, { id: 'revoke', status: 'pending', title: 'Revisa los campos del PDF otra vez' }],
    });
    await assign('revoke', reviewer, { reference_session_id: reviewChat.id, references: [source] });
    revokeOnOpen = true;
    await finish('revoke');
    const afterOpen = (await cards()).find((card) => card.step_id === 'revoke');
    assert(!afterOpen.result && !afterOpen.evidence && /perdió acceso/.test(afterOpen.problem));

    const measure = (requests, elapsed, manual, visibleNotifications, transferred) => {
      const modelMs = requests.reduce((total, request) => total + request.ms, 0);
      const inputChars = [...new Set(requests.map(({ input }) => input))].reduce(
        (total, input) => total + input.length,
        0,
      );
      return {
        manual,
        visibleNotifications,
        transferTokensApprox: Math.ceil(transferred.length / 4),
        briefTokensApprox: Math.ceil(inputChars / 4),
        modelCalls: requests.length,
        totalMs: Math.round(elapsed),
        modelMs: Math.round(modelMs),
        localMs: Math.round(elapsed - modelMs),
      };
    };
    console.log(
      JSON.stringify(
        {
          baseline: measure(
            baselineModels,
            baselineEnd - baselineStart,
            4,
            [...baselineReview.messages, ...baselineDraft.messages].filter(({ notice }) => notice).length,
            copied,
          ),
          handoff: measure(
            newModels,
            reviewElapsed + newEnd - draftStarted,
            2,
            visible.messages.filter(({ notice }) => notice).length,
            finding,
          ),
        },
        null,
        2,
      ),
    );
    assert(notifications.some((event) => event.method === 'agent.changed' && event.session_id === origin.id));
  } finally {
    await runtime.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
