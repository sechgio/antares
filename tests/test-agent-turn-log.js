'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { assert, finish, stubModule } = require('./helpers/harness');
stubModule('electron/agent-cua.js', { TOOLS: new Map(), run: async () => ({}), approvalContext: () => ({}), close: () => {} });
stubModule('electron/agent-browser.js', { ...require('../electron/agent-browser'), TOOLS: {} });
const runtime = require('../electron/agent-runtime');

const LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-turn-log-'));
process.env.TURN_LOG_PATH = path.join(LOG_DIR, 'turns.jsonl');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await sleep(120);
  }
  return false;
}

async function waitIdle(sessionId, timeoutMs = 15000) {
  return waitFor(async () => !(await runtime.handlers.agent_turn_status({ session_id: sessionId })).running, timeoutMs);
}

function makeBridge() {
  const state = { dispatches: [], approvals: [], reflections: [], seq: 0, workspace: null };
  const bridge = async (method, params) => {
    switch (method) {
      case 'agent_internal_tools':
        return {
          tools: [
            { name: 'canvas_list', description: 'Lista documentos de Canvas', gated: false, kind: 'backend', inputSchema: require('./helpers/agent-tool-schema').probeSchema({ paso: 'integer' }) },
            { name: 'task_plan', description: 'Declara el plan del turno', gated: false, kind: 'backend', inputSchema: require('./helpers/agent-tool-schema').backendSchema('task_plan') },
            { name: 'shell_run', description: 'Ejecuta un comando', gated: true, kind: 'backend', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
          ],
        };
      case 'agent_internal_provider':
        return { provider: params.provider, style: 'openai_chat', base_url: 'http://x', api_key: 'k', auth_type: 'api_key', extra_headers: {}, default_model: 'faux-1' };
      case 'agent_internal_dispatch': {
        const existing = state.dispatches.find((d) => d.session_id === params.session_id && d.call_id === params.call_id);
        if (existing) return { result: existing.result, dispatch: existing };
        const result = params.name === 'task_plan'
          ? JSON.stringify({ ok: true, remaining: ['paso pendiente'] })
          : JSON.stringify({ ok: true, tool: params.name });
        const record = { session_id: params.session_id, call_id: params.call_id, status: 'succeeded', result };
        state.dispatches.push(record);
        return { result: record.result, dispatch: record };
      }
      case 'agent_internal_effects':
        return { dispatches: state.dispatches };
      case 'agent_internal_dispatch_result':
        return { result: null };
      case 'agent_internal_dispatch_cancel':
        return { cancelled: false };
      case 'agent_internal_approval_ensure': {
        let approval = state.approvals.find((item) => item.session_id === params.session_id && item.call_id === params.call_id);
        if (!approval) {
          approval = {
            id: `approval_${++state.seq}`,
            session_id: params.session_id,
            call_id: params.call_id,
            method: params.method,
            params: params.params || {},
            channel: params.channel,
            status: 'pending',
            created_at: Date.now(),
            decided_at: null,
          };
          state.approvals.push(approval);
        }
        return { approval };
      }
      case 'agent_internal_approval_status': {
        const approval = state.approvals.find((item) => item.id === params.approval_id);
        return { approval };
      }
      case 'agent_internal_approval_decide': {
        const approval = state.approvals.find((item) => item.id === params.approval_id);
        if (!approval) throw new Error('approval no encontrado');
        approval.status = params.approve ? 'approved' : 'denied';
        approval.source = params.source;
        approval.decided_at = Date.now();
        return { approval };
      }
      case 'agent_internal_approvals_pending':
        return { approvals: state.approvals.filter((item) => item.status === 'pending') };
      case 'agent_internal_mentions':
        return { modules: [], unknown: [], ambiguous: [] };
      case 'agent_internal_memory_context':
        return { context: '', items: [] };
      case 'agent_internal_memory_capture':
        if (params.reflection) state.reflections.push(params.reflection);
        return { saved: 1 };
      case 'agent_internal_artifacts':
        return { artifacts: [], questions: [], context: { workspace: state.workspace } };
      case 'agent_internal_activity':
        return { attention: {} };
      default:
        throw new Error(`bridge desconocido: ${method}`);
    }
  };
  return { bridge, state };
}

function loggedTurns() {
  return fs.readFileSync(process.env.TURN_LOG_PATH, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.kind !== 'db_op');
}

async function main() {
  const { MemoryStorage } = await import('@earendil-works/pi-durable');
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');
  const { bridge, state } = makeBridge();
  await runtime.open({ storage: new MemoryStorage(), bridge, skipImport: true });
  const faux = fauxProvider();
  runtime._internal._providerOverrides.set('faux', faux.provider);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('canvas_list', {})], { stopReason: 'toolUse' }),
    fauxAssistantMessage('Listado listo'),
    fauxAssistantMessage('hecho'),
    fauxAssistantMessage('falla', { stopReason: 'error', errorMessage: 'proveedor caido' }),
  ]);

  {
    state.workspace = String.raw`C:\proyecto`;
    const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'Lista documentos de Canvas' });
    assert(await waitIdle(session.id), 'el turno con herramienta termina');

    const turns = loggedTurns();
    assert(turns.length === 1, 'el turno completado escribe exactamente una entrada');
    const [entry] = turns;
    assert(entry.status === 'ok', 'un turno sin error se registra como ok');
    assert(entry.session_id === session.id, 'la entrada lleva el session_id de la conversación');
    assert(entry.agent === 'faux/faux-1', 'la entrada lleva proveedor/modelo como agent');
    assert(entry.turn_id.startsWith('turn_'), 'cada entrada tiene turn_id');
    assert(await waitFor(() => state.reflections.some(row => row.turn_id === entry.turn_id &&
      row.outcome === 'requiere_accion' && row.tools.includes('canvas_list'))),
    'el cierre sin verificar guarda la reflexión junto al turno con las herramientas usadas');
    assert(entry.input_summary === 'Lista documentos de Canvas', 'input_summary toma el texto del usuario');
    assert(!entry.input_summary.includes(state.workspace), 'el resumen del usuario excluye el contexto de la carpeta de trabajo');
    state.workspace = null;
    assert(entry.output_summary === 'Listado listo', 'output_summary toma la respuesta final');
    assert(entry.error === null, 'un turno ok no lleva error');
    assert(Array.isArray(entry.tool_calls) && entry.tool_calls.length === 1, 'la llamada de herramienta queda registrada');
    const [call] = entry.tool_calls;
    assert(call.name === 'canvas_list' && call.applied === true, 'la llamada aplicó');
    assert(call.verified && call.verified.kind === 'capture' && /"ok":true/.test(call.verified.value),
      'la llamada guarda el resultado capturado como evidencia, no solo «se llamó»');
    assert(entry.started_at <= entry.ended_at, 'el intervalo del turno es coherente');

    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'mi clave es password=supersecreto1' });
    assert(await waitIdle(session.id), 'el turno con secreto termina');

    const turnsAfterSecret = loggedTurns();
    assert(turnsAfterSecret.length === 2, 'cada turno añade una línea');
    const secretEntry = turnsAfterSecret[1];
    assert(secretEntry.session_id === session.id, 'el segundo turno es de la misma sesión');
    assert(secretEntry.input_summary === 'mi clave es password=[redacted]', 'el secreto del input se redacta');
    assert(!JSON.stringify(secretEntry).includes('supersecreto1'), 'el secreto nunca llega al log');
  }

  {
    const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'rompe' });
    assert(await waitIdle(session.id), 'el turno con error de proveedor termina');

    const turns = loggedTurns();
    assert(turns.length === 3, 'el turno con error añade su línea');
    const failed = turns[2];
    assert(failed.status === 'error', 'un turno con error del proveedor se registra como error');
    assert(/caido/.test(failed.error || ''), 'la entrada conserva la causa del error');
    assert(failed.output_summary === 'falla', 'output_summary conserva la respuesta parcial');
    assert(Array.isArray(failed.tool_calls) && failed.tool_calls.length === 0, 'sin llamadas de herramienta el array queda vacío');
  }

  {
    const before = loggedTurns().length;
    const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('task_plan', { goal: 'Completa el encargo', steps: [{ title: 'Único paso', status: 'pending' }] })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('cierro sin verificar el plan'),
      fauxAssistantMessage('Falta verificar el resultado.'),
    ]);
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'haz el encargo' });
    const pendingPlan = () => state.approvals.find((item) => item.session_id === session.id && item.method === 'task_plan');
    assert(await waitFor(() => pendingPlan()?.status === 'pending'), 'Otros exige aprobación para el plan');
    await runtime.handlers.agent_approve({ approval_id: pendingPlan().id });
    assert(await waitIdle(session.id), 'el turno con plan-check termina');

    const turns = loggedTurns();
    assert(turns.length === before + 1, 'la comprobación conserva una sola entrada por turno');
    const turn = turns[before];
    assert(turn.status === 'ok' && turn.tool_calls.length === 1, 'el cierre conserva el resultado y el trabajo anterior');
    assert(turn.input_summary === 'haz el encargo', 'el registro conserva el encargo del usuario');
    assert(turn.output_summary.startsWith('Falta verificar el resultado.'), 'el registro conserva el cierre después de la comprobación');
  }

  {
    const before = loggedTurns().length;
    const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    faux.setResponses([
      ...Array.from({ length: 40 }, (_, i) => fauxAssistantMessage([fauxToolCall('canvas_list', { paso: i })], { stopReason: 'toolUse' })),
      fauxAssistantMessage([fauxToolCall('canvas_list', { paso: 40 })], { stopReason: 'toolUse' }),
    ]);
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'agota el presupuesto' });
    assert(await waitIdle(session.id, 30000), 'el turno pausado por presupuesto termina');

    const turns = loggedTurns();
    assert(turns.length === before + 1, 'la pausa escribe una única entrada');
    const paused = turns[before];
    assert(paused.status === 'failed', 'el turno pausado por presupuesto se registra como failed');
    assert(paused.tool_calls.length === 40, 'la entrada conserva las llamadas acumuladas del turno');
    const chat = await runtime.handlers.agent_messages_list({ session_id: session.id });
    assert(chat.messages.at(-1).outcome === 'requiere_accion', 'el chat identifica la pausa como pendiente');
    assert(paused.input_summary === 'agota el presupuesto', 'la entrada pausada es del turno interrumpido');

    faux.setResponses([fauxAssistantMessage('reanudado y listo')]);
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'sigue' });
    assert(await waitIdle(session.id), 'el turno siguiente termina');

    const after = loggedTurns();
    assert(after.length === before + 2, 'el turno siguiente añade su propia entrada');
    const fresh = after[before + 1];
    assert(fresh.status === 'ok' && fresh.tool_calls.length === 0, 'el turno siguiente no hereda llamadas del pausado');
    assert(fresh.input_summary === 'sigue', 'el turno siguiente registra su propio input');
    assert(fresh.turn_id !== paused.turn_id, 'el turno siguiente lleva turn_id propio');
  }

  {
    const before = loggedTurns().length;
    const shellDispatches = () => state.dispatches.filter((dispatch) => dispatch.result && dispatch.result.includes('shell_run')).length;
    const shellBefore = shellDispatches();
    runtime._internal.shared.securityReviewProvider = async () =>
      '{"verdict":"block","reason":"borra datos; password=supersecreto2"}';
    const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('shell_run', { command: 'rm -rf /' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('No lo ejecuté'),
    ]);
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'borra todo' });
    assert(await waitIdle(session.id), 'el turno bloqueado por el revisor termina');
    const approval = state.approvals.find((item) => item.session_id === session.id && item.method === 'shell_run');
    assert(approval && approval.status === 'denied' && approval.source === 'reviewer', 'block cierra la aprobación como denegada por el revisor');
    assert(shellDispatches() === shellBefore, 'block impide el dispatch de la acción');
    const entry = loggedTurns()[before];
    const review = entry && entry.security_reviews && entry.security_reviews[0];
    assert(review && review.method === 'shell_run' && review.verdict === 'block', 'el veredicto block queda en el turn-log');
    assert(!JSON.stringify(entry).includes('supersecreto2'), 'la razón del revisor se redacta en el turn-log');
    runtime._internal.shared.securityReviewProvider = null;
  }

  {
    const before = loggedTurns().length;
    runtime._internal.shared.securityReviewProvider = async () =>
      '{"verdict":"caution","reason":"puede modificar archivos; password=supersecreto3"}';
    const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('shell_run', { command: 'echo caution' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Ejecutado con permiso'),
    ]);
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'ejecuta echo' });
    const pendingSeen = await waitFor(async () =>
      state.approvals.some((item) => item.session_id === session.id && item.method === 'shell_run' && item.status === 'pending'),
    );
    assert(pendingSeen, 'caution no auto-aprueba ni bloquea: la aprobación sigue esperando al usuario');
    const pending = state.approvals.find((item) => item.session_id === session.id && item.method === 'shell_run');
    const snapshot = await runtime.handlers.agent_messages_list({ session_id: session.id });
    const projected = (snapshot.pending_approvals || []).find((item) => item.id === pending.id);
    assert(
      projected && projected.security_review && projected.security_review.verdict === 'caution',
      'la tarjeta pendiente recibe la anotación del revisor',
    );
    assert(!JSON.stringify(projected).includes('supersecreto3'), 'la anotación visible de la tarjeta redacta secretos');
    await runtime.handlers.agent_approve({ approval_id: pending.id });
    assert(await waitIdle(session.id), 'el turno con caution aprobado manualmente termina');
    assert(
      state.dispatches.some((dispatch) => dispatch.session_id === session.id && dispatch.result.includes('shell_run')),
      'la aprobación humana después de caution ejecuta la acción',
    );
    const entry = loggedTurns()[before];
    assert(
      entry.security_reviews && entry.security_reviews.some((review) => review.verdict === 'caution'),
      'el veredicto caution queda en el turn-log',
    );
    runtime._internal.shared.securityReviewProvider = null;
  }

  {
    const before = loggedTurns().length;
    runtime._internal.shared.securityReviewProvider = async () => {
      throw new Error('proveedor caído');
    };
    const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('shell_run', { command: 'echo fallback' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Ejecutado tras aprobar'),
    ]);
    await runtime.handlers.agent_message_send({ session_id: session.id, content: 'ejecuta otro echo' });
    const pendingSeen = await waitFor(async () =>
      state.approvals.some((item) => item.session_id === session.id && item.method === 'shell_run' && item.status === 'pending'),
    );
    assert(pendingSeen, 'el revisor caído deja la aprobación humana intacta');
    const pending = state.approvals.find((item) => item.session_id === session.id && item.method === 'shell_run');
    await runtime.handlers.agent_approve({ approval_id: pending.id });
    assert(await waitIdle(session.id), 'el turno con revisor caído termina tras la aprobación manual');
    assert(
      state.dispatches.some((dispatch) => dispatch.session_id === session.id && dispatch.result.includes('shell_run')),
      'el revisor caído no impide la acción aprobada por el usuario',
    );
    const entry = loggedTurns()[before];
    assert(!entry.security_reviews, 'el revisor caído no inventa un veredicto en el turn-log');
    runtime._internal.shared.securityReviewProvider = null;
  }

  const { noteTurnStart, noteToolResult, closeTurnLog } = require('../electron/agent-turn-state');
  for (const [incognito, name] of [[true, 'canvas_list'], [false, 'memory_read']]) {
    const api = { conversationId: 'privacy-' + name };
    await noteTurnStart(api, [{ role: 'user', content: 'private-input' }], 'private', { incognito });
    noteToolResult(api, name, 'private-result', false);
    await closeTurnLog({ stopReason: 'stop', content: 'private-reply' }, api);
    const entry = loggedTurns().at(-1);
    assert(entry.status === 'ok', 'un resultado privado verificado conserva su estado');
    assert(!JSON.stringify(entry).includes('private-'), 'el turno privado no incluye texto del usuario ni del bot');
  }

  await runtime.shutdown();
  fs.rmSync(LOG_DIR, { recursive: true, force: true });
  finish();
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
