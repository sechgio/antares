'use strict';

const crypto = require('node:crypto');
const outputs = require('./agent-tool-outputs');
const { resolvePermission } = require('./agent-tool-permissions');
const { channelFor } = require('./agent-channels');
const { clampRetryAfterMs, redactToolResult } = require('./agent-http');
const { connectionErrorResult } = require('./cloud-connector-common');
const { recoverRead, recoveryBlock, retryDispatch } = require('./agent-method-recovery');
const script = require('./agent-script');
const { validatePlanEvidence } = require('./agent-plan-evidence');
const { failedRead } = require('./agent-turn-policy');
const {
  countsAsObservation, effectTarget, invalidateEditedReceipts, observesOtherFile, recordOutputEvidence,
  tracksGenericEffect,
} = require('./agent-output-evidence');
const { observesResult, progressContent, recordComputerResult, unconfirmedResult } = require('./agent-computer-evidence');
const {
  shared,
  aborted,
  conversation,
  profiles,
  validation,
  sessionForConversation,
  planFromParams,
  savePlan,
  requireSession,
  dispatchCallId,
} = require('./agent-shared');
const mcpProxy = require('./agent-mcp-proxy');
const { resolvePortableProfile } = require('./agent-profiles');
const {
  nativeTools,
  profileFilter,
  profileToolFilter,
  profileBudget,
  usageRoutine,
  toolEnabled,
} = require('./agent-tool-registry');
const { turnState, noteToolResult, noteDiscoveryStep, restoreDiscovery, withinDiscoveryBudget, callSignature, errorSignature, blockModelFallback } = require('./agent-turn-state');
const { requiredSkills, UI_ACTION_TOOLS, CHILD_CONTROL_TOOLS, beforeTool, callKey } = require('./agent-tool-gating');
const { searchSessions, dispatchAndWait, dispatchMeta, dispatchNative, dispatchCatalogTool, toolDispatchContext } = require('./agent-tool-dispatch');

const META_READS = new Map([
  ['agent_check', (args, id) => require('./agent-tasks').checkDelegations(args, id)],
  ['agent_transcript', (args, id) => require('./agent-tasks').readTranscript(args, id)],
  ['agent_read', require('./agent-delegation-lookup').readDelegation],
  ['sessions_search', searchSessions],
  ['session_read_turns', require('./agent-session-history').readSessionTurns],
]);
const REPLAY_SAFE_EFFECTS = new Set([...CHILD_CONTROL_TOOLS, 'agent_delegate', 'agent_message', 'agent_stop']);


async function resolveProfile(name) {
  const wanted = String(name || '').trim();
  if (!wanted) return null;
  const saved = Object.values(await profiles());
  const exact = saved.find((profile) => profile.id === wanted);
  const matches = saved.filter(
    (profile) =>
      String(profile.name || '')
        .trim()
        .toLowerCase() === wanted.toLowerCase(),
  );
  return exact || (matches.length === 1 ? matches[0] : null);
}

async function executeTool(spec, args, api, context) {
  const sessionId = await sessionForConversation(api.conversationId, api, context);
  const session = await requireSession(sessionId);
  const blocked = await rejectBlockedExecution(spec, args, api, context, sessionId, session);
  if (blocked) return blocked;
  const dispatched = await dispatchWithinCardLimit(spec, args, sessionId, api, context);
  const design = require('./agent-design-tools');
  const settled = await design.withFit(spec, args, sessionId, await settleTaskPlanResult(spec, args, api, sessionId, dispatched.text));
  const image = await rememberToolOutcome(spec, args, api, context, settled);
  const recorded = recordToolHooks(session, spec, api, settled.isError);
  const warning = [settled.planWarning, design.missingImageNote(spec, settled.isError, image)].filter(Boolean).join('\n\n');
  const text = outputs.previewForTool(spec.name, shared.state, sessionId, settled);
  return assembleToolContent(recorded.pre, text, warning, image, recorded.post, settled.isError, dispatched.control);
}
async function rejectBlockedExecution(spec, args, api, context, sessionId, session) {
  const childControl = !!session.delegation && CHILD_CONTROL_TOOLS.has(spec.name);
  if (!childControl && !(await toolEnabled(sessionId, spec.name, context))) {
    const text = `Herramienta deshabilitada en esta conversación: ${spec.name}`;
    noteToolResult(api, spec.name, text, true);
    return { content: [{ type: 'text', text }], isError: true };
  }
  const syntaxError = ['page_create', 'living_ui_render'].includes(spec.name) && require('./agent-pages').scriptSyntaxError((args || {}).script);
  if (syntaxError) {
    const text = `La página no se creó: el script tiene un error de sintaxis: ${syntaxError}. Corrígelo y vuelve a llamar a ${spec.name}.`;
    noteToolResult(api, spec.name, text, true);
    return { content: [{ type: 'text', text }], isError: true };
  }
  return null;
}
async function dispatchWithinCardLimit(spec, args, sessionId, api, context) {
  const dispatch = () => dispatchWithOverlay(spec, args, sessionId, api, context);
  if (spec.name !== 'living_ui_render') return dispatch();
  const turn = turnState(api.conversationId);
  turn.livingCards ??= 0;
  if (turn.livingCards >= 2) return { text: JSON.stringify({ error: 'Máximo de dos tarjetas interactivas por turno' }) };
  turn.livingCards++;
  try {
    const result = await dispatch();
    if (executionFailed(spec, JSON.parse(result.text))) turn.livingCards--;
    return result;
  } catch (error) {
    turn.livingCards--;
    throw error;
  }
}

async function dispatchWithOverlay(spec, args, sessionId, api, context) {
  const uiAction = UI_ACTION_TOOLS.has(spec.name);
  if (uiAction) require('./agent-overlay').showOverlay(sessionId, turnState(api.conversationId).uiRect);
  let text, control;
  try {
    ({ text, control } = await redactToolResult(spec, sessionId, await dispatchTool(spec, args, sessionId, api, context)));
  } catch (err) {
    text = connectionErrorResult(err);
    if (!text) {
      noteToolResult(api, spec.name, `error: ${(err && err.message) || err}`, true);
      throw err;
    }
  } finally {
    if (uiAction) require('./agent-overlay').hideOverlay(sessionId);
  }
  return { text, control };
}
function executionFailed(spec, result) {
  return script.toolFailure(result) || (spec.name.startsWith('cua_') && result?.effect === 'refused');
}

async function checkPlan(plan, turn, sessionId) {
  return require('./agent-guidance').revisionError(turn, plan) || validatePlanEvidence(plan, turn, sessionId);
}

async function publishPlan(api, sessionId, plan) {
  const turn = turnState(api.conversationId);
  turn.currentPlan = plan;
  turn.revisePlan = false;
  return savePlan(sessionId, plan);
}

async function settleTaskPlanResult(spec, args, api, sessionId, text) {
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {}
  const rect = parsed && (Array.isArray(parsed.window_rect) ? parsed.window_rect : parsed.window && Array.isArray(parsed.window.rect) ? parsed.window.rect : null);
  if (rect) turnState(api.conversationId).uiRect = rect;
  if (spec.name === 'task_plan' && parsed && !script.toolFailure(parsed)) {
    const refError = await checkPlan(parsed.plan || args, turnState(api.conversationId), sessionId);
    if (refError) {
      parsed = { error: refError };
      text = JSON.stringify(parsed);
    }
  }
  const isError = executionFailed(spec, parsed);
  text = require('./agent-artifact-criteria').includeAudit(spec, isError, parsed, text);
  if (spec.name === 'skills_read' && !isError) {
    require('./agent-skill-usage').read(turnState(api.conversationId), args?.skill_id, parsed);
    if (requiredSkills.get(api.conversationId) === args?.skill_id) requiredSkills.delete(api.conversationId);
  }
  if (spec.name === 'task_plan' && !isError && parsed && Array.isArray(parsed.remaining)) {
    const turn = turnState(api.conversationId);
    turn.remaining = parsed.remaining.map(String);
    turn.failed = Array.isArray(parsed.failed) ? parsed.failed.map(String) : [];
    turn.planNext = typeof parsed.next_step === 'string' ? parsed.next_step : null;
    turn.planPublished = true;
  }
  let planWarning = '';
  if (spec.name === 'task_plan' && !isError) {
    const plan = planFromParams(parsed && parsed.plan) || planFromParams(args);
    if (plan && !(await publishPlan(api, sessionId, plan))) {
      planWarning = 'El plan se publicó en la conversación, pero no se pudo guardar su respaldo persistente; ' + 'la próxima lectura lo reconstruirá desde el historial.';
    }
  }
  return { text, parsed, isError, planWarning };
}
async function trackToolProgress(spec, args, api, context, parsed, isError) {
  const image = await outputs.attachToolImage(spec, api, context, parsed, isError, shared.state.models);
  const turn = turnState(api.conversationId);
  if (turn.discoverySteps === undefined) await restoreDiscovery(turn, api, context);
  turn.toolSeq = (turn.toolSeq || 0) + 1;
  noteDiscoveryStep(turn, countsAsObservation(spec), spec.kind === 'meta');
  recordComputerResult(turn, spec.name, args, parsed);
  require('./agent-turn-outcome').observeTool(turn, spec, args, parsed, isError);
  turn.reflection?.calls.push({ name: spec.name, failed: isError, id: dispatchCallId(api.callId, api.taskId) });
  invalidateEditedReceipts(turn, spec, args, parsed);
  if (!isError) {
    if (tracksGenericEffect(spec, turn, args)) {
      turn.lastEffectSeq = turn.toolSeq;
      turn.effects = (turn.effects || 0) + 1;
      turn.effectTarget = effectTarget(parsed);
    }
    if (observesResult(spec, parsed) && !turn.computerChecks?.size && !observesOtherFile(turn.effectTarget, args, parsed)) {
      turn.lastObserveSeq = turn.toolSeq;
    }
  }
  return { image, turn };
}
function accountCallSignature(spec, args, turn, parsed, text, isError, image) {
  const calls = turn.calls;
  const signature = callSignature(spec.name, args);
  let repeated = calls.get(signature);
  if (!repeated) {
    repeated = { count: 0, executions: 0, outcome: undefined, exempt: false };
    calls.set(signature, repeated);
  }
  repeated.executions += 1;
  const trackOutcome = !spec.gated || ['desktop_observe', 'web_click', 'cua_window_state'].includes(spec.name);
  const progress = progressContent(spec.name, parsed, text, image);
  const hash = crypto.createHash('sha256').update(progress).digest('hex');
  const changed = !trackOutcome || repeated.outcome !== hash;
  noteWorkProgress(turn, spec, !isError && !unconfirmedResult(parsed) && changed);
  repeated.recoveryStop = recoveryBlock(parsed, spec);
  const exempt = !!(!spec.gated && spec.replay_safe === true && isError && parsed && typeof parsed === 'object' && (parsed.retryable === true || parsed.recoverable === true) && parsed.uncertain !== true );
  if (exempt) {
    repeated.exempt = true;
    repeated.count = 0;
    repeated.recoveries = (repeated.recoveries || 0) + 1;
    repeated.retryAt = Date.now() + clampRetryAfterMs(parsed.retry_after_ms);
  } else if (trackOutcome && repeated.outcome !== undefined && repeated.outcome !== hash) {
    repeated.count = 1;
    repeated.exempt = false;
  } else {
    repeated.count = (repeated.count || 0) + 1;
    repeated.exempt = false;
  }
  repeated.failedRead = failedRead(spec, parsed, isError, exempt);
  if (trackOutcome) repeated.outcome = hash;
  if (!isError) {
    repeated.recoveries = 0;
    repeated.retryAt = 0;
  }
  return { repeated, exempt };
}
function noteWorkProgress(turn, spec, progressed) {
  if (!progressed) return;
  turn.roundProgress = true;
  if (spec.name !== 'task_plan' && (countsAsObservation(spec) ? withinDiscoveryBudget(turn) : spec.gated)) turn.roundWorkProgress += 1;
}
function rememberToolFailure(spec, api, parsed, text, isError, exempt, repeated) {
  const failures = turnState(api.conversationId).failures;
  if (!isError) {
    failures.delete(spec.name);
  } else {
    const message = String(typeof parsed.error === 'string' ? parsed.error : (parsed.error && parsed.error.message) || parsed.message || text);
    const key = errorSignature(message);
    const previous = failures.get(spec.name);
    const sameCause = previous && previous.key === key;
    failures.set(spec.name, {
      key, message: message.replace(/\s+/g, ' ').slice(0, 160),
      count: exempt ? 0 : sameCause ? previous.count + 1 : 1,
      recoveries: (sameCause ? previous.recoveries || 0 : 0) + (exempt ? 1 : 0), retryAt: exempt ? repeated.retryAt : 0,
    });
  }
  noteToolResult(api, spec.name, text, isError);
}
async function rememberToolOutcome(spec, args, api, context, settled) {
  const { text, parsed, isError } = settled;
  const { image, turn } = await trackToolProgress(spec, args, api, context, parsed, isError);
  recordOutputEvidence(turn, spec.name, args, parsed, isError, api.callId);
  const { repeated, exempt } = accountCallSignature(spec, args, turn, parsed, text, isError, image);
  rememberToolFailure(spec, api, parsed, text, isError, exempt, repeated);
  await require('./agent-method-recovery').reflectFailure(spec, turn, settled, api, context);
  return image;
}
function recordToolHooks(session, spec, api, isError) {
  const hooks = require('./agent-hooks');
  const hookProfile = resolvePortableProfile(shared.state.portableProfiles, api.conversationId);
  const pre = hooks.contextFor(hookProfile, 'preToolUse', spec.name);
  const post = hooks.contextFor(hookProfile, 'postToolUse', spec.name);
  if (pre) hooks.record(session, 'preToolUse', spec.name);
  if (post) hooks.record(session, 'postToolUse', spec.name);
  const planTurn = turnState(api.conversationId);
  if (spec.name === 'task_plan' && !isError) {
    planTurn.sincePlan = 0;
    planTurn.planReminderAt = 0;
  } else {
    planTurn.sincePlan = (planTurn.sincePlan || 0) + 1;
  }
  return { pre, post };
}
function assembleToolContent(pre, text, planWarning, image, post, isError, control) {
  return {
    content: [
      ...(pre ? [{ type: 'text', text: pre }] : []),
      { type: 'text', text },
      ...(planWarning ? [{ type: 'text', text: planWarning }] : []),
      ...(image ? [image] : []),
      ...(post ? [{ type: 'text', text: post }] : []),
    ],
    isError,
    ...(control ? { control } : {}),
  };
}

async function addSkillContext(request, sessionId, spec, args, portableProfile) {
  const session = await requireSession(sessionId);
  const profile = await require('./agent-tool-registry').sessionProfile(session);
  if (spec.name === 'skills_read') require('./agent-profile-options').assertSkill(profile, args?.skill_id);
  request.context = { profile_id: session.profile?.id || null };
  if (profile?.skill_ids) request.context.skill_ids = profile.skill_ids;
  if (portableProfile) {
    request.context.profile_skills = [...portableProfile.skills.values()].map(({ content, ...skill }) => ({
      ...skill,
      ...(skill.id === args?.skill_id && (!args.file_path || args.file_path === 'SKILL.md') ? { content } : {}),
    }));
  }
}

async function dispatchAgentMeta(spec, args, sessionId, api, context) {
  if (spec.name === 'task_report') {
    return { text: JSON.stringify(require('./agent-task-utils').normalizeTaskReport(args)) };
  }
  if (spec.name === 'agent_delegate') {
    const profile = await resolveProfile(args?.agent);
    if (!profile) throw validation('No se encontró un agente único; usa su identificador');
    return { text: JSON.stringify(await require('./agent-tasks').delegate(profile, args, sessionId, api, context)) };
  }
  const read = META_READS.get(spec.name);
  if (read) return { text: JSON.stringify(await read(args || {}, sessionId, context)) };
  if (spec.name === 'agent_message') {
    return { text: JSON.stringify(await require('./agent-tasks').sendMessage(args || {}, sessionId, api)) };
  }
  if (spec.name === 'agent_stop') {
    return { text: JSON.stringify(await require('./agent-tasks').stopDelegation(args || {}, sessionId)) };
  }
  if (spec.name === 'agent_wake_parent') {
    return { text: JSON.stringify(await require('./agent-tasks').wakeParent(args || {}, sessionId)) };
  }
  if (spec.name === 'agent_progress_note') {
    return { text: JSON.stringify(await require('./agent-tasks').progressNote(args || {}, sessionId)) };
  }
  if (require('./agent-work').handles(spec.name)) {
    return require('./agent-work').dispatch(spec.name, args || {}, sessionId, api, context);
  }
  if (spec.name === 'task_schedule') {
    if (spec.gated && (args || {}).action !== 'list') {
      return { text: await dispatchMeta(spec, args, sessionId, api, context) };
    }
    return { text: JSON.stringify(await require('./agent-tasks').schedule(args || {}, sessionId, api)) };
  }
  if (spec.name === 'wait_event')
    return { text: JSON.stringify(await require('./agent-events').wait(args || {}, sessionId, api, context)) };
  return dispatchCatalogTool(spec.name, args || {}, sessionId, api, context);
}

async function dispatchTool(spec, args, sessionId, api, context) {
  if (spec.name === 'shell_output' && args?.output_id?.startsWith('local:')) {
    return { text: JSON.stringify(outputs.read(shared.state.toolOutputs, sessionId, args)) };
  }
  if (spec.name === script.SCRIPT_TOOL) {
    await blockModelFallback(api, context);
    return dispatchScript(args, sessionId, api, context);
  }
  const portableProfile = resolvePortableProfile(shared.state.portableProfiles, api.conversationId);
  if (mcpProxy.META.has(spec.name)) {
    const allows = await profileToolFilter(await requireSession(sessionId));
    const catalog = [...shared.toolSpecs.values()].filter((tool) => !allows || allows(tool.name));
    if (spec.name === mcpProxy.MCP_SEARCH) return { text: JSON.stringify(mcpProxy.search(catalog, args || {})) };
    const target = mcpProxy.resolveCall(catalog, args);
    if (target.error) throw validation(target.error);
    spec = target.spec;
    args = target.args;
  }
  if (spec.gated || spec.replay_safe !== true || REPLAY_SAFE_EFFECTS.has(spec.name))
    await blockModelFallback(api, context);
  if (spec.kind === 'meta') return dispatchAgentMeta(spec, args, sessionId, api, context);
  const callId = dispatchCallId(api.callId, api.taskId);
  const approvalId = shared.approvalsByCall.get(callKey(sessionId, callId));
  const request = {
    session_id: sessionId,
    call_id: callId,
    name: spec.name,
    params: args || {},
    approval_id: approvalId,
    channel: spec.channel || channelFor(spec.name, spec.module),
    ...(await toolDispatchContext(spec, sessionId, args || {})),
  };
  if (spec.name === 'skills_list' || spec.name === 'skills_read') {
    await addSkillContext(request, sessionId, spec, args, portableProfile);
  }
  if (spec.name === 'task_reflect') {
    const turn = turnState(api.conversationId);
    const session = await requireSession(sessionId);
    const profile = await require('./agent-tool-registry').sessionProfile(session);
    request.context = { ...request.context, reflection: {
      turn_id: turn.log?.turn_id, profile_id: session.profile?.id ?? null,
      private: !turn.reflection || !require('./agent-memory-trace').allowsMemory(session, profile),
      tools: turn.reflection?.calls.map(call => call.name) ?? [],
    } };
  }
  const work = await require('./agent-work-context').workerWork(spec, sessionId);
  if (spec.kind === 'subagent') {
    const profile = await resolveProfile(args && args.agent);
    if (!profile)
      return {
        text: JSON.stringify({
          error: 'No se encontró un agente único con esa referencia; usa el identificador de un bot disponible',
        }),
      };
    const conv = await conversation(sessionId);
    const session = await requireSession(sessionId);
    const enabled = [];
    const manualTools = [];
    for (const { name } of (await conv.agent(context)).tools) {
      const candidate = shared.toolSpecs.get(name);
      if (!candidate) continue;
      const { level } = resolvePermission(candidate, session, shared.globalRules);
      if (level === 'blocked') continue;
      enabled.push(name);
      if (level !== 'always_allow') manualTools.push(name);
    }
    const allows = profileFilter(profile);
    const budget = await profileBudget(profile);
    if (budget && budget.exhausted) {
      return {
        text: JSON.stringify({
          error: budget.usdExhausted
            ? 'Este agente agotó su presupuesto diario en USD; amplíalo o continúa mañana'
            : 'Este agente agotó su presupuesto diario de tokens; amplíalo o continúa mañana',
        }),
      };
    }
    request.context = {
      subagent: {
        response_language: turnState(api.conversationId).language ?? 'es',
        id: profile.id,
        name: profile.name,
        role: profile.role || 'explorer',
        instructions: require('./agent-work-context').workerInstructions(work, profile.instructions),
        ...(profile.identity ? { identity: profile.identity } : {}),
        tools: allows ? enabled.filter(allows) : null,
        memory_scope: profile.memory_scope || 'shared-read',
        remaining_tokens: budget?.limit ? budget.limit - budget.used : null,
        ...(profile.daily_usd ? { daily_usd: profile.daily_usd } : {}),
        routine_id: await usageRoutine(session),
        private_usage: session.incognito === true || session.delegation?.usage_private === true,
        enabled,
        manual_tools: manualTools,
        provider: session.provider,
        model: session.model,
      },
    };
  }
  const waitsForUser = spec.name === 'ask_user' || spec.name === 'web_handover';
  if (waitsForUser) shared.waitingInput.add(sessionId);
  if (spec.name === 'ask_user') shared.state.decisions?.question(sessionId, callId);
  try {
    const first = await dispatchRegularTool(spec, request, context, api);
    const text = await recoverRead(spec, first, delay => retryDispatch(spec, request, context, api, dispatchRegularTool, delay));
    return { text: await require('./agent-work-context').workerResult(sessionId, work, text) };
  } finally {
    if (waitsForUser) shared.waitingInput.delete(sessionId);
  }
}

async function dispatchRegularTool(spec, request, context, api) {
  if (spec.kind === 'native') return dispatchNative(spec, request, context, shared.turnRuns.get(api.conversationId));
  if (spec.name === 'file_read') {
    const session = await requireSession(request.session_id);
    if (session.delegation?.handoff)
      return require('./agent-handoff').readPdf(session, request.params, request, context, dispatchAndWait);
  }
  return dispatchAndWait(request, context, api);
}

async function dispatchScript(args, sessionId, api, context) {
  return script.dispatchScript(args, sessionId, api, context, {
    toolSpecs: shared.toolSpecs,
    conversation,
    profileToolFilter,
    requireSession,
    draftsDir: (id) => nativeTools().draftsDir(id),
    runTool: (spec, toolArgs, toolApi, toolContext, options) =>
      script.runScriptedTool(spec, toolArgs, toolApi, toolContext, {
        ...options,
        beforeTool,
        executeTool,
        abortError: aborted,
      }),
  });
}

module.exports = { countsAsObservation, executeTool };
