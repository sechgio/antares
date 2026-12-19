import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const runtime = require('../../electron/agent-runtime');
const { ctx } = require('../../electron/agent-shared');

it('solo omite la apertura automática sin datos y restaura tanto SQLite como el historial anterior', async () => {
  const { hasAgentData } = require('../../electron/agent-import');
  const dir = mkdtempSync(join(tmpdir(), 'agent-idle-'));
  try {
    expect(await hasAgentData(join(dir, 'missing'))).toBe(false);
    expect(await hasAgentData(dir)).toBe(false);
    for (const file of ['sessions.json', 'agent.sqlite', 'future.store']) {
      const path = join(dir, file);
      writeFileSync(path, '{}');
      expect(await hasAgentData(dir)).toBe(true);
      await expect(hasAgentData(path)).rejects.toThrow();
      rmSync(path);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('al reabrir el historial consulta cada combinación de proveedor y modelo una sola vez', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-runtime-startup-'));
  const provider = vi.fn().mockRejectedValue(new Error('Proveedor sin configurar'));
  const options = {
    dir,
    dbPath: join(dir, 'agent.sqlite'),
    skipImport: true,
    bridge: async (method) => (method === 'agent_internal_provider' ? provider() : { tools: [] }),
  };
  try {
    const { harness, SessionsDoc } = await runtime.open(options);
    const sessions = {};
    for (const [id, model] of [
      ['primera', 'modelo-a'],
      ['segunda', 'modelo-a'],
      ['tercera', 'modelo-b'],
    ]) {
      const conv = await harness.createConversation(
        {
          ownership: { kind: 'ownerless' },
          agent: { model: { provider: 'local', modelId: model } },
        },
        ctx(),
      );
      sessions[id] = { id, provider: 'local', model, conversationId: conv.id };
      await conv.submit(
        {
          type: 'write',
          entry: {
            kind: 'pi.user',
            model: [{ role: 'user', content: `Mensaje de ${id}`, timestamp: 1 }],
          },
        },
        ctx(),
      );
    }
    await harness.commit(async (tx) => {
      (await tx.doc(SessionsDoc)).sessions = sessions;
    }, ctx());
    await runtime.shutdown();

    await runtime.open(options);
    expect(provider).toHaveBeenCalledTimes(2);
    const { messages } = await runtime.handlers.agent_messages_page({ session_id: 'segunda' });
    expect(messages.map(({ content }) => content)).toEqual(['Mensaje de segunda']);
  } finally {
    await runtime.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
