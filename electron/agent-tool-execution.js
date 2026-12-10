'use strict';

const crypto = require('node:crypto');
const { channelFor } = require('./agent-channels');
const { stableJson } = require('./stable-json');
const { clampRetryAfterMs, redactToolResult } = require('./agent-http');
const { connectionErrorResult } = require('./cloud-connector-common');
const script = require('./agent-script');
const {
  completeObservation, countsAsObservation, effectTarget, incompleteOutputPlan, invalidateEditedReceipts, observesOtherFile, recordOutputEvidence,
  tracksGenericEffect,
} = require('./agent-output-evidence');
const {
  shared,
  bridge,
  aborted,
  conversation,
  profiles,
  sessions,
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

const REPLAY_SAFE_EFFECTS = new Set([...CHILD_CONTROL_TOOLS, 'agent_delegate', 'agent_message', 'agent_stop']);


const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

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

const NO_ATTACH_IMAGE = /^(cua_|desktop_)/;

async function validatePlanEvidence(args, turn, sessionId) {
  const steps = Array.isArray(args && args.steps) ? args.steps : [];
  return incompleteOutputPlan(steps, turn) || await require('./agent-handoff').planConflict(sessionId, steps) || validateEvidenceRefs(steps, turn, sessionId);
}

async function validateEvidenceRefs(steps, turn, sessionId) {
  const missing = [];
  const resultsBySession = new Map();
  const toolResult = async (source, id) => {
    if (!resultsBySession.has(source)) {
      const entries = await require('./agent-projection').allEntries(await conversation(source));
      resultsBySession.set(
        source,
        new Set(
          entries.flatMap((entry) => {
            const message = entry.model?.[0];
            return entry.kind === 'pi.tool-result' &&
              message &&
              completeObservation(shared.toolSpecs.get(message.toolName), message)
              ? [message.toolCallId]
              : [];
          }),
        ),
      );
    }
    return resultsBySession.get(source).has(id);
  };
  for (const step of steps) {
    if (!step || !step.evidence_ref || typeof step.evidence_ref !== 'object') continue;
    const ref = step.evidence_ref;
    const source = typeof ref.session_id === 'string' ? ref.session_id.trim() : '';
    const id = typeof ref.ref === 'string' ? ref.ref.trim() : '';
    if (!source && step.status !== 'done') continue;
    if (source) {
      const child = (await sessions())[source];
      const assigned =
        child &&
        !child.deleted &&
        child.delegation?.parent_session_id === sessionId &&
        child.delegation.step_id &&
        child.delegation.step_id === step.id;
      if (assigned && ref.kind === 'tool_call' && (await toolResult(source, id))) continue;
      if (assigned && ref.kind === 'artifact') {
        const { artifacts } = await bridge('agent_internal_artifacts', { session_id: source });
        if (artifacts?.some((artifact) => artifact.id === id)) continue;
      }
    } else if (ref.kind !== 'tool_call' || (turn.toolCallIds.get(id) ?? (await toolResult(sessionId, id)))) continue;
    missing.push(`«${String(step.title || '').slice(0, 80)}» referencia ${id || 'vacío'}`);
  }
  if (!missing.length) return '';
  return (
    `La evidencia de ${missing.join(', ')} no corresponde a ninguna herramienta ejecutada o artefacto de esta conversación o de la delegación asignada. ` +
    'Usa el id de una llamada observada o un artefacto de la delegación y su session_id.'
  );
}

async function executeTool(spec, args, api, context) {
  const sessionId = await sessionForConversation(api.conversationId, api, context);
  const session = await requireSession(sessionId);
  const blocked = await rejectBlockedExecution(spec, args, api, context, sessionId, session);
  if (blocked) return blocked;
  const dispatched = await dispatchWithOverlay(spec, args, sessionId, api, context);
  const design = require('./agent-design-tools');
  const settled = await design.withFit(spec, args, sessionId, await settleTaskPlanResult(spec, args, api, sessionId, dispatched.text));
  const image = await rememberToolOutcome(spec, args, api, context, settled);
  const recorded = recordToolHooks(session, spec, api, settled.isError);
  const warning = [settled.planWarning, design.missingImageNote(spec, settled.isError, image)].filter(Boolean).join('\n\n');
  return assembleToolContent(recorded.pre, settled.text, warning, image, recorded.post, settled.isError, dispatched.control);
}
async function rejectBlockedExecution(spec, args, api, context, sessionId, session) {
  const childControl = !!session.delegation && CHILD_CONTROL_TOOLS.has(spec.name);
  if (!childControl && !(await toolEnabled(sessionId, spec.name, context))) {
    const text = `Herramienta deshabilitada en esta conversación: ${spec.name}`;
    noteToolResult(api, spec.name, text, true);
    return { content: [{ type: 'text', text }], isError: true };
  }
  const syntaxError = spec.name === 'page_create' && require('./agent-pages').scriptSyntaxError((args || {}).script);
  if (syntaxError) {
    const text = `La página no se creó: el script tiene un error de sintaxis: ${syntaxError}. Corrígelo y vuelve a llamar a page_create.`;
    noteToolResult(api, spec.name, text, true);
    return { content: [{ type: 'text', text }], isError: true };
  }
  return null;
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
async function settleTaskPlanResult(spec, args, api, sessionId, text) {
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {}
  const rect = parsed && (Array.isArray(parsed.window_rect) ? parsed.window_rect : parsed.window && Array.isArray(parsed.window.rect) ? parsed.window.rect : null);
  if (rect) turnState(api.conversationId).uiRect = rect;
  if (spec.name === 'task_plan' && parsed && !script.toolFailure(parsed)) {
    const refError = await validatePlanEvidence(parsed.plan || args, turnState(api.conversationId), sessionId);
    if (refError) {
      parsed = { error: refError };
      text = JSON.stringify(parsed);
    }
  }
  const isError = script.toolFailure(parsed);
  if (spec.name === 'skills_read' && !isError && requiredSkills.get(api.conversationId) === (args || {}).skill_id) {
    requiredSkills.delete(api.conversationId);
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
    if (plan && !(await savePlan(sessionId, plan))) {
      planWarning = 'El plan se publicó en la conversación, pero no se pudo guardar su respaldo persistente; ' + 'la próxima lectura lo reconstruirá desde el historial.';
    }
  }
  return { text, parsed, isError, planWarning };
}
async function trackToolProgress(spec, args, api, context, parsed, isError) {
  const image = await attachToolImage(spec, api, context, parsed, isError);
  const turn = turnState(api.conversationId);
  if (turn.discoverySteps === undefined) await restoreDiscovery(turn, api, context);
  turn.toolSeq = (turn.toolSeq || 0) + 1;
  noteDiscoveryStep(turn, countsAsObservation(spec), spec.kind === 'meta');
  invalidateEditedReceipts(turn, spec, args, parsed);
  if (!isError) {
    if (tracksGenericEffect(spec, turn, args)) {
      turn.lastEffectSeq = turn.toolSeq;
      turn.effects = (turn.effects || 0) + 1;
      turn.effectTarget = effectTarget(parsed);
    }
    const selfObserves = parsed && typeof parsed === 'object' && (parsed.page || parsed.observation || parsed.image || parsed.screenshot);
    if ((countsAsObservation(spec) || selfObserves) && !observesOtherFile(turn.effectTarget, args, parsed)) {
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
  let outcome = stableJson(parsed ?? text);
  const capture = parsed && (parsed.image || (parsed.observation && parsed.observation.image));
  if (capture && typeof capture.path === 'string') {
    const fingerprint = image ? crypto.createHash('sha256').update(image.data).digest('hex') : 'captura';
    outcome = outcome.replaceAll(JSON.stringify(capture.path), JSON.stringify(fingerprint));
  }
  const trackOutcome = !spec.gated || spec.name === 'desktop_observe' || spec.name === 'web_click';
  const progress = spec.name === 'web_click' ? stableJson({ url: parsed && parsed.page && parsed.page.url ? String(parsed.page.url) : '' }) : outcome;
  const hash = crypto.createHash('sha256').update(progress).digest('hex');
  noteWorkProgress(turn, spec, !isError && (!trackOutcome || repeated.outcome === undefined || repeated.outcome !== hash));
  repeated.uncertain = !!(parsed && parsed.uncertain === true && (spec.gated || spec.replay_safe !== true));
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
  repeated.failedRead = isError && !exempt && parsed?.uncertain !== true &&
    spec.replay_safe === true && spec.kind === 'backend' && !spec.gated && countsAsObservation(spec);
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
  if (spec.name !== 'task_plan' && (spec.gated || (countsAsObservation(spec) && withinDiscoveryBudget(turn)))) turn.roundWorkProgress += 1;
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

async function dispatchTool(spec, args, sessionId, api, context) {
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
  if (spec.kind === 'meta') {
    if (spec.name === 'task_report') {
      return { text: JSON.stringify(require('./agent-task-utils').normalizeTaskReport(args)) };
    }
    if (spec.name === 'agent_delegate') {
      const profile = await resolveProfile(args?.agent);
      if (!profile) throw validation('No se encontró un agente único; usa su identificador');
      return { text: JSON.stringify(await require('./agent-tasks').delegate(profile, args, sessionId, api, context)) };
    }
    if (spec.name === 'agent_check') {
      return { text: JSON.stringify(await require('./agent-tasks').checkDelegations(args || {}, sessionId)) };
    }
    if (spec.name === 'agent_transcript') {
      return { text: JSON.stringify(await require('./agent-tasks').readTranscript(args || {}, sessionId)) };
    }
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
    if (spec.name === 'sessions_search')
      return { text: JSON.stringify(await searchSessions(args || {}, sessionId, context)) };
    return dispatchCatalogTool(spec.name, args || {}, sessionId, api, context);
  }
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
    request.context = { profile_id: (await requireSession(sessionId)).profile?.id || null };
    if (portableProfile) {
      request.context.profile_skills = [...portableProfile.skills.values()].map(({ content, ...skill }) => ({
        ...skill,
        ...(skill.id === args?.skill_id && (!args.file_path || args.file_path === 'SKILL.md') ? { content } : {}),
      }));
    }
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
    const enabled = (await conv.agent(context)).tools.map((tool) => tool.name);
    const session = await requireSession(sessionId);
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
        provider: session.provider,
        model: session.model,
      },
    };
  }
  const waitsForUser = spec.name === 'ask_user' || spec.name === 'web_handover';
  if (waitsForUser) shared.waitingInput.add(sessionId);
  try {
    const text = await dispatchRegularTool(spec, request, context, api);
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

async function attachToolImage(spec, api, context, parsed, isError) {
  const ref = parsed?.image || parsed?.observation?.image;
  if (isError || NO_ATTACH_IMAGE.test(spec.name) || ref?.mime !== 'image/jpeg' || typeof ref.path !== 'string') return null;
  const model = (await api.agent(context)).model;
  return model && shared.state.models.getModel(model.provider, model.modelId)?.input.includes('image') ? resultImage(ref) : null;
}
async function resultImage(ref) {
  const fs = require('node:fs');
  const path = require('node:path');
  const { antaresUserData } = require('./canvas-assets');
  const root = path.resolve(antaresUserData('ai-agent', 'drafts'));
  const target = path.resolve(ref.path);
  if (!target.toLowerCase().startsWith(`${root.toLowerCase()}${path.sep}`)) return null;
  try {
    const stat = await fs.promises.stat(target);
    if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) return null;
    return { type: 'image', data: (await fs.promises.readFile(target)).toString('base64'), mimeType: 'image/jpeg' };
  } catch {
    return null;
  }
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
