'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtime = require('../electron/agent-runtime');
const { conversation, ctx } = require('../electron/agent-shared');

async function main() {
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-branches-'));
  const provider = fauxProvider();
  let pending;
  const bridge = async (method, params) => {
    if (method === 'agent_internal_tools') return { tools: [] };
    if (method === 'agent_internal_provider')
      return { style: 'openai_chat', base_url: 'http://unused', api_key: 'test' };
    if (method === 'agent_internal_approvals_pending')
      return { approvals: params.session_id === pending ? [{ id: 'pending', call_id: 'call' }] : [] };
    if (method === 'agent_internal_activity') return { attention: {} };
    if (method === 'agent_internal_artifacts')
      return {
        artifacts: [],
        questions: [],
        context: {
          temporary_grants: params.session_id === pending ? [{ method: 'fs_write' }] : [],
        },
      };
    if (method === 'agent_internal_memory_context') return { context: '' };
    if (method === 'agent_internal_memory_capture_input') return { since_ts: Date.now() };
    return require('./helpers/session-cleanup')(method);
  };
  const open = async () => {
    runtime._internal._providerOverrides.set('faux', provider.provider);
    await runtime.open({ dir, dbPath: path.join(dir, 'agent.sqlite'), bridge, skipImport: true, batchWindowMs: 0 });
  };
  const h = runtime.handlers;
  const page = (session_id) => h.agent_messages_page({ session_id });
  const send = async (session_id, content, answer) => {
    provider.setResponses([fauxAssistantMessage(answer)]);
    await h.agent_message_send({ session_id, content });
    await (await conversation(session_id)).waitForIdle(ctx());
  };
  try {
    await open();
    const {
      session: { id },
    } = await h.agent_session_create({ provider: 'faux', model: 'faux-1' });
    await h.agent_session_incognito_set({ id, incognito: true });
    await h.agent_session_permissions_set({ id, permission_mode: 'full' });
    await send(id, 'Elige un color', 'Azul');
    await send(id, 'Otro', 'Rojo');
    pending = id;
    const original = await page(id);
    assert.equal(original.pending_approvals.length, 1);
    assert.equal(original.context.temporary_grants.length, 1);
    const at = original.messages.find((m) => m.content === 'Azul').id;
    const { session: branch } = await h.agent_session_fork({ session_id: id, message_id: at });
    assert.notEqual(branch.id, id);
    assert.equal(branch.permission_mode, 'ask');
    assert.equal(branch.incognito, true);
    const copy = await page(branch.id);
    assert.deepEqual(
      copy.messages.map((m) => m.content),
      ['Elige un color', 'Azul'],
    );
    assert.deepEqual(copy.pending_approvals, []);
    assert.equal(copy.context.temporary_grants, undefined);
    await send(branch.id, 'Prueba otra dirección', 'Verde');
    await assert.rejects(h.agent_session_fork({ session_id: id, message_id: 999999 }), /mensaje/);
    await runtime.shutdown();
    await open();
    assert.deepEqual((await page(id)).messages, original.messages);
    assert.equal((await page(branch.id)).messages.at(-1).content, 'Verde');
    const target = { session_id: id, message_id: original.messages.find((m) => m.content === 'Otro').id };
    await assert.rejects(h.agent_edit_preview({ ...target, message_id: at }), /propio/);
    const review = await h.agent_edit_preview(target);
    const { session: edited } = await h.agent_session_fork({ ...target, edit_revision: review.revision });
    await send(edited.id, 'Uno más claro', 'Celeste');
    assert.deepEqual(
      (await page(edited.id)).messages.map((m) => m.content),
      ['Elige un color', 'Azul', 'Uno más claro', 'Celeste'],
    );
    const ask = () => h.agent_side_chat({ session_id: id, question: '¿Qué color elegiste?' });
    provider.setResponses([
      (context) => {
        assert.match(JSON.stringify(context.messages), /Azul/);
        assert.equal(context.tools?.length ?? 0, 0);
        return fauxAssistantMessage('Azul y rojo');
      },
    ]);
    assert.equal((await ask()).answer, 'Azul y rojo');
    provider.setResponses([
      fauxAssistantMessage([fauxToolCall('fs_write', { path: 'x', content: 'x' })], { stopReason: 'toolUse' }),
    ]);
    await assert.rejects(ask(), /solo lectura/);
    assert.deepEqual((await page(id)).messages, original.messages);
    console.log('[PASS] ramas independientes, edición y chat lateral sin herramientas, incluso al reiniciar');
  } finally {
    await runtime.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
