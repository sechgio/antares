'use strict';

const { channelFor, channelLabel } = require('./agent-channels');
const { clampRetryAfterMs } = require('./agent-http');
const { shared, aborted, sessionForConversation, requireSession } = require('./agent-shared');
const policyEngine = require('./agent-policy-engine');
const mcpProxy = require('./agent-mcp-proxy');
const { MAX_CALLS_PER_SIGNATURE } = require('./agent-turn-policy');
const { computerBlock } = require('./agent-computer-evidence');
const { resolveToolApproval, waitForDecision, notifyDecision } = require('./agent-tool-approval');
const { ensureProvider } = require('./agent-provider-registry');
const { profileToolFilter, toolEnabled, recordProfileUsage } = require('./agent-tool-registry');
const {
  MAX_TOOL_STEPS,
  LIMIT_NOTE,
  turnState,
  callSignature,
  notePermission,
} = require('./agent-turn-state');

const MAX_REPEATS = 3;

const MAX_RECOVERABLE_FAILURES = 6;

const requiredSkills = new Map();

const { UI_ACTION_TOOLS, DESKTOP_ACTION_TOOLS, NEVER_AUTO_APPROVE, resolvePermission } = require('./agent-tool-permissions');
const UNATTENDED_ACTION_TOOLS = new Set(['cua_launch_app', ...UI_ACTION_TOOLS]);
const MAX_UNATTENDED_ACTIONS = 25;

const CHILD_CONTROL_TOOLS = new Set(['agent_wake_parent', 'agent_progress_note', 'agent_room', 'task_report']);

const WEB_AUTO_APPROVE = new Set([
  'web_open',
  'web_back',
  'web_forward',
  'web_reload',
  'web_read',
  'web_find',
  'web_scroll',
  'web_hover',
  'web_screenshot',
  'web_text',
  'web_console',
  'web_network',
  'web_wait',
  'web_handover',
]);

function webAlwaysAllowed(name, context) {
  if (!String(name || '').startsWith('web_') || !context || context.policy_blocked) return false;
  if (!WEB_AUTO_APPROVE.has(String(name))) return false;
  const domain = String(context.domain || '');
  return !!domain && require('./agent-browser-policy').isAlwaysAllowed(domain);
}

function scopedRulesFor(session) {
  return [
    ...(shared.globalScopedRules || []),
    ...((session && session.scoped_rules) || []),
  ];
}

function scopedDenyBlock(match) {
  return {
    block:
      `El usuario bloqueó ${match.reason} en las reglas con alcance. ` +
      'Respeta la restricción. No repitas esta acción ni la ejecutes por otra vía.',
  };
}

const SECURITY_REVIEW_MODEL_IDS = Object.freeze({
  openai: 'gpt-4o-mini',
  anthropic: 'claude-haiku-4-5',
  openrouter: 'openai/gpt-4o-mini',
});

async function securityReviewWithModel(session, prompt, context, reviewOptions = {}) {
  if (shared.securityReviewProvider) return shared.securityReviewProvider(prompt);
  const providerId = session && session.provider;
  const modelId = SECURITY_REVIEW_MODEL_IDS[providerId] || (session && session.model);
  if (!providerId || !modelId) throw new Error('sin modelo para el revisor');
  if (shared.providerOverrides.has(providerId)) throw new Error('proveedor sustituido sin revisor inyectado');
  await ensureProvider(providerId, modelId);
  const model = shared.state.models.getModel(providerId, modelId);
  if (!model) throw new Error('modelo del revisor no disponible');
  const signals = [context && context.abortSignal, reviewOptions && reviewOptions.signal].filter(Boolean);
  const message = await shared.state.models.completeSimple(
    model,
    { messages: [{ role: 'user', content: [{ type: 'text', text: prompt }], timestamp: Date.now() }] },
    { cacheRetention: 'none', maxTokens: 240, signal: signals.length ? AbortSignal.any(signals) : undefined },
  );
  try {
    await recordProfileUsage(session, message);
  } catch { console.warn('No se pudo registrar el consumo del perfil.'); }
  if (message.stopReason !== 'stop') throw new Error(`el revisor no terminó (${message.stopReason})`);
  const text = (message.content || [])
    .filter((block) => block && block.type === 'text')
    .map((block) => block.text || '')
    .join('\n');
  if (!text.trim()) throw new Error('el revisor no devolvió texto');
  return text;
}

async function mailRunAllowsSend(conversationId, context) {
  const { harness } = shared.state;
  const live = await harness.snapshot(shared.deps.pi.LiveDoc, conversationId, context);
  const inputs = live?.run?.inputs || [];
  if (!inputs.length) return false;
  for (const id of inputs) {
    const submission = await harness.submission(id, context);
    const record = submission && (await submission.status(context));
    if (!record || String(record.requestId || '').startsWith('schedule:')) return false;
  }
  return true;
}

function previewBlock(call, turn) {
  if (!turn?.previewOnly) return;
  const spec = shared.toolSpecs.get(call.name);
  if (!turn.planOnly && require('./agent-script').isReadOnlyTool(spec) && !['shell_run', 'script_run'].includes(call.name)) return;
  return { block: 'Modo solo planificar. Entrega la propuesta sin ejecutar acciones. Espera otro mensaje del usuario.' };
}

async function beforeTool(call, api, context) {
  if (require('./agent-task-control').stoppingTurn(api.conversationId)) return { block: 'El usuario pidió detener el turno.' };
  if (call.name !== 'task_plan' || !call.arguments?.updates) return authorizeTool(call, api, context);
  return authorizePlanUpdate(call, api, context);
}

async function authorizePlanUpdate(call, api, context) {
  const id = await sessionForConversation(api.conversationId, api, context);
  const saved = turnState(api.conversationId).currentPlan || await require('./agent-shared').readPlan(id);
  if (!saved) return { block: 'Publica primero el plan completo con goal y steps.' };
  if (call.arguments.steps) return { block: 'Envía steps o updates por separado.' };
  const args = { ...require('./agent-shared').planFromParams(saved), ...call.arguments };
  const result = await authorizeTool({ ...call, arguments: args }, api, context);
  return result?.block ? result : { arguments: args, ...result };
}

async function authorizeTool(call, api, context) {
  const turn = shared.turns.get(api.conversationId);
  const blockedReason = turn?.permissionBlocks?.get(callSignature(call.name, call.arguments));
  if (blockedReason) return { block: blockedReason + ' No repitas esta acción.' };
  if (turn?.rejected?.has(callSignature(call.name, call.arguments))) {
    return { block: 'El usuario ya rechazó esta acción. Sigue su indicación sin volver a solicitarla.' };
  }
  const preview = previewBlock(call, turn) || require('./agent-guidance').revisionBlock(turn, call);
  if (preview) return preview;
  const admitted = await admitToolCall(call, api, context);
  if (admitted.block) return admitted.block;
  const blocked = await guardToolCall(admitted, api, context);
  if (blocked) return blocked;
  const policy = await guardToolPolicy(admitted, api, context);
  if (policy.block) return policy.block;
  if (policy.allow) return undefined;
  return resolveToolApproval(
    { NEVER_AUTO_APPROVE, webAlwaysAllowed, securityReviewWithModel, callKey, waitForDecision, scopedDenyBlock },
    admitted,
    policy,
    api,
    context,
  );
}

function gateBlock(block) {
  return { block };
}

function rewriteMcpCall(call) {
  if (call.name !== mcpProxy.MCP_CALL) return { call };
  const target = mcpProxy.resolveCall([...shared.toolSpecs.values()], call.arguments);
  if (target.error) return gateBlock({ block: target.error });
  return { call: { ...call, name: target.spec.name, arguments: target.args } };
}

async function blockMcpProfileTool(session, enabledName, call) {
  if (enabledName === call.name) return null;
  const allows = await profileToolFilter(session);
  if (allows && !allows(call.name)) {
    return gateBlock({ block: `Herramienta deshabilitada en esta conversación: ${call.name}` });
  }
  return null;
}

function webSessionOpen(call) {
  return call.name === 'web_open' && !!require('./agent-browser').sessionOpenContext(call.arguments || {});
}

function isWebClickRepeat(spec) {
  return spec.name === 'web_click';
}

async function guardToolCall(admitted, api, context) {
  return (await onboardingQuestionBlock(admitted, api, context)) ?? guardRepetition(admitted, api);
}

async function onboardingQuestionBlock({ call, sessionId }, api, context) {
  if (call.name !== 'ask_user') return null;
  const { harness } = shared.state;
  const live = await api.snapshot(shared.deps.pi.LiveDoc, api.conversationId, context);
  const firstQuestion = live?.tools?.find((slot) => slot.name === 'ask_user' && slot.taskId);
  if (call.arguments?.questions?.length === 1 && firstQuestion?.callId === call.id) return null;
  const [input] = live?.run?.inputs || [];
  if (!input) return null;
  const submission = await harness.submission(input, context);
  const record = submission && (await submission.status(context));
  if (record?.requestId === `profile-onboarding:${sessionId}`) {
    return {
      block: 'Haz una sola pregunta por ronda. Usa una llamada a ask_user con un solo elemento en questions y espera la respuesta antes de continuar.',
    };
  }
  return null;
}

function validateDeclaredCall(call) {
  if (call.name === 'mail_send' && call.arguments?.reviewed_message !== undefined) {
    return gateBlock({ block: 'Solo el usuario puede editar el envío.' });
  }
  const declared = shared.toolSpecs.get(call.name);
  if (declared?.inputSchema?.additionalProperties === false && !declared.mcp_server && declared.kind !== 'mcp') {
    const problem = mcpProxy.validate(declared.inputSchema, call.arguments ?? {});
    if (problem) return gateBlock({ block: problem });
  }
  return null;
}

async function admitToolCall(call, api, context) {
  const enabledName = call.name;
  const invalid = validateDeclaredCall(call);
  if (invalid) return invalid;
  const mcp = rewriteMcpCall(call);
  if (mcp.block) return mcp;
  call = mcp.call;
  const spec = shared.toolSpecs.get(call.name);
  const budget = await api.snapshot(shared.state.BudgetDoc, api.conversationId, context);
  if (budget?.rounds >= MAX_TOOL_STEPS) return gateBlock({ block: LIMIT_NOTE });
  if (!spec) return gateBlock({ block: `Herramienta no disponible para el agente: ${call.name}` });
  const skillId = requiredSkills.get(api.conversationId);
  if (skillId && !(call.name === 'skills_read' && (call.arguments || {}).skill_id === skillId)) {
    return gateBlock({
      block: `Antes de cualquier otra herramienta carga la skill elegida por el usuario con skills_read y skill_id "${skillId}".`,
    });
  }
  const sessionId = await sessionForConversation(api.conversationId, api, context);
  const session = await requireSession(sessionId);
  const workBlock = await guardWorkAdmission(session, call, spec, context);
  if (workBlock) return workBlock;
  if (call.name === 'mail_send' && !(await mailRunAllowsSend(api.conversationId, context))) {
    return gateBlock({
      block:
        'Una rutina no puede enviar correo. Guarda el borrador con mail_draft e informa al usuario de que quedó pendiente.',
    });
  }
  const childControl = !!session.delegation && CHILD_CONTROL_TOOLS.has(call.name);
  if (!childControl && !(await toolEnabled(sessionId, enabledName, context))) {
    return gateBlock({ block: `Herramienta deshabilitada en esta conversación: ${enabledName}` });
  }
  const profileBlock = await blockMcpProfileTool(session, enabledName, call);
  if (profileBlock) return profileBlock;
  return { call, enabledName, spec, sessionId, session, childControl };
}

async function guardWorkAdmission(session, call, spec, context) {
  if (session.delegation?.handoff && !['file_read', 'task_report'].includes(call.name))
    return gateBlock({ block: 'El traspaso solo admite leer el PDF asignado y entregar el resultado.' });
  if (['agent_delegate', 'subagent_run'].includes(call.name) && await require('./agent-handoff').passiveMention(session.id))
    return gateBlock({ block: 'La mención solo identifica al Bot.' });
  const trialRead =
    (spec.kind === 'backend' && spec.delegable === true && !spec.gated) ||
    ['task_plan', 'status_set', 'task_reflect', 'task_report'].includes(call.name);
  if (!trialRead) {
    const { harness, TasksDoc } = shared.state;
    const tasks = (await harness.snapshot(TasksDoc, context))?.tasks || {};
    if (
      Object.values(tasks).some(
        (task) => task.session_id === session.id && task.status === 'delivering' && task.procedure_trial,
      )
    ) {
      return gateBlock({ block: 'La prueba de un procedimiento solo admite lecturas. Describe cómo ejecutarías este paso.' });
    }
  }
}

function guardRepetition(admitted, api) {
  const { call, spec } = admitted;
  const turn = turnState(api.conversationId);
  const block = computerBlock(turn, call.name);
  if (block) return { block };
  const calls = turn.calls;
  const signature = callSignature(call.name, call.arguments);
  let repeated = calls.get(signature);
  if (!repeated) {
    repeated = { count: 0, executions: 0, outcome: undefined, exempt: false };
    calls.set(signature, repeated);
  }
  if (repeated.recoveryStop) return { block: repeated.recoveryStop };
  const failing = turnState(api.conversationId).failures.get(call.name);
  if (
    (repeated.recoveries || 0) >= MAX_RECOVERABLE_FAILURES ||
    (failing?.recoveries || 0) >= MAX_RECOVERABLE_FAILURES
  ) {
    return {
      block:
        `Las últimas ${MAX_RECOVERABLE_FAILURES} recuperaciones de ${call.name} no resolvieron el fallo. No la repitas: ` +
        'analiza lo ocurrido con task_reflect y luego diagnostica la causa con otra herramienta, cambia de enfoque ' +
        'o informa al usuario de qué te bloquea.',
    };
  }
  if (repeated.count >= MAX_REPEATS && !repeated.exempt) {
    return blockRepeatedCall(turn, call.name, spec, signature, repeated.failedRead);
  }
  if (repeated.executions >= MAX_CALLS_PER_SIGNATURE) {
    return {
      block:
        `Ya llamaste a ${call.name} ${MAX_CALLS_PER_SIGNATURE} veces en este turno, aun con resultados distintos. ` +
        'No sigas sondeando: resume lo que comprobaste y pide al usuario cómo continuar.',
    };
  }
  if (failing && failing.count >= MAX_REPEATS) {
    return {
      block:
        `Las últimas ${MAX_REPEATS} llamadas a ${call.name} fallaron por la misma causa aunque cambiaste los argumentos ` +
        `(«${failing.message}»). No la repitas: analiza lo ocurrido con task_reflect, diagnostica la causa con otra herramienta, cambia de enfoque ` +
        'o informa al usuario de qué te bloquea, qué comprobaste y qué necesitas.',
    };
  }
  admitted.repeated = repeated;
  admitted.failing = failing;
  return null;
}

function blockRepeatedCall(turn, name, spec, signature, stalled) {
  if (stalled) turn.blockedRead = signature;
  const detail = isWebClickRepeat(spec)
    ? 'sin cambiar de página'
    : !spec.gated || spec.name === 'desktop_observe' || spec.name === 'cua_window_state'
      ? 'con el mismo resultado o error'
      : 'con los mismos argumentos';
  return {
    block:
      `Ya llamaste a ${name} ${MAX_REPEATS} veces en este turno ${detail}. No la repitas: ` +
      (stalled
        ? 'Prueba una vía diferente o explica el bloqueo. Si insistes en esta lectura sin avance, Antares pausará el turno.'
        : 'cambia de enfoque o informa al usuario de qué te bloquea, qué comprobaste y qué necesitas.'),
  };
}

async function guardToolPolicy(admitted, api, context) {
  const { call, spec, session, sessionId, enabledName, childControl, repeated, failing } = admitted;
  if (session.delegation && !childControl && spec.delegable !== true && call.name !== 'agent_report') {
    return gateBlock({ block: 'El agente delegado solo puede usar lecturas idempotentes autorizadas' });
  }
  const retryDelay = Math.max(repeated.retryAt || 0, failing?.retryAt || 0) - Date.now();
  if (retryDelay > 0) {
    await waitResource(context, clampRetryAfterMs(retryDelay));
    if (!childControl && !(await toolEnabled(sessionId, enabledName, context))) {
      return gateBlock({ block: `Herramienta deshabilitada en esta conversación: ${enabledName}` });
    }
  }
  const permission = await require('./agent-routine-safety').routinePermission(
    resolvePermission(spec, session, shared.globalRules, call.arguments, webSessionOpen(call)),
    spec, call.arguments, sessionId, context,
  );
  const { mode, channel, level, source } = permission;
  const record = (decision, reason) => notePermission(api, call.name, permission, decision, reason);
  if (level === 'blocked') {
    record('deny', 'Bloqueo explícito');
    const target = source === 'channel' ? `el canal «${channelLabel(channel)}»` : `la herramienta «${call.name}»`;
    const origin = permission.globalRule === 'deny' ? 'por regla global' : 'en esta conversación';
    return gateBlock({ block: `El usuario bloqueó ${target} ${origin}. No repitas esta acción.` });
  }
  const scopedRules = scopedRulesFor(session);
  const mcpIdentity =
    typeof spec.mcp_server === 'string'
      ? { mcp_server: spec.mcp_server, mcp_tool: spec.mcp_tool, mcp_server_id: spec.mcp_server_id }
      : null;
  const early = scopedRules.length && policyEngine.evaluateScoped(
    scopedRules,
    policyEngine.extractTargets(call.name, call.arguments || {}, mcpIdentity || undefined),
  );
  if (early?.decision === 'deny') {
    record('deny', 'Bloqueo por alcance');
    return gateBlock(scopedDenyBlock(early));
  }
  if (permission.direct && level === 'always_allow' && early?.decision !== 'ask' &&
      !(spec.kind === 'native' && scopedRules.length)) {
    record('allow', 'Operación permitida sin aprobación adicional');
    return { allow: true };
  }
  const unattendedApps = await unattendedAllowlist(api, context, mode, spec);
  if (unattendedApps && DESKTOP_ACTION_TOOLS.has(call.name)) {
    return gateBlock({
      block:
        'En un encargo programado las acciones desktop_* no se aprueban porque no identifican la aplicación. ' +
        'Usa cua_launch_app y las herramientas cua_* sobre una app de la lista blanca del encargo.',
    });
  }
  if (unattendedApps && UNATTENDED_ACTION_TOOLS.has(call.name)) {
    const turn = turnState(api.conversationId);
    turn.uiActions = (turn.uiActions || 0) + 1;
    if (turn.uiActions > MAX_UNATTENDED_ACTIONS) {
      return gateBlock({
        block:
          `Alcanzaste el techo de ${MAX_UNATTENDED_ACTIONS} acciones sobre apps de este encargo programado. ` +
          'Detente e informa de lo hecho y de lo que quedó pendiente.',
      });
    }
  }
  return { ...permission, scopedRules, mcpIdentity, unattendedApps, record };
}

function initialToolDecision(call, spec, mode, rule) {
  const channel = spec.channel || channelFor(call.name, spec.module);
  const policy = resolvePermission({ ...spec, name: call.name }, { permission_mode: mode },
    { [channel]: rule }, call.arguments, webSessionOpen(call));
  if (policy.level === 'blocked') return 'deny';
  return policy.direct && policy.level === 'always_allow' ? 'allow' : null;
}

function referencePolicyAllows(session, name, spec, target) {
  const permission = resolvePermission({ ...spec, name }, session, shared.globalRules);
  if (!['always_allow', 'auto_review'].includes(permission.level)) return false;
  const args = { path: target };
  const scoped = policyEngine.evaluateScoped(scopedRulesFor(session), policyEngine.extractTargets(name, args));
  return (
    (!scoped || scoped.decision === 'allow') &&
    permission.direct
  );
}

function callKey(sessionId, callId) {
  return `${sessionId}:${callId}`;
}

async function unattendedAllowlist(api, context, mode, spec) {
  if (mode === 'ask' || !spec.gated) return null;
  const submissionId = shared.turnRuns.get(api.conversationId);
  if (!submissionId) return null;
  return shared.unattendedApps.get(submissionId) || null;
}

function waitResource(context, delayMs = 400) {
  const signal = context && context.abortSignal;
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(aborted());
    const onAbort = () => {
      clearTimeout(timer);
      reject(aborted());
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function requireSkill(conversationId, skillId) {
  if (skillId) requiredSkills.set(conversationId, skillId);
  else requiredSkills.delete(conversationId);
}

module.exports = {
  callKey,
  waitResource,
  waitForDecision,
  requiredSkills,
  UI_ACTION_TOOLS,
  CHILD_CONTROL_TOOLS,
  beforeTool,
  WEB_AUTO_APPROVE,
  NEVER_AUTO_APPROVE,
  initialToolDecision,
  referencePolicyAllows,
  notifyDecision,
  requireSkill,
  scopedRulesFor,
};
