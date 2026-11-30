'use strict';

const { channelFor, channelLabel } = require('./agent-channels');
const { clampRetryAfterMs } = require('./agent-http');
const { connectionErrorResult } = require('./cloud-connector-common');
const { shared, bridge, aborted, sessionForConversation, requireSession, dispatchCallId } = require('./agent-shared');
const policyEngine = require('./agent-policy-engine');
const mcpProxy = require('./agent-mcp-proxy');
const { MAX_CALLS_PER_SIGNATURE } = require('./agent-turn-policy');
const { ensureProvider } = require('./agent-provider-registry');
const { redactText: redactTurnSecrets } = require('./turn-log');
const { nativeContext, profileToolFilter, toolEnabled, recordProfileUsage } = require('./agent-tool-registry');
const {
  MAX_TOOL_STEPS,
  LIMIT_NOTE,
  toolBudget,
  turnState,
  callSignature,
  noteSecurityReview,
} = require('./agent-turn-state');

const MAX_REPEATS = 3;

const MAX_RECOVERABLE_FAILURES = 6;

const requiredSkills = new Map();

const UI_ACTION_TOOLS = new Set([
  'cua_click',
  'cua_drag',
  'cua_scroll',
  'cua_type_text',
  'cua_press_key',
  'cua_hotkey',
  'cua_set_value',
  'cua_invoke_menu',
  'cua_bring_to_front',
]);
const DESKTOP_ACTION_TOOLS = new Set([
  'desktop_click',
  'desktop_type',
  'desktop_key',
  'desktop_scroll',
  'desktop_launch',
  'desktop_focus',
]);
const NEVER_AUTO_APPROVE = new Set([
  'mail_send',
  'cua_launch_app',
  'skill_create',
  ...UI_ACTION_TOOLS,
  ...DESKTOP_ACTION_TOOLS,
]);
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

function scopedRulesFor(session, conversationId) {
  return [
    ...(shared.globalScopedRules || []),
    ...((session && session.scoped_rules) || []),
    ...policyEngine.turnRulesFor(conversationId),
  ];
}

function scopedDenyBlock(match) {
  return {
    block:
      `El usuario bloqueó ${match.reason} en las reglas con alcance. ` +
      'No repitas esta acción: pide permiso, cambia la regla en Permisos o propone otra vía.',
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
  } catch {}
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

async function beforeTool(call, api, context) {
  const admitted = await admitToolCall(call, api, context);
  if (admitted.block) return admitted.block;
  const repeated = guardRepetition(admitted, api);
  if (repeated) return repeated;
  const policy = await guardToolPolicy(admitted, api, context);
  if (policy.block) return policy.block;
  if (policy.allow) return undefined;
  return resolveToolApproval(admitted, policy, api, context);
}

function gateBlock(block) {
  return { block };
}

// mcp_call se evalúa como la herramienta MCP real: mismas reglas, permisos y aprobación que una llamada directa.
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

function isWebTool(name) {
  return name.startsWith('web_');
}

function webSessionOpen(call) {
  return call.name === 'web_open' && !!require('./agent-browser').sessionOpenContext(call.arguments || {});
}

function isWebClickRepeat(spec) {
  return spec.name === 'web_click';
}

async function admitToolCall(call, api, context) {
  const enabledName = call.name;
  const mcp = rewriteMcpCall(call);
  if (mcp.block) return mcp;
  call = mcp.call;
  const spec = shared.toolSpecs.get(call.name);
  const rounds = await toolBudget(api, context);
  if (rounds >= MAX_TOOL_STEPS) return gateBlock({ block: LIMIT_NOTE });
  if (!spec) return gateBlock({ block: `Herramienta no disponible para el agente: ${call.name}` });
  const skillId = requiredSkills.get(api.conversationId);
  if (skillId && !(call.name === 'skills_read' && (call.arguments || {}).skill_id === skillId)) {
    return gateBlock({
      block: `Antes de cualquier otra herramienta carga la skill elegida por el usuario con skills_read y skill_id "${skillId}".`,
    });
  }
  const sessionId = await sessionForConversation(api.conversationId, api, context);
  const session = await requireSession(sessionId);
  const trialRead =
    (spec.kind === 'backend' && spec.delegable === true && !spec.gated) ||
    ['task_plan', 'task_report'].includes(call.name);
  if (!trialRead) {
    const { harness, TasksDoc } = shared.state;
    const tasks = (await harness.snapshot(TasksDoc, context))?.tasks || {};
    if (
      Object.values(tasks).some(
        (task) => task.session_id === sessionId && task.status === 'delivering' && task.procedure_trial,
      )
    ) {
      return gateBlock({ block: 'La prueba de un procedimiento solo admite lecturas. Describe cómo ejecutarías este paso.' });
    }
  }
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

function guardRepetition(admitted, api) {
  const { call, spec } = admitted;
  const calls = turnState(api.conversationId).calls;
  const signature = callSignature(call.name, call.arguments);
  let repeated = calls.get(signature);
  if (!repeated) {
    repeated = { count: 0, executions: 0, outcome: undefined, exempt: false };
    calls.set(signature, repeated);
  }
  if (repeated.uncertain) {
    return {
      block:
        `El resultado anterior de ${call.name} quedó incierto y la acción podría haberse aplicado. ` +
        'No la repitas: comprueba el estado con una herramienta de lectura o informa al usuario de qué necesitas para verificarlo.',
    };
  }
  const failing = turnState(api.conversationId).failures.get(call.name);
  if (
    (repeated.recoveries || 0) >= MAX_RECOVERABLE_FAILURES ||
    (failing?.recoveries || 0) >= MAX_RECOVERABLE_FAILURES
  ) {
    return {
      block:
        `Las últimas ${MAX_RECOVERABLE_FAILURES} recuperaciones de ${call.name} no resolvieron el fallo. No la repitas: ` +
        'diagnostica la causa con otra herramienta, cambia de enfoque o informa al usuario de qué te bloquea.',
    };
  }
  if (repeated.count >= MAX_REPEATS && !repeated.exempt) {
    const detail = isWebClickRepeat(spec)
      ? 'sin cambiar de página'
      : !spec.gated || spec.name === 'desktop_observe'
        ? 'con el mismo resultado o error'
        : 'con los mismos argumentos';
    return {
      block:
        `Ya llamaste a ${call.name} ${MAX_REPEATS} veces en este turno ${detail}. No la repitas: ` +
        'cambia de enfoque o informa al usuario de qué te bloquea, qué comprobaste y qué necesitas.',
    };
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
        `(«${failing.message}»). No la repitas: diagnostica la causa con otra herramienta, cambia de enfoque ` +
        'o informa al usuario de qué te bloquea, qué comprobaste y qué necesitas.',
    };
  }
  admitted.repeated = repeated;
  admitted.failing = failing;
  return null;
}

async function guardToolPolicy(admitted, api, context) {
  const { call, spec, session, sessionId, enabledName, childControl, repeated, failing } = admitted;
  if (session.delegation && !childControl && spec.delegable !== true) {
    return gateBlock({ block: 'El agente delegado solo puede usar lecturas idempotentes autorizadas' });
  }
  const retryDelay = Math.max(repeated.retryAt || 0, failing?.retryAt || 0) - Date.now();
  if (retryDelay > 0) {
    await waitResource(context, clampRetryAfterMs(retryDelay));
    if (!childControl && !(await toolEnabled(sessionId, enabledName, context))) {
      return gateBlock({ block: `Herramienta deshabilitada en esta conversación: ${enabledName}` });
    }
  }
  const mode = session.permission_mode || 'auto';
  const rules = { ...shared.globalRules, ...(session.approval_rules || {}) };
  const channel = spec.channel || channelFor(call.name, spec.module);
  const rule = rules[channel];
  const web = isWebTool(call.name);
  const reading = spec.name === 'task_schedule' && (call.arguments || {}).action === 'list';
  const sessionOpen = webSessionOpen(call);
  const scopedRules = scopedRulesFor(session, api.conversationId);
  const mcpIdentity =
    typeof spec.mcp_server === 'string' ? { mcp_server: spec.mcp_server, mcp_tool: spec.mcp_tool } : null;
  if (scopedRules.length) {
    const early = policyEngine.evaluateScoped(
      scopedRules,
      policyEngine.extractTargets(call.name, call.arguments || {}, mcpIdentity || undefined),
    );
    if (early && early.decision === 'deny') return gateBlock(scopedDenyBlock(early));
  }
  if (
    reading ||
    (!spec.gated &&
      !sessionOpen &&
      !(web && (mode === 'ask' || rule !== undefined)) &&
      !(call.name === 'mail_draft' && rule === 'deny'))
  )
    return { allow: true };
  if (rule === 'deny') {
    return gateBlock({
      block:
        `El usuario bloqueó el canal «${channelLabel(channel)}» en esta conversación. ` +
        'No repitas esta acción: pide permiso, cambia la regla en Permisos o propone otra vía.',
    });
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
  return { mode, rule, channel, scopedRules, mcpIdentity, unattendedApps };
}

async function resolveToolApproval(admitted, policy, api, context) {
  const { call, spec, session, sessionId, enabledName } = admitted;
  const { mode, rule, channel, scopedRules, mcpIdentity, unattendedApps } = policy;
  const callId = dispatchCallId(call.id, api.taskId);
  let approval;
  try {
    const approvedContext =
      spec.kind === 'native' ? await nativeContext(spec.name, sessionId, call.arguments || {}) : undefined;
    const scoped = scopedRules.length
      ? policyEngine.evaluateScoped(
          scopedRules,
          policyEngine.extractTargets(call.name, call.arguments || {}, { ...approvedContext, ...mcpIdentity }),
        )
      : null;
    if (scoped && scoped.decision === 'deny') return scopedDenyBlock(scoped);
    ({ approval } = await bridge('agent_internal_approval_ensure', {
      session_id: sessionId,
      call_id: callId,
      method: call.name,
      params: call.arguments || {},
      channel,
      ...(approvedContext ? { context: approvedContext } : {}),
      ...(unattendedApps ? { unattended_apps: unattendedApps } : {}),
    }));
    let autoSource =
      rule === 'allow' && !NEVER_AUTO_APPROVE.has(call.name)
        ? 'rule'
        : mode === 'full' && !NEVER_AUTO_APPROVE.has(call.name) && rule !== 'ask'
          ? 'full'
          : rule !== 'ask' && webAlwaysAllowed(call.name, approvedContext)
            ? 'web'
            : null;
    // Una regla con alcance es más específica que el canal o el modo:
    // ask fuerza revisión manual; allow auto-aprueba incluso herramientas NEVER_AUTO_APPROVE
    // porque el usuario acotó exactamente la operación (comando, ruta, app o dominio).
    if (scoped && scoped.decision === 'ask') autoSource = null;
    else if (scoped && scoped.decision === 'allow') autoSource = 'scoped';
    if (call.name !== 'mail_send' && autoSource && approval.status === 'pending') {
      ({ approval } = await bridge('agent_internal_approval_decide', {
        approval_id: approval.id,
        approve: true,
        source: autoSource,
      }));
    }
    if (!autoSource && approval.status === 'pending') {
      const reviewInput = policyEngine.securityReviewInput(
        call.name,
        call.arguments || {},
        { ...approvedContext, ...mcpIdentity },
        channel,
      );
      if (approval.risk) reviewInput.guard_risk = String(approval.risk).slice(0, 20);
      if (approval.risk_reason) reviewInput.guard_reason = String(approval.risk_reason).slice(0, 160);
      const review = await policyEngine.reviewSecurity(reviewInput, (prompt, _input, reviewOptions) =>
        securityReviewWithModel(session, prompt, context, reviewOptions),
      );
      if (review) {
        review.reason = redactTurnSecrets(review.reason);
        noteSecurityReview(api, call.name, review);
        if (review.verdict === 'block') {
          await bridge('agent_internal_approval_decide', {
            approval_id: approval.id,
            approve: false,
            source: 'reviewer',
          });
          return {
            block: `El revisor de seguridad bloqueó esta acción: ${review.reason || 'riesgo claramente peligroso'}`,
          };
        }
        if (review.verdict === 'caution' && review.reason) shared.approvalReviews.set(approval.id, review);
      }
    }
  } catch (err) {
    return { block: connectionErrorResult(err) || String((err && err.message) || err) };
  }
  shared.approvalsByCall.set(callKey(sessionId, callId), approval.id);
  shared.liveApprovals.add(approval.id);
  require('./agent-projection').notifyChanged(api.conversationId);
  try {
    let current = approval;
    while (current && current.status === 'pending') {
      await waitForDecision(current.id, context);
      if (context && context.abortSignal && context.abortSignal.aborted) throw aborted();
      const next = (await bridge('agent_internal_approval_status', { approval_id: current.id })).approval;
      current = next || { status: 'expired' };
    }
    if (current.status === 'approved') {
      return (await toolEnabled(sessionId, enabledName, context))
        ? undefined
        : { block: `Herramienta deshabilitada en esta conversación: ${enabledName}` };
    }
    if (current.status === 'denied') return { block: 'El usuario rechazó esta acción' };
    return { block: 'La aprobación expiró; vuelve a pedírselo al agente' };
  } finally {
    shared.liveApprovals.delete(approval.id);
    shared.approvalReviews.delete(approval.id);
  }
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

function waitForDecision(approvalId, context) {
  const signal = context && context.abortSignal;
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(aborted());
    let waiters = shared.decisionWaiters.get(approvalId);
    if (!waiters) {
      waiters = new Set();
      shared.decisionWaiters.set(approvalId, waiters);
    }
    const timer = setTimeout(() => done(), 1500);
    const done = () => {
      clearTimeout(timer);
      waiters.delete(done);
      if (!waiters.size) shared.decisionWaiters.delete(approvalId);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => {
      clearTimeout(timer);
      waiters.delete(done);
      if (!waiters.size) shared.decisionWaiters.delete(approvalId);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(aborted());
    };
    waiters.add(done);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function notifyDecision(approvalId) {
  const waiters = shared.decisionWaiters.get(approvalId);
  if (!waiters) return;
  for (const resolve of [...waiters]) resolve();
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
  notifyDecision,
  requireSkill,
  scopedRulesFor,
};
