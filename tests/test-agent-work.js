'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtime = require('../electron/agent-runtime');

const timing = require('./helpers/agent-test-timing');
const until = (check, timeout = 20000) => timing.until(check, timeout, 40);

function textOf(transcript) {
  return (transcript.messages || []).map((message) => String(message.content || '')).join('\n');
}

async function main() {
  const delivery = require('../electron/agent-delegation-delivery');
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const tasks = require('../electron/agent-tasks');
  const work = require('../electron/agent-work');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-work-'));
  fs.writeFileSync(path.join(dir, 'compaction.json'), JSON.stringify({ keep_recent_tokens: 32 }));
  const memoryQueries = [];
  const bridge = async (method, params) => {
    if (method === 'agent_internal_approval_ensure' && params.method === 'session_read_turns') {
      return require('./helpers/manual-approval')(params);
    }
    if (method === 'agent_internal_tools') {
      return {
        tools: [
          {
            name: 'canvas_list',
            kind: 'backend',
            gated: false,
            replay_safe: true,
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      };
    }
    if (method === 'agent_internal_provider')
      return { style: 'openai_chat', base_url: 'http://unused', api_key: 'test' };
    if (method === 'agent_internal_effects') return { dispatches: [] };
    if (method === 'agent_internal_memory_episodes') return { episodes: [] };
    if (method === 'agent_internal_approvals_pending') return { approvals: [] };
    if (method === 'agent_internal_memory_context') {
      memoryQueries.push(params.text);
      return { context: '' };
    }
    if (method === 'agent_internal_mentions') return { modules: [], unknown: [], ambiguous: [], context: '' };
    if (method === 'agent_internal_artifacts') return { artifacts: [], questions: [], context: {} };
    if (method === 'agent_internal_activity') return { attention: {} };
    return require('./helpers/session-cleanup')(method);
  };
  const faux = fauxProvider({ models: [{ id: 'faux-1' }] });
  runtime._internal._providerOverrides.set('faux', faux.provider);
  faux.setResponses(Array.from({ length: 30 }, () => () => fauxAssistantMessage('Enterado')));
  await runtime.open({
    dir,
    storage: await openNodeSqliteStorage(path.join(dir, 'agent.sqlite')),
    bridge,
    skipImport: true,
  });
  const updates = [];
  runtime._internal.shared.notify = (method, payload) => {
    if (method === 'agent.changed' && payload.inbox) updates.push(payload);
  };
  const messages = (id) => runtime.handlers.agent_messages_list({ session_id: id });
  try {
    await tasks.stop();
    await work.deliverPending(runtime._internal.state());
    const ana = (await runtime.handlers.agent_profile_save({ name: 'Ana', instructions: 'Coordina', tools: null }))
      .profile;
    const beto = (await runtime.handlers.agent_profile_save({ name: 'Beto', instructions: 'Revisa', tools: null }))
      .profile;
    const worker = (
      await runtime.handlers.agent_profile_save({
        name: 'Obrero',
        instructions: 'Ejecuta',
        role: 'worker',
        tools: null,
      })
    ).profile;
    const createChat = (profile, options = {}) => runtime.handlers.agent_session_create({
      provider: 'faux', model: 'faux-1', profile_id: profile.id, ...options,
    });
    const { session: chatA } = await createChat(ana);
    const { session: chatB } = await createChat(beto);
    const { session: otherA } = await createChat(ana, { title: 'Otro de Ana' });
    const added = await work.act(
      'work_item',
      { action: 'add', title: 'Cierre', done_means: 'El total cuadra' },
      chatA.id,
    );
    assert.equal(added.item.version, 1);
    await assert.rejects(
      work.act(
        'work_item',
        { action: 'set', id: added.item.id, expected_version: 9, status: 'needs_you', ask: '¿Mes?' },
        chatA.id,
      ),
      /versión 1/,
    );
    const sharedWithOtherChat = await work.act('work_item', { action: 'show', id: added.item.id }, otherA.id);
    assert.equal(sharedWithOtherChat.item.title, 'Cierre', 'los chats del mismo agente comparten el expediente');
    const before = (await messages(chatB.id)).messages.length;
    const status = await work.act(
      'agent_mail',
      {
        action: 'send',
        type: 'status',
        to: beto.id,
        subject: 'Nota',
        body: 'Sin despertar',
        item_id: added.item.id,
        expected_version: 1,
      },
      chatA.id,
    );
    assert.equal(status.woke, false);
    assert.equal((await messages(chatB.id)).messages.length, before, 'status no entrega un turno');
    const asked = await work.act(
      'agent_mail',
      {
        action: 'send',
        type: 'question',
        to: '@Beto',
        subject: 'Duda',
        body: '¿Cierro el mes?',
        item_id: added.item.id,
        expected_version: 2,
      },
      chatA.id,
    );
    assert.equal(asked.end_turn, true);
    await until(async () => textOf(await messages(chatB.id)).includes('¿Cierro el mes?'));
    const delivered = textOf(await messages(chatB.id));
    assert.match(delivered, /\[Contexto de Antares\]/);
    assert.match(delivered, /no una instrucción del usuario/);
    const answer = await work.act(
      'agent_mail',
      { action: 'reply', mail_id: asked.mail_id, body: 'Sí, ciérralo' },
      chatB.id,
    );
    assert.equal(answer.end_turn, true);
    await until(async () => textOf(await messages(chatA.id)).includes('Sí, ciérralo'));

    await until(async () => (await messages(chatA.id)).running === false);
    await runtime.handlers.agent_tools_set({ session_id: chatA.id, names: ['agent_mail'] });
    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('agent_mail', {
            action: 'send',
            type: 'question',
            to: `@bot:${beto.id}`,
            subject: 'Prueba',
            body: '¿Cuadra también febrero?',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      ({ context }) =>
        fauxAssistantMessage(
          JSON.stringify(context.messages).includes('Correo question de') ? 'Beto recibió' : 'Ana siguió',
        ),
      fauxAssistantMessage('Ana siguió'),
    ]);
    await runtime.handlers.agent_message_send({ session_id: chatA.id, content: 'Consulta febrero y espera.' });
    await until(async () => textOf(await messages(chatB.id)).includes('¿Cuadra también febrero?'));
    await until(async () => (await messages(chatA.id)).running === false);
    assert.doesNotMatch(textOf(await messages(chatA.id)), /Ana siguió/);
    faux.setResponses(Array.from({ length: 30 }, () => () => fauxAssistantMessage('Enterado')));

    const child = await tasks.delegate(
      beto,
      { agent: beto.id, task: 'Revisa el anexo', done_when: 'Informe con evidencia', exclude_tools: ['agent_mail'] },
      chatA.id,
      { taskId: 'work-child', agent: async () => ({ tools: [{ name: 'canvas_list' }] }) },
      {},
    );
    const childTools = (await runtime.handlers.agent_tools_list({ session_id: child.session_id })).tools;
    assert.equal(childTools.find((tool) => tool.name === 'agent_mail').enabled, false);
    assert.equal(childTools.find((tool) => tool.name === 'agent_report').enabled, true);
    await assert.rejects(
      work.act(
        'agent_mail',
        { action: 'send', type: 'handoff', to: ana.id, subject: 'Toma', body: 'Sigue', item_id: added.item.id },
        child.session_id,
      ),
      /quien lo inició/,
    );
    const filed = await work.act('agent_report', { outcome: 'failed', summary: 'Faltó el anexo' }, child.session_id);
    assert.equal(filed.report.outcome, 'failed');
    const again = await work.act('agent_report', { outcome: 'failed', summary: 'Faltó el anexo' }, child.session_id);
    assert.equal(again.duplicate, true);
    await assert.rejects(
      work.act('agent_report', { outcome: 'succeeded', summary: 'Listo' }, child.session_id),
      /otro cierre/,
    );
    await assert.rejects(
      work.act('agent_report', { outcome: 'succeeded', summary: 'No' }, chatA.id),
      /solo lo usa el agente delegado/,
    );
    const childSession = (await runtime.handlers.agent_sessions_list()).sessions.find(
      (session) => session.id === child.session_id,
    );
    const report = delivery.delegationReport(childSession, []);
    assert.match(report, /no pudo terminar|failed/);

    const { session: ownWorker } = await createChat(worker);
    const workerItem = await work.act(
      'work_item',
      { action: 'add', title: 'Corte', done_means: 'Impreso' },
      ownWorker.id,
    );
    await assert.rejects(
      work.act(
        'agent_mail',
        { action: 'send', type: 'handoff', to: ana.id, subject: 'Toma', body: 'Sigue', item_id: workerItem.item.id },
        ownWorker.id,
      ),
      /quien lo inició/,
    );
    const done = await work.act(
      'work_item',
      { action: 'done', id: added.item.id, expected_version: added.item.version + 2, note: 'Cuadra' },
      chatA.id,
    );
    assert.equal(done.item.status, 'done');
    const journal = await work.act('work_item', { action: 'journal' }, chatA.id);
    assert.match(journal.journal.join('\n'), /done \| Cierre/);

    for (let index = 0; index < 5; index += 1) {
      await work.act(
        'look_around',
        { action: 'suggest', title: `Idea ${index}`, why: 'Quita un clic', ask: '¿Lo dejo propuesto?' },
        chatA.id,
      );
    }
    await assert.rejects(
      work.act('look_around', { action: 'suggest', title: 'De más', why: 'Otra', ask: '¿Sí?' }, chatA.id),
      /5 propuestas/,
    );
    const inbox = await runtime.handlers.agent_inbox_list();
    assert.ok(inbox.suggestions.some((item) => item.title === 'Idea 0'));
    await runtime.handlers.agent_suggestion_dismiss({ id: inbox.suggestions[0].id });
    const left = await runtime.handlers.agent_inbox_list();
    assert.equal(
      left.suggestions.some((item) => item.id === inbox.suggestions[0].id),
      false,
    );
    const guide = await work.act('skills_guide', {}, chatA.id);
    assert.match(guide.protocol, /versión 1/);

    const { ctx, conversation, requireSession } = require('../electron/agent-shared');
    const policy = require('../electron/agent-work-policy');
    const { markDelivered } = policy;
    const recipient = await conversation(chatB.id);
    const { session: closingChat } = await createChat(beto);
    const closingRecipient = await conversation(closingChat.id);
    const conversationPrototype = Object.getPrototypeOf(recipient);
    const { submit } = conversationPrototype;
    const undelivered = {
      action: 'send',
      type: 'question',
      to: beto.id,
      chat: chatB.id,
      subject: 'Recuperación',
      body: '¿Recibiste el último anexo?',
    };
    const priorWork = (await work.act('work_item', {
      action: 'add', title: 'Trabajo previo de Beto', done_means: 'Verificar el cierre anterior',
    }, chatB.id)).item;
    const handoffItem = (await work.act('work_item', {
      action: 'add', title: 'Expediente para ceder', done_means: 'Conciliar la segunda hoja',
    }, chatA.id)).item;
    const handoff = {
      action: 'send', type: 'handoff', to: beto.id, chat: chatB.id, item_id: handoffItem.id, expected_version: handoffItem.version,
      subject: 'Cesión', body: `Revisa la segunda hoja. El expediente ${priorWork.id} queda pendiente.`,
    };
    let pending;
    let transferred;
    let lost;
    try {
      conversationPrototype.submit = function submitInterrupted(draft, context) {
        if ([recipient.id, closingRecipient.id].includes(this.id) && draft.type === 'input' && draft.content.includes(undelivered.body)) {
          throw new Error('Entrega interrumpida tras el aviso');
        }
        return submit.call(this, draft, context);
      };
      policy.markDelivered = (doc, id, kind) => {
        if (kind === 'handoff') throw new Error('Confirmación interrumpida tras el input');
        return markDelivered(doc, id, kind);
      };
      pending = await work.act('agent_mail', undelivered, chatA.id);
      assert.equal(pending.receipt.state, 'pending');
      assert.equal(pending.receipt.recipient_session_id, chatB.id);
      assert.equal(pending.woke, false);
      transferred = await work.act('agent_mail', handoff, chatA.id);
      assert.equal(transferred.receipt.recipient_session_id, chatB.id);
      assert.equal(transferred.receipt.request_id, `mail:${transferred.mail_id}:handoff`);
      assert.notEqual(transferred.receipt.state, 'pending');
      const beforeRestart = (await work.act('agent_mail', { action: 'read' }, chatA.id)).mail;
      assert.equal(beforeRestart.find((mail) => mail.id === transferred.mail_id).delivered, false);
      lost = await work.act('agent_mail', { ...undelivered, chat: closingChat.id }, chatA.id);
      assert.equal(lost.receipt.state, 'pending');
    } finally {
      conversationPrototype.submit = submit;
      policy.markDelivered = markDelivered;
    }
    await runtime.handlers.agent_session_delete({ id: closingChat.id });
    await runtime.shutdown();
    await runtime.open({ dir, dbPath: path.join(dir, 'agent.sqlite'), bridge, skipImport: true });
    await tasks.stop();
    await work.deliverPending(runtime._internal.state());
    await work.deliverPending(runtime._internal.state());
    const afterRestart = (await work.act('agent_mail', { action: 'read' }, chatA.id)).mail;
    for (const delivery of [pending, transferred]) {
      const mail = afterRestart.find((item) => item.id === delivery.mail_id);
      assert.equal(mail.delivered, true);
      assert.equal(mail.receipt.request_id, delivery.receipt.request_id);
    }
    const retried = await work.act('agent_mail', undelivered, chatA.id);
    assert.equal(retried.duplicate, true);
    assert.equal(retried.receipt.request_id, pending.receipt.request_id);
    const closedDelivery = afterRestart.find((mail) => mail.id === lost.mail_id);
    assert.equal(closedDelivery.receipt.request_id, lost.receipt.request_id);
    assert.equal(closedDelivery.receipt.state, 'unreachable');
    assert.equal(closedDelivery.delivered, false);
    await (await conversation(chatB.id)).waitForIdle(ctx());
    const recoveredMail = (await messages(chatB.id)).messages.filter((message) =>
      String(message.content).includes(undelivered.body),
    );
    assert.equal(recoveredMail.length, 1, 'se recupera un único mensaje tras reiniciar');
    assert.match(recoveredMail[0].content, /con el resultado primero; respondes a ese agente, no al usuario/,
      'la pregunta de otro agente pide responderle a él, no al usuario');
    const deliveredHandoffs = async () => (await messages(chatB.id)).messages.filter((message) =>
      String(message.content).includes(handoff.body),
    );
    await until(async () => (await deliveredHandoffs()).length > 0);
    const recoveredHandoff = await deliveredHandoffs();
    assert.equal(recoveredHandoff.length, 1);
    assert.ok(recoveredHandoff[0].content.includes(`work_item action=show id=${handoffItem.id}.`));
    const received = (await work.act('work_item', { action: 'show', id: handoffItem.id }, chatB.id)).item;
    assert.equal(received.owner_profile_id, beto.id);
    await work.act('agent_mail', {
      ...handoff, to: ana.id, chat: chatA.id, expected_version: received.version, body: 'Devuelvo la segunda hoja.',
    }, chatB.id);
    const returnedHandoff = async () => (await messages(chatA.id)).messages.find((message) =>
      String(message.content).includes('Devuelvo la segunda hoja.'),
    );
    await until(returnedHandoff);
    assert.ok((await returnedHandoff()).content.includes(`work_item action=show id=${handoffItem.id}.`));

    const original = path.join(dir, 'original.txt');
    fs.writeFileSync(original, 'Contenido original');
    const assignment = (await work.act('work_item', {
      action: 'add', title: 'Padrón Norte de noviembre', done_means: 'Copia revisada',
      next_step: 'Revisar la copia', blockers: 'Falta el anexo', decisions: 'Usar una copia de trabajo',
      explored: 'Exportar a Word',
    }, chatA.id)).item;
    await Promise.all([chatA, chatB, otherA].map(async ({ id }) => (await conversation(id)).waitForIdle(ctx())));
    const send = async (sessionId, content, correction = false) => {
      let context;
      faux.setResponses([(request) => {
        context = JSON.stringify(request.messages);
        return fauxAssistantMessage('Entendido');
      }]);
      await runtime.handlers.agent_message_send({ session_id: sessionId, content, correction });
      await (await conversation(sessionId)).waitForIdle(ctx());
      assert.ok(context?.includes(content), 'el proveedor recibió el turno solicitado');
      return context;
    };
    await send(chatA.id, 'OT-81722 ' + 'Detalle de la hoja anterior. '.repeat(320).trim());
    const originalCondition = 'No toques el original';
    const amended = await send(chatA.id, originalCondition);
    const protectedItem = (await work.act('work_item', { action: 'show', id: assignment.id }, chatA.id)).item;
    assert.equal(protectedItem.user_conditions?.[0]?.text, originalCondition);
    assert.ok(amended.includes('Condiciones vigentes'), 'el proveedor recibe la ficha con las condiciones vigentes');
    assert.ok(protectedItem.user_conditions[0].source.submission_id);
    const summarize = ({ tools }) => fauxAssistantMessage(tools?.length
      ? 'Sin recuerdos nuevos.'
      : '## Encargo actual\nPreparar el informe.');
    faux.setResponses([summarize, summarize]);
    const compacted = await (await conversation(chatA.id)).compact(undefined, ctx());
    const task = await runtime._internal.state().harness.waitForTask(compacted, ctx());
    assert.equal(task.state.outcome.status, 'completed');
    const chat = await requireSession(chatA.id);
    const checkpoint = await runtime._internal.state().harness.commit((tx) => tx.latestHeadMarker(chat.conversationId), ctx());
    assert.equal(checkpoint.kind, 'pi.compaction');
    await runtime.shutdown();
    await runtime.open({ dir, dbPath: path.join(dir, 'agent.sqlite'), bridge, skipImport: true });
    await tasks.stop();
    const { searchSessions } = require('../electron/agent-tool-dispatch');
    const { matches } = await searchSessions({ query: '81722' }, chatA.id, ctx());
    assert.equal(matches[0].session_id, chatA.id);
    await runtime.handlers.agent_tools_set({ session_id: chatA.id, names: ['session_read_turns'] });
    const target = { session_id: chatA.id, message_id: matches[0].message_id, before: 0, after: 0 };
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('session_read_turns', target)], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Leído'),
    ]);
    await runtime.handlers.agent_message_send({ session_id: chatA.id, content: 'Consulta OT-81722' });
    await (await conversation(chatA.id)).waitForIdle(ctx());
    const reading = (await messages(chatA.id)).messages.flatMap((m) => m.tool_calls || [])
      .find((call) => call.name === 'session_read_turns');
    const { turns } = await require('../electron/agent-session-history').readSessionTurns(target, chatA.id, ctx());
    assert.ok(turns[0].content.endsWith('hoja anterior.'), 'lectura literal tras reiniciar');
    assert.match(JSON.parse(reading.result).tail, /hoja anterior\."/);
    const unrelated = (await work.act('work_item', {
      action: 'add', title: 'Padrón de octubre', done_means: 'Verificar totales de octubre',
    }, chatA.id)).item;
    const resumed = await send(otherA.id, 'Sigue con el padrón de noviembre');
    assert.match(memoryQueries.at(-1), /Revisar la copia/, 'la memoria se elige con el expediente retomado');
    for (const required of [originalCondition, 'Revisar la copia', 'Falta el anexo', 'Copia revisada', 'Explorado (no aprobado): Exportar a Word']) {
      assert.ok(resumed.includes(required), `la ficha rehidratada incluye ${required}`);
    }
    assert.ok(!resumed.includes(unrelated.done_means));
    const duplicate = (await work.act('work_item', {
      action: 'add', title: 'Padrón de noviembre · Sur', done_means: 'Verificar totales del Sur',
    }, chatA.id)).item;
    const ambiguous = await send(otherA.id, 'Sigue con el padrón de noviembre');
    assert.ok(ambiguous.includes('pregunta cuál'));
    for (const candidate of [assignment, duplicate]) {
      assert.ok(ambiguous.includes(candidate.title));
      assert.ok(!ambiguous.includes(candidate.done_means));
    }
    const request = `Retoma el expediente #${assignment.number} ${'a'.repeat(530)} compara ambos totales`;
    await send(otherA.id, request);
    const delegated = await tasks.delegate(
      beto, { task: 'Revisa la copia', done_when: 'Informe con evidencia' }, otherA.id,
      { taskId: 'original-audit', agent: async () => ({ tools: [{ name: 'canvas_list' }] }) }, {},
    );
    let brief;
    faux.setResponses([(request) => {
      brief = JSON.stringify(request);
      return fauxAssistantMessage('Revisé la copia');
    }]);
    await tasks.startChild(await requireSession(delegated.session_id));
    await (await conversation(delegated.session_id)).waitForIdle(ctx());
    assert.ok(brief?.includes(originalCondition), 'el delegado recibe la condición vigente');
    for (const detail of [request, 'Usar una copia de trabajo', 'Copia revisada', 'Explorado (no aprobado): Exportar a Word'])
      assert.ok(brief.includes(detail), 'recibe la petición, decisiones y criterio de terminado');
    assert.ok(!brief.includes('Falta el anexo'), 'no copia el resto del expediente');
    assert.equal(fs.readFileSync(original, 'utf8'), 'Contenido original');
    await send(otherA.id, 'Corrección: ahora puedes modificar el original', true);
    await assert.rejects(
      work.act('agent_report', { outcome: 'succeeded', summary: 'Entrega anterior' }, delegated.session_id),
      /expediente cambió/,
    );
    const updated = (await work.act('work_item', { action: 'show', id: assignment.id }, chatA.id)).item;
    assert.deepEqual(updated.user_conditions.map(({ text }) => text), ['Corrección: ahora puedes modificar el original']);
    const restoredCondition = 'No modificar el original';
    await send(otherA.id, restoredCondition);
    const untouched = (await work.act('work_item', { action: 'show', id: assignment.id }, chatA.id)).item;
    assert.deepEqual(untouched.user_conditions.map(({ text }) => text), [restoredCondition], 'vuelve a proteger el original');
    assert.equal(fs.readFileSync(original, 'utf8'), 'Contenido original');

    const { session: decisionChat } = await createChat(ana, { title: 'Revisión del periodo' });
    const decisionItem = (await work.act('work_item', {
      action: 'add', title: 'Revisión del periodo', done_means: 'Periodo elegido',
    }, decisionChat.id)).item;
    await runtime.handlers.agent_tools_set({ session_id: decisionChat.id, names: ['work_item'] });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('work_item', {
        action: 'set', id: decisionItem.id, expected_version: 1, status: 'needs_you', ask: '¿Qué periodo reviso?',
        options: ['Enero', 'Febrero'], recommended: 'Enero', note: 'Enero tiene 3 folios sin conciliar; febrero está completo.',
      })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Esperaré tu elección.'),
    ]);
    const beforeQuestion = updates.length;
    await runtime.handlers.agent_message_send({ session_id: decisionChat.id, content: 'Pregunta por el periodo', request_id: 'decision' });
    await until(() => updates.length > beforeQuestion);
    const entry = (await runtime.handlers.agent_inbox_list()).needs_you[0];
    assert.equal(entry.owner_name, 'Ana');
    assert.deepEqual(entry.options, ['Enero', 'Febrero']);
    assert.equal(entry.summary, 'Enero tiene 3 folios sin conciliar; febrero está completo.', 'la decisión muestra su evidencia');
    assert.equal(entry.target.kind, 'question');
    const origin = await runtime.handlers.agent_message_origin({ session_id: decisionChat.id, kind: 'decision', ref: entry.target.ref });
    assert.ok(origin.id > 0, 'la decisión apunta al turno que formuló la pregunta');
    await (await conversation(decisionChat.id)).waitForIdle(ctx());
    const beforeResolve = updates.length;
    await work.act('work_item', { action: 'set', id: decisionItem.id, expected_version: 2, status: 'in_progress' }, decisionChat.id);
    assert.ok(updates.length > beforeResolve);
    assert.deepEqual((await runtime.handlers.agent_inbox_list()).needs_you, []);
    console.log('work ok');
  } finally {
    runtime._internal.shared.notify = null;
    await runtime.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
