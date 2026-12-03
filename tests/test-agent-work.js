'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtime = require('../electron/agent-runtime');

async function until(check, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error('La espera no terminó a tiempo');
}

function textOf(transcript) {
  return (transcript.messages || []).map((message) => String(message.content || '')).join('\n');
}

async function main() {
  const delivery = require('../electron/agent-delegation-delivery');
  const silent = delivery.delegationReport({ id: 'delegate-x', profile: { name: 'Auditor' }, delegation: {} }, []);
  assert.match(silent, /sin respuesta/);
  assert.match(silent, /silencio no prueba/);
  const failed = delivery.delegationReport(
    {
      id: 'delegate-y',
      profile: { name: 'Auditor' },
      delegation: { report: { outcome: 'failed', summary: 'Faltó el anexo' } },
    },
    [{ kind: 'pi.assistant', model: [{ content: [{ type: 'text', text: 'No pude abrirlo' }] }] }],
  );
  assert.match(failed, /no pudo terminar/);
  assert.match(failed, /Cierre registrado una vez: failed/);
  assert.match(failed, /Faltó el anexo/);

  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const tasks = require('../electron/agent-tasks');
  const work = require('../electron/agent-work');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-work-'));
  const bridge = async (method) => {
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
    if (method === 'agent_internal_approvals_pending') return { approvals: [] };
    if (method === 'agent_internal_memory_context') return { context: '' };
    if (method === 'agent_internal_mentions') return { modules: [], unknown: [], ambiguous: [], context: '' };
    if (method === 'agent_internal_artifacts') return { artifacts: [], questions: [], context: {} };
    if (method === 'agent_internal_activity') return { attention: {} };
    throw new Error(`Puente inesperado: ${method}`);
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
    const { session: chatA } = await runtime.handlers.agent_session_create({
      provider: 'faux',
      model: 'faux-1',
      profile_id: ana.id,
    });
    const { session: chatB } = await runtime.handlers.agent_session_create({
      provider: 'faux',
      model: 'faux-1',
      profile_id: beto.id,
    });
    const { session: otherA } = await runtime.handlers.agent_session_create({
      provider: 'faux',
      model: 'faux-1',
      profile_id: ana.id,
      title: 'Otro de Ana',
    });
    const added = await work.act(
      'work_item',
      { action: 'add', title: 'Cierre', done_means: 'El total cuadra' },
      chatA.id,
    );
    assert.equal(added.item.version, 1);
    await runtime.handlers.agent_tools_set({ session_id: chatA.id, names: ['work_item'] });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('work_item', {
        action: 'set', id: added.item.id, expected_version: 1, status: 'needs_you', ask: '¿Qué periodo reviso?',
        options: ['Enero', 'Febrero'], recommended: 'Enero',
      })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Esperaré tu elección.'),
    ]);
    const beforeQuestion = updates.length;
    await runtime.handlers.agent_message_send({ session_id: chatA.id, content: 'Pregunta por el periodo', request_id: 'decision' });
    await until(() => updates.length > beforeQuestion);
    const entry = (await runtime.handlers.agent_inbox_list()).needs_you[0];
    assert.equal(entry.owner_name, 'Ana');
    assert.deepEqual(entry.options, ['Enero', 'Febrero']);
    assert.equal(entry.target.kind, 'question');
    const origin = await runtime.handlers.agent_message_origin({ session_id: chatA.id, kind: 'decision', ref: entry.target.ref });
    assert.ok(origin.id > 0, 'la decisión apunta al turno que formuló la pregunta');
    await until(async () => (await messages(chatA.id)).running === false);
    const beforeResolve = updates.length;
    await work.act('work_item', { action: 'set', id: added.item.id, expected_version: 2, status: 'in_progress' }, chatA.id);
    assert.ok(updates.length > beforeResolve);
    assert.deepEqual((await runtime.handlers.agent_inbox_list()).needs_you, []);
    added.item.version = 3;
    await assert.rejects(
      work.act(
        'work_item',
        { action: 'set', id: added.item.id, expected_version: 9, status: 'needs_you', ask: '¿Mes?' },
        chatA.id,
      ),
      /versión 3/,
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
        expected_version: 3,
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
        to: 'Beto',
        subject: 'Duda',
        body: '¿Cierro el mes?',
        item_id: added.item.id,
        expected_version: 4,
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
            to: beto.id,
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
      { agent: beto.id, task: 'Revisa el anexo', exclude_tools: ['agent_mail'] },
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

    const ownWorker = (
      await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1', profile_id: worker.id })
    ).session;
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

    const projection = require('../electron/agent-projection');
    const { ensureWatcher } = projection;
    const undelivered = {
      action: 'send',
      type: 'question',
      to: beto.id,
      subject: 'Recuperación',
      body: '¿Recibiste el último anexo?',
    };
    try {
      projection.ensureWatcher = async () => {
        throw new Error('Entrega interrumpida');
      };
      await assert.rejects(work.act('agent_mail', undelivered, chatA.id), /Entrega interrumpida/);
    } finally {
      projection.ensureWatcher = ensureWatcher;
    }
    await runtime.shutdown();
    await runtime.open({ dir, dbPath: path.join(dir, 'agent.sqlite'), bridge, skipImport: true });
    await tasks.stop();
    await work.deliverPending(runtime._internal.state());
    await work.deliverPending(runtime._internal.state());
    const recoveredMail = (await messages(chatB.id)).messages.filter((message) =>
      String(message.content).includes(undelivered.body),
    );
    assert.equal(recoveredMail.length, 1, 'se recupera un único mensaje tras reiniciar');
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
