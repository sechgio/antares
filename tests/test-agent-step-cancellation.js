'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const runtime = require('../electron/agent-runtime');
const { conversation, ctx } = require('../electron/agent-shared');

test(
  'detener al cerrar el paso espera su resultado y detener ahora interrumpe sin lanzar el siguiente',
  { timeout: 30000 },
  async () => {
    const { fauxProvider, fauxToolCall, fauxAssistantMessage } = await import('@earendil-works/pi-ai');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'antares-stop-step-'));
    const provider = fauxProvider();
    runtime._internal._providerOverrides.set('faux', provider.provider);
    const calls = [];
    let current;
    const bridge = async (method, params) => {
      if (method === 'agent_internal_tools')
        return {
          tools: [
            {
              name: 'fs_list',
              kind: 'backend',
              gated: false,
              replay_safe: true,
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        };
      if (method === 'agent_internal_dispatch') {
        calls.push(params.call_id);
        current.started.resolve();
        return { result: null, dispatch: { op_id: params.call_id } };
      }
      if (method === 'agent_internal_dispatch_result') {
        if (current.interrupted) {
          current.confirmed = true;
          return { result: '{"uncertain":true}', dispatch: { status: 'uncertain' } };
        }
        return { result: current.released ? '{"files":[]}' : null };
      }
      if (method === 'agent_internal_dispatch_cancel') {
        current.interrupted = true;
        return { cancelled: true, stopping: true };
      }
      if (method === 'agent_internal_provider')
        return { style: 'openai_chat', base_url: 'http://unused', api_key: 'test' };
      if (method === 'agent_internal_approvals_pending') return { approvals: [] };
      if (method === 'agent_internal_approval_ensure') return require('./helpers/manual-approval')(params);
      if (method === 'agent_internal_memory_context') return { context: '' };
      if (method === 'agent_internal_memory_capture_input') return { since_ts: Date.now() };
      if (method === 'agent_internal_mentions') return { modules: [], unknown: [], ambiguous: [] };
      if (method === 'agent_internal_artifacts') return { artifacts: [], questions: [], context: {} };
      if (method === 'agent_internal_activity') return { attention: {} };
      return require('./helpers/session-cleanup')(method);
    };
    try {
      await runtime.open({ dir, dbPath: path.join(dir, 'agent.sqlite'), bridge, skipImport: true, batchWindowMs: 0 });
      const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
      const session_id = session.id;
      await runtime.handlers.agent_tools_set({ session_id, names: ['fs_list'] });
      const list = () => runtime.handlers.agent_messages_list({ session_id });
      const read = () => fauxAssistantMessage([fauxToolCall('fs_list', {})], { stopReason: 'toolUse' });
      await assert.rejects(runtime.handlers.agent_turn_cancel({ session_id, mode: 'invalid' }), /Modo de cancelación/);
      for (const scenario of ['graceful', 'hard', 'escalate']) {
        const mode = scenario === 'graceful' ? 'graceful' : 'hard';
        current = { started: Promise.withResolvers(), released: false, interrupted: false };
        provider.setResponses([read(), read(), fauxAssistantMessage('No debía continuar')]);
        await runtime.handlers.agent_message_send({ session_id, content: 'Lista las carpetas' });
        await current.started.promise;
        const stopping = runtime.handlers.agent_turn_cancel({
          session_id,
          mode: scenario === 'escalate' ? 'graceful' : mode,
        });
        if (scenario !== 'hard') {
          const state = await list();
          assert.equal(state.running, true);
          assert.equal(state.stopping, true);
          if (scenario === 'graceful') current.released = true;
          else assert.equal((await runtime.handlers.agent_turn_cancel({ session_id })).mode, 'hard');
        }
        const result = await stopping;
        assert.equal(result.cancelled, true);
        assert.equal(result.stopping, false);
        assert.equal(current.interrupted, mode === 'hard');
        if (mode === 'hard') assert.equal(current.confirmed, true);
        const final = await list();
        assert.equal(final.running, false);
        assert.equal(final.stopping, false);
        assert.equal(final.messages.at(-1).summary, result.summary);
        assert.match(final.messages.at(-1).content, /Turno detenido/);
        const last = final.messages.flatMap((m) => m.tool_calls ?? []).at(-1);
        assert.equal(last.status, mode === 'hard' ? 'interrupted' : 'done');
        if (mode === 'graceful') assert.match(result.summary, /1 paso/);
      }
      assert.equal(calls.length, 3);
      provider.setResponses([fauxAssistantMessage('Hola.')]);
      await runtime.handlers.agent_message_send({ session_id, content: 'Hola' });
      await (await conversation(session_id)).waitForIdle(ctx());
      assert.equal((await list()).messages.at(-1).content, 'Hola.');
    } finally {
      if (current) current.released = true;
      await runtime.shutdown();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
    }
  },
);
