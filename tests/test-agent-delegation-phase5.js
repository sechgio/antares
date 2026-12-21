'use strict';

require('./helpers/agent-test-timing').useFastAgentTiming();

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtime = require('../electron/agent-runtime');

async function until(check, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('La espera no terminó a tiempo');
}

function textOf(content) {
  return typeof content === 'string'
    ? content
    : (content || [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('\n');
}

function lastUser(context) {
  const users = (context.messages || []).filter((message) => message.role === 'user');
  return users.length ? textOf(users.at(-1).content) : '';
}

function callCount(context, name) {
  return (context.messages || []).flatMap((message) =>
    message.role === 'assistant'
      ? (message.content || []).filter((block) => block.type === 'toolCall' && block.name === name)
      : [],
  ).length;
}

async function main() {
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const tasks = require('../electron/agent-tasks');
  const { conversation } = require('../electron/agent-shared');
  const projection = require('../electron/agent-projection');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-delegation-phase5-'));
  const bridge = async (method) => {
    if (method === 'agent_internal_tools')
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
    if (method === 'agent_internal_dispatch') return { result: JSON.stringify({ documents: ['Expediente'] }) };
    if (method === 'agent_internal_dispatch_result') return { result: JSON.stringify({ documents: ['Expediente'] }) };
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
  const streamSimple = faux.provider.streamSimple;
  const requestRoles = [];
  faux.provider.streamSimple = (model, context, options) => {
    requestRoles.push({ input: lastUser(context), delegated: options.delegated === true });
    return streamSimple(model, context, options);
  };
  runtime._internal._providerOverrides.set('faux', faux.provider);
  const respond = async (context) => {
    const input = lastUser(context);
    if (input.includes('FASE5: informe estructurado')) {
      if (callCount(context, 'task_report') < 1) {
        return fauxAssistantMessage([fauxToolCall('task_report', { status: 'done' })], { stopReason: 'toolUse' });
      }
      return fauxAssistantMessage('Resultado estructurado verificado');
    }
    if (input.includes('FASE5: bloqueo estructurado')) {
      if (callCount(context, 'task_report') < 1) {
        return fauxAssistantMessage(
          [fauxToolCall('task_report', { status: 'blocked', detail: 'Falta acceso al expediente' })],
          { stopReason: 'toolUse' },
        );
      }
      return fauxAssistantMessage('No pude completar el expediente');
    }
    if (input.includes('FASE5: pregunta estructurada')) {
      if (callCount(context, 'task_report') < 1) {
        return fauxAssistantMessage(
          [fauxToolCall('task_report', { status: 'needs_input', detail: '¿Qué expediente debo revisar?' })],
          { stopReason: 'toolUse' },
        );
      }
      return fauxAssistantMessage('Necesito ese dato para terminar');
    }
    if (input.includes('FASE5: cierre')) {
      const corrected = input.includes('cierre corregido');
      if (callCount(context, 'agent_report') < (corrected ? 2 : 1)) {
        return fauxAssistantMessage(
          [
            fauxToolCall('agent_report', {
              outcome: corrected ? 'succeeded' : 'failed',
              summary: corrected ? 'Anexo verificado' : 'Faltó el anexo',
            }),
          ],
          { stopReason: 'toolUse' },
        );
      }
      return fauxAssistantMessage('Informe registrado');
    }
    if (input.includes('Resultado del agente')) return fauxAssistantMessage('Informe recibido');
    return fauxAssistantMessage('Sin encargo');
  };
  faux.setResponses(Array.from({ length: 40 }, () => respond));
  await runtime.open({
    dir,
    storage: await openNodeSqliteStorage(path.join(dir, 'agent.sqlite')),
    bridge,
    skipImport: true,
  });
  const apiFor = (taskId, callId) => ({ taskId, callId, agent: async () => ({ tools: [{ name: 'canvas_list' }] }) });
  try {
    await tasks.stop();
    const { profile } = await runtime.handlers.agent_profile_save({
      name: 'Relator',
      instructions: 'FASE5: registra el resultado antes de responder',
      tools: null,
    });
    const { session: parent } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    const done = await tasks.delegate(
      profile,
      { agent: profile.id, task: 'FASE5: informe estructurado' },
      parent.id,
      apiFor('fase5-turno-done', 'call-done'),
      {},
    );
    const blocked = await tasks.delegate(
      profile,
      { agent: profile.id, task: 'FASE5: bloqueo estructurado' },
      parent.id,
      apiFor('fase5-turno-blocked', 'call-blocked'),
      {},
    );
    const question = await tasks.delegate(
      profile,
      { agent: profile.id, task: 'FASE5: pregunta estructurada' },
      parent.id,
      apiFor('fase5-turno-question', 'call-question'),
      {},
    );

    await tasks.start();
    await until(async () => {
      const first = await tasks.checkDelegations({ session_id: done.session_id }, parent.id);
      const second = await tasks.checkDelegations({ session_id: blocked.session_id }, parent.id);
      const asked = await tasks.checkDelegations({ session_id: question.session_id }, parent.id);
      return first.status === 'delivered' && second.status === 'delivered' && asked.status === 'delivered';
    });
    const reportIds = [done, blocked, question].map(({ session_id }) => session_id);
    const receivedReports = async () => {
      const entries = await projection.allEntries(await conversation(parent.id));
      return entries.filter((entry) => entry.kind === 'pi.user')
        .map((entry) => textOf(entry.model?.[0]?.content))
        .filter((text) => text.includes('Resultado del agente Relator'));
    };
    await until(() => requestRoles.some(({ input }) => input.includes('Resultado del agente')));
    await until(async () => (await receivedReports()).length >= reportIds.length);
    const delegatedRequests = requestRoles.filter(({ input }) => input.includes('FASE5:'));
    assert(delegatedRequests.length >= 6 && delegatedRequests.every(({ delegated }) => delegated),
      'todos los pasos de las delegaciones se identifican como delegados');
    assert(requestRoles.filter(({ input }) => input.includes('Resultado del agente')).every(({ delegated }) => !delegated),
      'el chat que recibe un informe conserva la política del coordinador');

    const finished = await tasks.checkDelegations({ session_id: done.session_id }, parent.id);
    assert.equal(finished.completion.kind, 'done');
    assert.equal(finished.completion.outcome, 'succeeded');
    assert.equal(finished.completion.output, 'Resultado estructurado verificado');
    assert.equal(finished.completion.request_id, `delegate:${done.session_id}:0:result`);
    assert.equal(typeof finished.completion.reported_at, 'number');
    assert.equal(finished.receipt.recipient_session_id, done.session_id);
    assert.equal(finished.receipt.state, 'done');
    assert.equal(finished.result_receipt.recipient_session_id, parent.id);
    assert.equal(finished.result_receipt.request_id, finished.completion.request_id);

    const failed = await tasks.checkDelegations({ session_id: blocked.session_id }, parent.id);
    assert.equal(failed.completion.kind, 'blocked');
    assert.equal(failed.completion.outcome, 'failed');
    assert.equal(failed.completion.reason, 'Falta acceso al expediente');
    assert.equal(failed.completion.output, 'No pude completar el expediente');
    assert.equal(failed.completion.request_id, `delegate:${blocked.session_id}:0:result`);

    const asked = await tasks.checkDelegations({ session_id: question.session_id }, parent.id);
    assert.equal(asked.completion.kind, 'needs_input');
    assert.equal(asked.completion.outcome, 'failed', 'una pregunta sin resolver no cuenta como encargo terminado');
    assert.equal(asked.completion.question, '¿Qué expediente debo revisar?');
    assert.equal(asked.completion.output, 'Necesito ese dato para terminar');
    assert.equal(asked.awaiting_user, true);

    const state = runtime._internal.state();
    await state.harness.commit(async (tx) => {
      const current = (await tx.doc(state.SessionsDoc)).sessions[done.session_id];
      current.delegation.status = 'working';
    }, state.ctx);
    await until(
      async () => (await tasks.checkDelegations({ session_id: done.session_id }, parent.id)).status === 'delivered',
    );
    const redelivered = await tasks.checkDelegations({ session_id: done.session_id }, parent.id);
    assert.equal(
      redelivered.completion.reported_at,
      finished.completion.reported_at,
      'una recuperación repetida conserva el primer outcome durable',
    );

    const delivered = await receivedReports();
    assert.equal(delivered.length, 3, 'cada informe llega exactamente una vez incluso tras repetir la recuperación');
    for (const id of reportIds) {
      assert.equal(delivered.filter((text) => text.includes(`Resultado del agente Relator, conversación ${id}.`)).length, 1);
    }

    await tasks.stop();
    await runtime.shutdown();
    await runtime.open({
      dir,
      storage: await openNodeSqliteStorage(path.join(dir, 'agent.sqlite')),
      bridge,
      skipImport: true,
    });
    const restored = await tasks.checkDelegations({ session_id: done.session_id }, parent.id);
    assert.equal(restored.completion.kind, 'done');
    assert.equal(restored.completion.output, 'Resultado estructurado verificado');
    assert.equal(restored.completion.request_id, `delegate:${done.session_id}:0:result`);
    assert.equal(restored.result_receipt.request_id, finished.result_receipt.request_id);

    await tasks.delegate(
      profile,
      { agent: profile.id, task: 'FASE5: cierre fallido', resume: done.session_id },
      parent.id,
      apiFor('fase5-turno-resume', 'call-resume'),
      {},
    );
    const resumed = await tasks.checkDelegations({ session_id: done.session_id }, parent.id);
    assert.equal(resumed.status, 'pending');
    assert.equal(resumed.completion, undefined, 'una ronda nueva no hereda el informe terminal de la anterior');

    await tasks.start();
    const readResumed = () => tasks.checkDelegations({ session_id: done.session_id }, parent.id);
    await until(async () => (await readResumed()).status === 'delivered');
    const failedRound = (await readResumed()).completion;
    assert.equal(failedRound.outcome, 'failed');
    assert.equal(failedRound.output, 'Faltó el anexo');

    await tasks.delegate(
      profile,
      { agent: profile.id, task: 'FASE5: cierre corregido', resume: done.session_id },
      parent.id,
      apiFor('fase5-turno-corregido', 'call-corregido'),
      {},
    );
    await until(async () => (await readResumed()).status === 'delivered');
    const correctedRound = (await readResumed()).completion;
    assert.equal(correctedRound.outcome, 'succeeded');
    assert.equal(correctedRound.output, 'Anexo verificado');
    assert.equal(correctedRound.request_id, `delegate:${done.session_id}:2:result`);
    await until(() =>
      requestRoles.some(({ input }) => input.includes('Resultado del agente') && input.includes('Anexo verificado')),
    );

    await tasks.stop();
    const batch = await Promise.all(['A', 'B'].map((name) => tasks.delegate(
      profile, { task: `FASE5: lote ${name}` }, parent.id, apiFor(`fase5-lote-${name}`, `call-${name}`), {},
    )));
    const { collectDelegations } = require('../electron/agent-delegation-delivery');
    const { requireSession } = require('../electron/agent-shared');
    const originState = runtime._internal.state();
    await originState.harness.commit(async (tx) => {
      const { sessions } = await tx.doc(originState.SessionsDoc);
      for (const { session_id } of batch) sessions[session_id].delegation.batch = 'lote-prueba';
    }, originState.ctx);
    await Promise.all(batch.map(async ({ session_id }) => {
      await tasks.startChild(await requireSession(session_id));
      await (await conversation(session_id)).waitForIdle(originState.ctx);
    }));
    const { commit } = originState.harness;
    let confirmationInterruptions = 0;
    try {
      originState.harness.commit = (change, context) => commit(async (tx) => {
        const result = await change(tx);
        const { sessions } = await tx.doc(originState.SessionsDoc);
        if (batch.every(({ session_id }) => sessions[session_id].delegation.status === 'delivered')) {
          confirmationInterruptions++;
          throw new Error('Confirmación del informe interrumpida');
        }
        return result;
      }, context);
      for (let attempt = 0; attempt < 6; attempt++) {
        await collectDelegations(originState);
        await originState.harness.commit(async (tx) => {
          const { sessions } = await tx.doc(originState.SessionsDoc);
          for (const { session_id } of batch) delete sessions[session_id].delegation.delivery?.retry_at;
        }, originState.ctx);
      }
    } finally {
      originState.harness.commit = commit;
    }
    assert.equal(confirmationInterruptions, 6, 'perder la confirmación nunca agota los intentos del envío ya admitido');
    await runtime.shutdown();
    await runtime.open({ dir, dbPath: path.join(dir, 'agent.sqlite'), bridge, skipImport: true });
    await tasks.stop();
    const recoveredState = runtime._internal.state();
    await recoveredState.harness.commit(async (tx) => {
      const { sessions } = await tx.doc(recoveredState.SessionsDoc);
      for (const { session_id } of batch) delete sessions[session_id].delegation.delivery.retry_at;
    }, recoveredState.ctx);
    await collectDelegations(recoveredState, batch[0].session_id);
    const reports = await Promise.all(batch.map(({ session_id }) => tasks.checkDelegations({ session_id }, parent.id)));
    assert(reports.every(({ status }) => status === 'delivered'), 'recuperar un miembro confirma el lote admitido entero');
    assert.match(reports[0].result_receipt.request_id, /^delegate-batch:/);
    assert.equal(reports[1].result_receipt.request_id, reports[0].result_receipt.request_id);
    const receivedBatch = (await projection.allEntries(await conversation(parent.id))).filter((entry) =>
      entry.kind === 'pi.user' && batch.some(({ session_id }) => textOf(entry.model?.[0]?.content).includes(session_id)),
    );
    assert.equal(receivedBatch.length, 1, 'el chat de origen solo recibe una copia del informe agrupado');

    console.log(
      '[PASS] completion durable de delegaciones: entrega única, recuperación tras reinicio e informe propio al retomar.',
    );
  } finally {
    await tasks.stop();
    await runtime.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
