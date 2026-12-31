'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtime = require('../electron/agent-runtime');
const { shared, conversation, ctx } = require('../electron/agent-shared');

async function main() {
  const { fauxProvider, fauxToolCall, fauxAssistantMessage } = await import('@earendil-works/pi-ai');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-steps-'));
  const provider = fauxProvider();
  const calls = [];
  const grants = [];
  let rejectFolder = false;
  const bridge = async (method, params) => {
    if (method === 'agent_internal_grants_add') {
      grants.push(params);
      return rejectFolder ? { rejected: [{ reason: 'Carpeta inválida' }] } : { granted: params.folders };
    }
    if (method === 'agent_internal_grants_revoke') return grants.push({ revoked: params.session_id });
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
        ],
      };
    if (method === 'agent_internal_provider')
      return { style: 'openai_chat', base_url: 'http://unused', api_key: 'test' };
    if (method === 'agent_internal_dispatch') {
      assert.equal(params.name, 'fs_list');
      calls.push(params.params.path);
      return { result: JSON.stringify({ path: dir, entries: fs.readdirSync(dir).map((name) => ({ name })) }) };
    }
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
    const steps = {
      start_step: 'Lista las entradas antes del encargo.',
      close_step: 'Comprueba la salida antes de responder.',
    };
    const input = { name: 'Archivo', instructions: 'Revisa archivos.', tools: ['fs_list'], ...steps };
    const save = runtime.handlers.agent_profile_save;
    shared.dialog = { showOpenDialog: async () => ({ filePaths: [dir] }) };
    const {
      attachments: [picked],
    } = await runtime.handlers.agent_attach({ kind: 'folder' });
    const {
      attachments: [file],
    } = await runtime.handlers.agent_attach({ kind: 'files' });
    await assert.rejects(save({ ...input, folder_ids: [file.id] }), /selector/);
    await assert.rejects(save({ ...input, folder_ids: [dir] }), /carpetas/);
    await assert.rejects(save({ ...input, skill_ids: ['bad-id'] }), /skills/);
    await assert.rejects(save({ ...input, start_step: 'x'.repeat(2001) }), /2000/);
    const skill = 'b'.repeat(24);
    const { profile } = await save({ ...input, folder_ids: [picked.id], skill_ids: [skill, skill] });
    assert.deepEqual(profile.skill_ids, [skill]);
    assert.deepEqual(profile.folders, [{ id: picked.id, path: dir }]);
    assert.equal(profile.start_step, steps.start_step);
    assert.equal(profile.close_step, steps.close_step);
    const create = async () =>
      (await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1', profile_id: profile.id }))
        .session.id;
    const run = async (session_id, content, responses, expected) => {
      provider.setResponses(responses);
      await runtime.handlers.agent_message_send({ session_id, content });
      await (await conversation(session_id)).waitForIdle(ctx());
      const { messages } = await runtime.handlers.agent_messages_list({ session_id });
      assert.equal(messages.at(-1).content, expected);
      assert.ok(!messages.some((m) => m.content.includes(steps.close_step)));
      return messages.at(-1).outcome;
    };
    const read = (folder) =>
      fauxAssistantMessage([fauxToolCall('fs_list', { path: folder })], { stopReason: 'toolUse' });
    const first = (request) =>
      JSON.stringify(request.messages).includes(steps.start_step)
        ? read('entradas')
        : fauxAssistantMessage('Sin inicio');
    const closing = (request) =>
      JSON.stringify(request.messages.at(-1)).includes(steps.close_step)
        ? read('salida')
        : fauxAssistantMessage('Sin cierre');
    const answer = fauxAssistantMessage('Verificado.');
    const round = [first, fauxAssistantMessage('Provisional'), closing, answer];
    const session = await create();
    assert.equal(await run(session, 'Comprueba las entradas', round, 'Verificado.'), 'exito');
    await runtime.shutdown();
    await open();
    const details = { name: 'Archivador', id: profile.id, instructions: input.instructions, tools: input.tools };
    const { profile: renamed } = await save(details);
    assert.deepEqual(renamed.skill_ids, [skill]);
    assert.deepEqual(renamed.folders, profile.folders);
    const next = (request) =>
      JSON.stringify(request.messages.at(-1)).includes(steps.start_step) ? first(request) : read('datos');
    assert.equal(await run(session, 'Revisa otro archivo', [next, ...round.slice(1)], 'Verificado.'), 'exito');
    assert.equal(await run(session, 'Hola', [fauxAssistantMessage('Hola')], 'Hola'), undefined);
    await run(await create(), 'Revisa los archivos', round, 'Verificado.');
    assert.deepEqual(
      grants.map((item) => item.folders),
      [[dir], [dir]],
    );
    rejectFolder = true;
    await assert.rejects(create(), /Carpeta inválida/);
    assert.equal(grants.at(-1).revoked, grants.at(-2).session_id);
    const { profile: cleared } = await save({
      ...details,
      skill_ids: null,
      folder_ids: [],
      start_step: '',
      close_step: '',
    });
    assert.ok(!cleared.start_step && !cleared.close_step && !cleared.folders && !cleared.skill_ids);
    await create();
    assert.equal(grants.length, 4);
    assert.deepEqual(calls, ['entradas', 'salida', 'datos', 'salida', 'entradas', 'salida']);
    console.log('Inicio único por sesión, cierre por turno con herramientas y reinicio verificados');
  } finally {
    await runtime.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
