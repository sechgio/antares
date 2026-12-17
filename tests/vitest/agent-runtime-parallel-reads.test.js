import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const runtime = require('../../electron/agent-runtime');
const { ctx, conversation } = require('../../electron/agent-shared');

let dir;

afterEach(async () => {
  await runtime.shutdown();
  rmSync(dir, { recursive: true, force: true });
});

function rendezvous(first, second) {
  const arrived = new Set();
  const waiting = [];
  return (method) => {
    if (method !== first && method !== second) return null;
    arrived.add(method);
    if (arrived.has(first) && arrived.has(second)) waiting.splice(0).forEach((release) => release());
    return arrived.size === 2 ? Promise.resolve() : new Promise((release) => waiting.push(release));
  };
}

async function openWith(bridge, sessions) {
  dir = mkdtempSync(join(tmpdir(), 'agent-runtime-parallel-'));
  const { harness, SessionsDoc } = await runtime.open({
    dir,
    dbPath: join(dir, 'agent.sqlite'),
    skipImport: true,
    bridge,
  });
  const stored = {};
  for (const [id, provider] of sessions) {
    const conv = await harness.createConversation(
      { ownership: { kind: 'ownerless' }, agent: { model: { provider, modelId: 'modelo' } } },
      ctx(),
    );
    stored[id] = { id, provider, model: 'modelo', conversationId: conv.id };
    await conv.submit(
      { type: 'write', entry: { kind: 'pi.user', model: [{ role: 'user', content: `Hola ${id}`, timestamp: 1 }] } },
      ctx(),
    );
  }
  await harness.commit(async (tx) => {
    (await tx.doc(SessionsDoc)).sessions = stored;
  }, ctx());
}

it('la lista de conversaciones consulta los proveedores a la vez', async () => {
  let providers = null;
  await openWith(
    async (method, params) => {
      if (method !== 'agent_internal_provider') return { tools: [] };
      await providers?.(`${method}:${params.provider}`);
      throw new Error('Proveedor sin configurar');
    },
    [
      ['a', 'uno'],
      ['b', 'dos'],
    ],
  );
  providers = rendezvous('agent_internal_provider:uno', 'agent_internal_provider:dos');
  const { sessions } = await runtime.handlers.agent_sessions_list({});
  expect(sessions.map(({ id }) => id).sort()).toEqual(['a', 'b']);
});

it('abrir una conversación pide aprobaciones y efectos a la vez', async () => {
  let reads = null;
  await openWith(
    async (method) => {
      await reads?.(method);
      if (method === 'agent_internal_provider') throw new Error('Proveedor sin configurar');
      return { tools: [], approvals: [], dispatches: [] };
    },
    [['a', 'uno']],
  );
  const conv = await conversation('a');
  const call = { type: 'toolCall', id: 'call', name: 'test', arguments: {} };
  await conv.submit(
    { type: 'write', entry: { kind: 'pi.assistant', model: [{ role: 'assistant', content: [call], timestamp: 2 }] } },
    ctx(),
  );
  const result = { role: 'toolResult', toolCallId: call.id, toolName: call.name, content: 'ok', timestamp: 3 };
  await conv.submit({ type: 'write', entry: { kind: 'pi.tool-result', model: [result] } }, ctx());
  reads = rendezvous('agent_internal_approvals_pending', 'agent_internal_effects');
  const { messages } = await runtime.handlers.agent_messages_page({ session_id: 'a' });
  expect(messages.map(({ content }) => content)).toEqual(['Hola a', '']);
  expect(messages[1].tool_calls[0].result).toBe('ok');
});
