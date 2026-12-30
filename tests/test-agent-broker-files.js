'use strict';

const { open, createSession, waitFor, waitIdle } = require('./helpers/agent-broker-session');
const { assert, finish } = require('./helpers/harness');
const runtime = require('../electron/agent-runtime');
const { shared } = require('../electron/agent-shared');

async function main() {
  const { fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');

  {
    const { state } = await open([
      ...['primero.txt', 'segundo.txt'].map((path) =>
        fauxAssistantMessage([fauxToolCall('fs_write', { path, content: 'texto' })], { stopReason: 'toolUse' }),
      ),
      fauxAssistantMessage('fin'),
    ]);
    const session = await createSession();
    state.temporary = true;
    let checks = 0;
    shared.securityReviewProvider = async () => ({ verdict: ++checks === 1 ? 'ok' : 'caution' });
    try {
      await runtime.handlers.agent_message_send({ session_id: session.id, content: 'guarda los dos archivos' });
      assert(
        await waitFor(() => shared.approvalReviews.size === 1),
        'la precaución sin motivo también interrumpe el permiso temporal',
      );
      const [first, second] = state.approvals.values();
      assert(
        first.source === 'temporary' && second.status === 'pending',
        'solo la primera escritura usa el permiso temporal',
      );
      const pending = await runtime.handlers.agent_messages_list({ session_id: session.id });
      assert(
        pending.pending_approvals[0]?.security_review?.reason,
        'se explica por qué hace falta revisar la segunda escritura',
      );
      await runtime.handlers.agent_deny({ approval_id: second.id });
      assert((await waitIdle(session.id)) && state.dispatches.length === 1, 'la escritura rechazada no se ejecuta');
    } finally {
      shared.securityReviewProvider = null;
      await runtime.shutdown();
    }
  }

  {
    const calls = ['a.txt', 'b.txt', 'c.txt'].map((path) => fauxToolCall('fs_write', { path, content: path }));
    const { state } = await open([fauxAssistantMessage(calls, { stopReason: 'toolUse' }), fauxAssistantMessage('fin')]);
    const session = await createSession();
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'guarda tres archivos' });
    await waitFor(() => state.approvals.size);
    const [first] = state.approvals.values();
    assert(first.batch?.length === 2, 'una solicitud incluye los tres archivos consecutivos');
    await runtime.handlers.agent_approve({ approval_id: first.id, selected: [first.call_id, calls[2].id] });
    assert(await waitIdle(session.id), 'el grupo se resuelve sin otra interrupción');
    assert(
      [...state.approvals.values()].map((a) => a.status).join() === 'approved,denied,approved' &&
        state.dispatches.length === 2,
      'el archivo excluido nunca se escribe',
    );
    await runtime.shutdown();
  }

  finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
