'use strict';

const { isReadOnlyTool } = require('./agent-script');
const { clampRetryAfterMs } = require('./agent-http');

const TRANSIENT = new Set(['transient', 'connector_temporary_failure', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN']);
const PERMISSION = new Set(['permission', 'EACCES', 'EPERM', 'connection_reauth_required', 'connector_blocked']);
const DEPENDENCY =
  /ModuleNotFoundError|No module named|Cannot find module|dependencia no disponible|externally-managed-environment/i;
const DENIED =
  /permission denied|access denied|acceso denegado|no est[áa] autorizad|el usuario rechazó|policy blocked/i;
const REFLECT =
  'No la repitas. Usa task_reflect y prueba una alternativa local equivalente y autorizada. ' +
  'Explica el cambio en una frase. Si no hay alternativa, entrega lo completado e indica lo pendiente.';
const REFUSED =
  'Falta permiso o se rechazó la acción. No la repitas ni la ejecutes por otra vía. Continúa solo con tareas independientes.';
const CHECK =
  'La acción podría haberse aplicado. No la repitas. Comprueba el estado con una lectura autorizada o indica qué falta verificar.';

function recoveryBlock(data, spec = {}) {
  if (data?.effect_state === 'unknown' || (data?.uncertain === true && (spec.gated || spec.replay_safe !== true)))
    return CHECK;
  if (!data?.error) return;
  if (data.effect_state === 'applied') return 'La acción ya se aplicó. No la repitas. Comprueba el resultado.';
  if (PERMISSION.has(data.code) || DENIED.test(String(data.error))) return REFUSED;
  if (TRANSIENT.has(data.code) && data.attempts >= 2) return REFLECT;
}

function parseFailure(text) {
  if (typeof text !== 'string' || (!text.includes('"error"') && !text.includes('"exit_code"'))) return;
  try {
    const data = JSON.parse(text);
    if (data?.error) return data;
    if (data?.exit_code && data.stderr && DEPENDENCY.test(data.stderr) && !DENIED.test(data.stderr)) return data;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

function failureAdvice(spec, data) {
  if (data.effect_state === 'unknown') data.uncertain = true;
  const stop = recoveryBlock(data, spec);
  if (stop) return stop;
  if (DEPENDENCY.test(String(data.error || data.stderr))) {
    return 'Si está permitido, usa una dependencia disponible o un entorno local aislado. Sin instalación global ni eludir permisos. Comunica el cambio.';
  }
}

async function recoverRead(spec, first, retry) {
  const data = parseFailure(first);
  if (!data) return first;
  const advice = failureAdvice(spec, data);
  if (advice) return JSON.stringify({ ...data, next_action: advice });
  if (!TRANSIENT.has(data.code) || data.uncertain || data.retryable === false) return first;
  if (spec.gated) return JSON.stringify({ ...data, effect_state: 'unknown', uncertain: true, next_action: CHECK });
  if (!isReadOnlyTool(spec) || spec.kind === 'mcp') return first;
  const second = await retry(clampRetryAfterMs(data.retry_after_ms) || 100);
  const failed = parseFailure(second);
  if (!failed) return second;
  failed.attempts = 2;
  const action = failureAdvice(spec, failed);
  return JSON.stringify({ ...failed, ...(action && { next_action: action }) });
}

async function retryDispatch(spec, request, context, api, dispatch, delay) {
  const { beforeTool, waitResource, callKey } = require('./agent-tool-gating');
  const { aborted, dispatchCallId, shared } = require('./agent-shared');
  await waitResource(context, delay);
  const id = api.callId + '#read-retry';
  const child = Object.create(api, { callId: { value: id } });
  const decision = await beforeTool({ id, name: spec.name, arguments: request.params }, child, context);
  if (decision?.block) return JSON.stringify({ error: decision.block, code: 'permission', effect_state: 'none' });
  if (context?.abortSignal?.aborted) throw aborted();
  const callId = dispatchCallId(id, api.taskId);
  const approvalId = shared.approvalsByCall.get(callKey(request.session_id, callId));
  const updated = {
    ...request,
    call_id: callId,
    approval_id: approvalId,
    params: decision?.arguments ?? request.params,
  };
  if (spec.kind === 'native') {
    Object.assign(
      updated,
      await require('./agent-tool-dispatch').toolDispatchContext(spec, updated.session_id, updated.params),
    );
  }
  return dispatch(spec, updated, context, child);
}

function uncertainTransport(spec, err) {
  if (err?.uncertain === true) return true;
  if (!spec.gated || err?.status === 429) return false;
  return TRANSIENT.has(err?.code) || err?.name === 'TimeoutError' || err?.status >= 500;
}

async function reflectFailure(spec, turn, settled, api, context) {
  if (turn.reflection === null) return;
  const data = settled.parsed;
  if (!settled.isError || !data?.code || spec.name === 'task_reflect') return;
  if (data.uncertain || data.effect_state !== 'none' || !['transient', 'invalid_input'].includes(data.code)) return;
  if (!(data.attempts >= 2 || turn.failures.get(spec.name)?.count === 2)) return;
  const { shared, sessionForConversation } = require('./agent-shared');
  const reflect = shared.toolSpecs.get('task_reflect');
  if (!reflect || reflect.kind !== 'backend' || reflect.gated !== false) return;
  const sessionId = await sessionForConversation(api.conversationId, api, context);
  if (!(await require('./agent-tool-registry').toolEnabled(sessionId, reflect.name, context))) return;
  const id = api.callId + '#reflect';
  const child = Object.create(api, { callId: { value: id } });
  const args = {
    unexpected_outcome: 'La operación ' + spec.name + ' falló dos veces (' + data.code + ').',
    next_step:
      'Evita repetir la operación. Prueba una alternativa equivalente y autorizada, explica el cambio y verifica. Si no existe, entrega lo completado.',
  };
  const decision = await require('./agent-tool-gating').beforeTool(
    { name: reflect.name, arguments: args, id },
    child,
    context,
  );
  if (decision?.block) return;
  const result = await require('./agent-tool-execution').executeTool(reflect, args, child, context);
  if (result.isError) return;
  settled.text = JSON.stringify({ ...data, reflected: true, next_action: args.next_step });
}

module.exports = { recoverRead, recoveryBlock, retryDispatch, uncertainTransport, reflectFailure };
