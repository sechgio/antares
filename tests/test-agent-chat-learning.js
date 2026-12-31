'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtime = require('../electron/agent-runtime');
const { shared, conversation, ctx } = require('../electron/agent-shared');
const { captureEvidence, parseCapture } = require('../electron/agent-memory-capture');

function testCapture() {
  const messages = ['Mi tarjeta es 4111 1111 1111 1111', 'Mi clave es solo-de-prueba', 'Trabajo en el Taller Norte'];
  const evidence = captureEvidence(
    messages.map((content, index) => ({ id: String(index), role: 'user', content })),
    {},
  );
  assert.deepEqual(evidence, [{ id: '2', text: messages[2] }]);
  const facts = [{ topic: 'organization', title: 'Empresa', evidence: messages[2] }];
  assert.deepEqual(parseCapture(JSON.stringify({ facts, preferences: [] }), evidence).facts, [
    { topic: 'organization', title: 'Empresa', content: messages[2], message_id: '2' },
  ]);
}

async function test() {
  testCapture();
  const { fauxProvider, fauxToolCall, fauxAssistantMessage } = await import('@earendil-works/pi-ai');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-learning-'));
  const provider = fauxProvider();
  const skipped = [];
  const telemetry = require('../electron/agent-cache-telemetry');
  const emit = telemetry.emit;
  telemetry.emit = (event, data) => {
    if (event === 'agent.skill_skipped') skipped.push(data);
  };
  const proposals = [];
  const skillId = 'a'.repeat(24);
  const revision = 'b'.repeat(64);
  const bridge = async (method, params) => {
    if (method === 'agent_skills_list') return { skills: [] };
    if (method === 'agent_internal_skill_suggest') {
      proposals.push(params);
      return { key: params.evidence.key };
    }
    if (method === 'agent_internal_tools')
      return {
        tools: [
          {
            name: 'fs_list',
            kind: 'backend',
            module: 'computer',
            replay_safe: true,
            gated: false,
            inputSchema: require('./helpers/agent-tool-schema').backendSchema('fs_list'),
          },
          {
            name: 'skills_read',
            kind: 'backend',
            module: 'agent',
            replay_safe: true,
            gated: false,
            inputSchema: require('./helpers/agent-tool-schema').backendSchema('skills_read'),
          },
        ],
      };
    if (method === 'agent_internal_provider')
      return { style: 'openai_chat', base_url: 'http://unused', api_key: 'test' };
    if (method === 'agent_internal_dispatch' && params.name === 'skills_read')
      return {
        result: JSON.stringify({
          id: skillId,
          name: 'revisar',
          content: 'Comprueba la carpeta',
          file_path: 'SKILL.md',
          revision_id: revision,
          approval_number: 2,
        }),
      };
    if (method === 'agent_internal_dispatch')
      return { result: JSON.stringify({ path: dir, entries: [{ name: 'privado' }] }) };
    if (method === 'agent_internal_approvals_pending') return { approvals: [] };
    if (method === 'agent_internal_approval_ensure') return require('./helpers/manual-approval')(params);
    if (method === 'agent_internal_activity') return { attention: {} };
    if (method === 'agent_internal_artifacts') return { artifacts: [], questions: [], context: {} };
    if (method === 'agent_internal_memory_context') return { context: '' };
    if (method === 'agent_internal_memory_capture_input') return { since_ts: Date.now() };
    return require('./helpers/session-cleanup')(method);
  };
  const open = async () => {
    runtime._internal._providerOverrides.set('faux', provider.provider);
    await runtime.open({ dir, dbPath: path.join(dir, 'agent.sqlite'), bridge, skipImport: true, batchWindowMs: 0 });
  };
  try {
    await open();
    const create = async (profile_id = 'antares-personal') =>
      (await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1', profile_id })).session.id;
    const run = async (session_id, content) => {
      provider.setResponses([
        fauxAssistantMessage([fauxToolCall('fs_list', { path: dir })], { stopReason: 'toolUse' }),
        fauxAssistantMessage('Existe el archivo privado.'),
      ]);
      await runtime.handlers.agent_message_send({ session_id, content });
      await (await conversation(session_id)).waitForIdle(ctx());
      const { messages } = await runtime.handlers.agent_messages_list({ session_id });
      assert.equal(messages.at(-1).outcome, 'exito');
      await shared.state.chatLearning;
    };
    const first = await create();
    for (let i = 0; i < 2; i++) {
      provider.setResponses([fauxAssistantMessage('| Item |\n| --- |\n| Uno |')]);
      await runtime.handlers.agent_message_send({ session_id: first, content: 'Convierte esta lista a tabla' });
      await (await conversation(first)).waitForIdle(ctx());
      await shared.state.chatLearning;
    }
    assert.equal(skipped.length, 1);
    assert.deepEqual(skipped[0].reasons, ['pocas_sesiones', 'sin_verificacion']);
    assert.doesNotMatch(JSON.stringify(skipped), /lista|tabla|Convierte/);
    await run(first, 'Revisa los archivos del cliente privado');
    await run(first, 'Resume la carpeta');
    assert.equal(proposals.length, 0);
    provider.setResponses([
      fauxAssistantMessage([fauxToolCall('skills_read', { skill_id: skillId })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('fs_list', { path: dir })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Carpeta revisada.'),
    ]);
    await runtime.handlers.agent_message_send({ session_id: first, content: 'Aplica la habilidad de revisión' });
    await (await conversation(first)).waitForIdle(ctx());
    provider.setResponses([fauxAssistantMessage('De acuerdo.')]);
    await runtime.handlers.agent_message_send({ session_id: first, content: 'Nunca omitas la fecha' });
    await (await conversation(first)).waitForIdle(ctx());
    await runtime.shutdown();
    await open();
    const {
      review: { versions },
    } = await require('../electron/agent-action-review').reviewAction(
      'agent_skill_review',
      { skill_id: skillId },
      async () => ({
        review: {
          versions: [
            { number: 1, hash: revision },
            { number: 2, hash: revision },
            { number: 3, hash: revision },
          ],
        },
      }),
    );
    assert.deepEqual(
      versions.map((v) => v.metrics.uses),
      [0, 1, 0],
    );
    const row = versions[1].metrics;
    assert.equal(row?.uses, 1);
    assert.equal(row.successes, 1);
    assert.equal(row.corrections, 1);
    await run(await create(), 'Revisa los archivos de febrero');
    assert.equal(proposals.length, 1);
    const [{ content, evidence }] = proposals;
    assert.equal(evidence.sessions.length, 2);
    assert.equal(evidence.runs.length, 2);
    assert.doesNotMatch(content, /privado|febrero|antares-learning/);
    assert.match(content, /Entradas que necesita[\s\S]+Pasos[\s\S]+fs_list[\s\S]+Salida[\s\S]+verificar el resultado/);
    const { profile } = await runtime.handlers.agent_profile_save({
      name: 'Sin memoria',
      instructions: '',
      memory_scope: 'none',
    });
    const other = await create(profile.id);
    await run(other, 'Revisa los archivos');
    await run(other, 'Revisa los archivos');
    assert.equal(proposals.length, 1);
    console.log('Propuesta tras dos tareas verificadas, sin copiar texto ni mezclar perfiles');
  } finally {
    telemetry.emit = emit;
    await runtime.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
