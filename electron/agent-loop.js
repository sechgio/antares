'use strict';

const { control_tool_results: CONTROL_TOOL_RESULT_NAMES } = require('../shared/agent-tool-output.json');
const { withAutonomyDocument, withCurrentInstructions } = require('./agent-prompts');
const { prepareTurnRequest, withoutMemorySnapshots } = require('./agent-memory-context');
const { waitForTurnAdmission } = require('./agent-message-admission');
const { shared, sessions, sessionForConversation, commitSessions } = require('./agent-shared');
const mcpProxy = require('./agent-mcp-proxy');
const { resolvePortableProfile } = require('./agent-profiles');
const { refreshAutonomy } = require('./agent-autonomy');
const compaction = require('./agent-compaction');
const { applySentNotices, requestNotices, withSentNotices, statusReminder, STATUS_NOTICE } = require('./agent-turn-notices');
const { trackSilentTurn } = require('./agent-turn-policy');
const { sanitizeProviderError, loadModelRoute, beginModelAttempt } = require('./agent-provider-registry');
const { createRequestFitter } = require('./agent-request-budget');
const { allToolSpecs, providerToolDefinition, sessionProfile, profileBudget, recordProfileUsage } = require('./agent-tool-registry');
const {
  MAX_TOOL_STEPS,
  MAX_TOOL_SEGMENTS,
  DISCOVERY_STEPS,
  LIMIT_NOTE,
  canRenewSegment,
  toolBudget,
  settleToolRound,
  pauseForBudget,
  turnState,
  messageText,
  noteTurnStart,
  closeTurnLog,
} = require('./agent-turn-state');
const { beforeTool } = require('./agent-tool-gating');
const { restoreComputerChecks } = require('./agent-computer-evidence');
const { executeTool } = require('./agent-tool-execution');
const { completeObservation, needsWriteObservation, startFileCheck } = require('./agent-output-evidence');
const { hasQueuedSteer, supersedeResponse } = require('./agent-generation-steering');
const { toolHandler, compactionHook, yieldHook } = require('./agent-pi-hooks');
const { finishOutcome, recordRound, outputCheck } = require('./agent-turn-outcome');

const BUDGET_WARNING_STEPS = 32;
const FINAL_ROUND_NOTE =
  'Alcanzaste el límite de herramientas del turno. Si el último resultado completa el encargo, presenta la entrega con su evidencia. Si queda trabajo por hacer, indica qué falta para poder retomarlo.';

const PLAN_REMINDER_STEPS = 5;
const PLAN_NUDGE_STEPS = 10;
const DISCOVERY_WARNING_LEFT = 3;

const PLAN_CHECK_TEXT =
  'Tu plan de este encargo aún tiene pasos sin verificar: {steps}. Antes de terminar, retómalo: ' +
  'mantén un solo paso in_progress y atiende {next}; comprueba el resultado y, si el paso no puede completarse, ' +
  'replantea el plan o márcalo como failed con la causa y di qué necesitas. ' +
  shared.PLAN_TITLE_TRUST;
const FAILED_PLAN_CHECK_TEXT =
  'Tu plan de este encargo tiene pasos marcados como fallidos: {steps}. Antes de terminar, corrige la causa y ' +
  'replantea esos pasos con task_plan, o explica concretamente por qué no existe una vía segura y qué necesita ' +
  'el usuario. No des el encargo por cerrado sin resolver ni explicar los pasos fallidos. ' +
  shared.PLAN_TITLE_TRUST;
const VERIFY_CHECK_TEXT =
  'Antes de cerrar el encargo comprueba con una lectura u observación reciente que el estado real coincide con ' +
  'lo que vas a reportar: lee el archivo, observa la pantalla o consulta el estado modificado. Si ya lo verificaste ' +
  'o no hay forma de comprobarlo, cierra explicando la evidencia concreta. Si queda trabajo por hacer, publícalo ' +
  'en task_plan en lugar de darlo por terminado.';
const UNVERIFIED_NOTE = 'No volví a comprobar el resultado después del último cambio.';

function budgetWarningText(rounds) {
  return (
    `Aviso de Antares: llevas ${rounds} de ${MAX_TOOL_STEPS} pasos de herramienta en este turno. ` +
    'Actualiza task_plan con lo verificado y prioriza lo pendiente. Al llegar al límite, entrega si completaste el ' +
    `encargo. Si falta trabajo, el turno se pausa y el usuario puede Reanudar. ${shared.PLAN_TITLE_TRUST}`
  );
}

function segmentNoticeText(segment) {
  return (
    `Aviso de Antares: completaste un tramo de ${MAX_TOOL_STEPS} pasos con avance y el turno sigue ` +
    `automáticamente (tramo ${segment + 1} de ${MAX_TOOL_SEGMENTS}). Actualiza task_plan con lo verificado y ` +
    'continúa con el siguiente paso hasta completar el encargo.'
  );
}

function planNextLabel(planNext) {
  return planNext ? `«${planNext}»` : 'el siguiente paso';
}

function planReminderText(since, planNext, planned) {
  if (planned === false)
    return (
      `Aviso de Antares: llevas ${since} pasos de herramienta sin plan. Si quedan etapas dependientes, ` +
      'registra el plan interno con task_plan (un paso in_progress) antes de seguir.'
    );
  return (
    `Aviso de Antares: llevas ${since} pasos de herramienta sin actualizar task_plan. ` +
    `Actualiza el plan con lo verificado y el siguiente paso (${planNextLabel(planNext)}) antes de seguir.`
  );
}

function discoveryReminderText(steps, planNext) {
  const next = planNextLabel(planNext);
  const left = Math.max(DISCOVERY_STEPS - steps, 0);
  return (
    `Aviso de Antares: ${steps} lecturas sin actuar` +
    (left ? `; quedan ${left}. Si ya sabes lo necesario, ejecuta ${next}.` : `. Ejecuta ${next}, entrega o di qué falta.`)
  );
}

function reminderTexts() {
  const next = 'el paso siguiente';
  return [
    LIMIT_NOTE,
    PLAN_CHECK_TEXT.replace('{steps}', `«Paso»`).replace('{next}', `«${next}»`),
    budgetWarningText(MAX_TOOL_STEPS),
    segmentNoticeText(MAX_TOOL_SEGMENTS - 1),
    planReminderText(MAX_TOOL_STEPS, next),
    discoveryReminderText(DISCOVERY_STEPS, next),
    STATUS_NOTICE,
  ];
}

async function refreshTools() {
  const { pi, current } = shared.deps;
  const tools = await allToolSpecs();
  shared.toolSpecs.clear();
  const registrations = tools.map((spec) => {
    shared.toolSpecs.set(spec.name, spec);
    return pi.defineTool({
      ...providerToolDefinition(spec),
      replay: spec.replay_safe === true ? 'safe' : 'unsafe',
      ...(spec.gated ? { executionMode: 'sequential' } : {}),
      execute: toolHandler((args, api, context) => executeTool(spec, args, api, context), current),
    });
  });
  shared.state.registry.install(
    pi.defineExtension({
      name: 'antares.agent',
      tools: registrations,
      hooks: [
        pi.hook(pi.ToolTask, {
          beforeTool: (call, api, context) => require('./agent-attention').beforeTool(call, api, context, prepareTool),
          afterTool: (call, result, api) => {
            const turn = turnState(api.conversationId);
            if (!turn.toolCallIds.has(call.id)) {
              if (turn.toolCallIds.size >= 300) turn.toolCallIds.delete(turn.toolCallIds.keys().next().value);
              turn.toolCallIds.set(call.id, completeObservation(shared.toolSpecs.get(call.name), current ? { ...result, content: result.output } : result));
            }
          },
        }),
        pi.hook(pi.CompactionTask, { beforeCompact: compactionHook(compaction.beforeCompact, current) }),
        pi.hook(pi.GenerationTask, {
          beforeRequest: async ({ messages }, api, context) => {
            delete turnState(api.conversationId).readPaths;
            const register = await beginModelAttempt(api, context);
            await compaction.releaseHeldTurn(api, context);
            const portableProfile = resolvePortableProfile(shared.state.portableProfiles, api.conversationId);
            const rounds = await toolBudget(api, context);
            const sessionId = await sessionForConversation(api.conversationId, api, context);
            const session = (await sessions())[sessionId];
            await waitForTurnAdmission(session, api.conversationId, context);
            await require('./agent-handoff').authorizeGeneration(session);
            await require('./agent-productivity').enforce(session, api, context);
            const profile = await sessionProfile(session);
            const budget = await profileBudget(profile);
            if (budget?.exhausted)
              await pauseForBudget(api, context, budget.usdExhausted ? 'usd_budget' : 'token_budget');
            const history = messages || [];
            await noteTurnStart(api, history, sessionId, session, profile);
            await require('./agent-response').prepareReply(turnState(api.conversationId), history, session);
            recordRound(turnState(api.conversationId), history, rounds);
            restoreComputerChecks(turnState(api.conversationId), history);
            const activeProfile = profile || portableProfile;
            await require('./agent-session-steps').prepareSteps(api, context, activeProfile, turnState(api.conversationId));
            const markdown = refreshAutonomy(session, activeProfile);
            const cleaned = withoutMemorySnapshots(messages.filter((message) => !message.antaresSuperseded));
            const instructed = session?.delegation ? cleaned : withCurrentInstructions(cleaned, activeProfile);
            const route = session?.profile ? await loadModelRoute(profile, rounds, api, context) : undefined;
            const { messages: prepared, redact } = await prepareTurnRequest(
              withAutonomyDocument(instructed, markdown),
              session,
              profile,
              context,
            );
            const turn = shared.turns.get(api.conversationId);
            const enriched = shared.state.automaticTools.has(sessionId)
              ? require('./agent-prompt-budget').focusReadTools(prepared, shared.state.models.getModel(session.provider, session.model), turn)
              : prepared;
            const status = !session?.delegation && rounds < BUDGET_WARNING_STEPS && await statusReminder(enriched);
            withSentNotices(api.conversationId, enriched, function turnNotices(list) {
              if (rounds >= MAX_TOOL_STEPS) return appendToolNotice(list, FINAL_ROUND_NOTE);
              if (turn?.segmentRenewed) {
                delete turn.segmentRenewed;
                return appendToolNotice(list, segmentNoticeText(turn.segments));
              }
              const planned = planReminder(list, turn, rounds);
              const renews = turn && canRenewSegment(turn.segments, turn.segmentProgress, turn.workProgress);
              const warned = (!renews && budgetWarning(planned || list, rounds)) || planned;
              return discoveryReminder(warned || list, turn) || warned || (status && appendToolNotice(list, status));
            });
            const notices = requestNotices(api.conversationId, redact);
            const present = (candidate) => {
              const list = applySentNotices(envelopeToolResults(require('./agent-attention').contextualize(candidate)), notices);
              return leadingSystem(list)?.messages || list;
            };
            const fit = await createRequestFitter(api.conversationId, enriched, present);
            const fitted = require('./agent-checkpoint').capture(fit, api, session, profile, turn);
            const prepare = require('./agent-auto-continue').capture(fitted, api, context, profile, turn, session);
            register({
              route, prepare, delegated: Boolean(session?.delegation), conversationId: api.conversationId,
              pendingSteer: session?.delegation ? undefined : () => hasQueuedSteer(api, context, pi.InboxDoc),
            });
            return { messages: present(enriched) };
          },
          afterTools: settleToolRound,
          onYield: yieldHook(finishGeneration, current),
          afterResponse: async (message, api, context) => {
            try {
              const sessionId = await sessionForConversation(api.conversationId, api, context);
              const session = (await sessions())[sessionId];
              await require('./agent-auto-continue').resume(message, api);
              await applyQueuedSteer(message, session, api, context, pi.InboxDoc);
              await recordProfileUsage(session, message);
              if (message.antaresSuperseded) return;
              const turn = turnState(api.conversationId);
              turn.fileRound = (message.content || []).filter(part => part.type === 'toolCall');
              turn.fileDecisions = new Map();
              if (turn.memoryConsulted?.length) message.antaresMemory = turn.memoryConsulted;
              require('./agent-guidance').annotate(message, turn);
              trackSilentTurn(message, turn, !!messageText(message.content).trim());
              if (emptyAnswer(message) && turn.emptyAnswerRetried) {
                message.stopReason = 'error';
                message.errorMessage =
                  'El proveedor terminó sin una respuesta visible después de volver a pedir el resultado. Intenta enviar el encargo de nuevo.';
                message.content.push({ type: 'text', text: message.errorMessage });
              }
              await pauseUnfinishedAtLimit(message, turn, api, context);
              require('./agent-skill-usage').answer(turn, message);
              require('./agent-checkpoint').answered(api.conversationId, message);
              if (message.errorMessage) message.errorMessage = sanitizeProviderError(message.errorMessage);
              if (message.stopReason === 'error') finishOutcome(turn, message);
              await recordSessionError(session, message);
            } finally {
              if (['error', 'aborted'].includes(message.stopReason)) await closeTurnLog(message, api);
            }
          },
        }),
      ],
    }),
  );
}

function leadingSystem(messages) {
  const index = messages.findIndex((message) => message.role === 'system');
  if (index <= 0) return undefined;
  return { messages: [messages[index], ...messages.slice(0, index), ...messages.slice(index + 1)] };
}

const CONTROL_TOOL_RESULTS = new Set(CONTROL_TOOL_RESULT_NAMES);

function escapeToolOutputTags(text) {
  return String(text).replace(/<(\/?)\s*tool_output\b/gi, '&lt;$1tool_output');
}

function toolOutputBlock(toolName, text) {
  const origin =
    String(toolName || 'herramienta')
      .replace(/[^A-Za-z0-9_.:-]+/g, '_')
      .slice(0, 80) || 'herramienta';
  return `<tool_output origin="${origin}">\n${escapeToolOutputTags(text)}\n</tool_output>`;
}

function envelopeToolResults(messages) {
  if (!Array.isArray(messages)) return messages;
  let changed = false;
  let callArgs;
  const argsOf = (id) => {
    callArgs ||= new Map(
      messages.flatMap((message) =>
        message && message.role === 'assistant' && Array.isArray(message.content)
          ? message.content
              .filter((block) => block && block.type === 'toolCall')
              .map((block) => [block.id, block.arguments])
          : [],
      ),
    );
    return callArgs.get(id);
  };
  const next = messages.map((message) => {
    if (!message || message.role !== 'toolResult' || CONTROL_TOOL_RESULTS.has(message.toolName)) return message;
    const content = Array.isArray(message.content)
      ? message.content
      : [{ type: 'text', text: String(message.content || '') }];
    const body = content
      .filter((block) => block && block.type === 'text')
      .map((block) => block.text || '')
      .join('\n');
    if (!body) return message;
    changed = true;
    return {
      ...message,
      content: [
        {
          type: 'text',
          text: toolOutputBlock(
            mcpProxy.META.has(message.toolName) ? mcpProxy.origin(argsOf(message.toolCallId)) : message.toolName,
            body,
          ),
        },
        ...content.filter((block) => !block || block.type !== 'text'),
      ],
    };
  });
  return changed ? next : messages;
}

function budgetWarning(messages, rounds) {
  if (rounds < BUDGET_WARNING_STEPS || rounds >= MAX_TOOL_STEPS) return undefined;
  return appendToolNotice(messages, budgetWarningText(rounds));
}

function appendToolNotice(messages, notice) {
  const last = messages[messages.length - 1];
  if (last?.role !== 'toolResult') return undefined;
  const content = Array.isArray(last.content) ? last.content : [{ type: 'text', text: String(last.content || '') }];
  return [...messages.slice(0, -1), { ...last, content: [...content, { type: 'text', text: notice }] }];
}

function planReminder(messages, turn, rounds) {
  if (!turn || rounds >= BUDGET_WARNING_STEPS) return undefined;
  const planned = !!turn.remaining?.length;
  if (!planned && (turn.planPublished || turn.planReminderAt)) return undefined;
  const since = turn.sincePlan || 0;
  if (since - (turn.planReminderAt || 0) < (planned ? PLAN_REMINDER_STEPS : PLAN_NUDGE_STEPS)) return undefined;
  const reminded = appendToolNotice(messages, planReminderText(since, turn.planNext, planned));
  if (reminded) turn.planReminderAt = since;
  return reminded;
}

function discoveryReminder(messages, turn) {
  const steps = turn?.discoverySteps || 0;
  const warnAt = DISCOVERY_STEPS - DISCOVERY_WARNING_LEFT;
  const mark = steps >= DISCOVERY_STEPS ? steps - (steps % DISCOVERY_STEPS) : steps >= warnAt ? warnAt : 0;
  if (!mark || (turn.discoveryReminderAt || 0) >= mark) return undefined;
  const reminded = appendToolNotice(messages, discoveryReminderText(steps, turn.planNext));
  if (reminded) turn.discoveryReminderAt = mark;
  return reminded;
}

function needsBudgetPause(answer, turn) {
  if (answer.stopReason === 'toolUse' || answer.stopReason === 'length') return true;
  return answer.stopReason === 'stop' &&
    (emptyAnswer(answer) || turn.remaining?.length || turn.failed?.length || needsVerification(turn));
}

async function pauseUnfinishedAtLimit(answer, turn, api, context) {
  if ((shared.rounds.get(api.conversationId) || 0) < MAX_TOOL_STEPS || !needsBudgetPause(answer, turn)) return;
  await pauseForBudget(api, context);
}

async function recordSessionError(session, message) {
  const error = message.errorMessage?.slice(0, 300) || null;
  if (!session || message.stopReason === 'aborted' || (session.last_error || null) === error) return;
  await commitSessions((sessions) => {
    if (sessions[session.id]) sessions[session.id].last_error = error;
  });
}

async function applyQueuedSteer(message, session, api, context, inbox) {
  if (session?.delegation || message.antaresSuperseded) return;
  if (await hasQueuedSteer(api, context, inbox)) supersedeResponse(message);
}

function emptyAnswer(answer) {
  return (
    !answer.errorMessage &&
    ['stop', 'length', 'toolUse'].includes(answer.stopReason) &&
    !messageText(answer.content).trim() &&
    !(answer.content || []).some((block) => block && block.type === 'toolCall')
  );
}

async function finishGeneration(answer, api, context) {
  if (!answer.antaresSuperseded && await hasQueuedSteer(api, context, shared.deps.pi.InboxDoc)) {
    const sessionId = await sessionForConversation(api.conversationId, api, context);
    if (!(await sessions())[sessionId]?.delegation) supersedeResponse(answer);
  }
  if (answer.antaresSuperseded) {
    await closeTurnLog({ ...answer, stopReason: 'aborted' }, api);
    return undefined;
  }
  const updates = await require('./agent-attention').takeClarifications(api, context, () => true);
  if (updates.length) {
    answer.content = [];
    return { continue: shared.CHECK_MARKER + ' Integra la aclaración del usuario antes de responder. Conserva el trabajo ya realizado.' };
  }
  return finishAnswer(answer, api, context);
}

async function finishAnswer(answer, api, context) {
  const turn = turnState(api.conversationId);
  const closing = await require('./agent-session-steps').closingStep(answer, turn, api, context);
  if (closing) return closing;
  const pending = outputCheck(answer, turn, api);
  const plan = require('./agent-response').closingCheck(pending, turn, answer, api, planCheck);
  const check = pending.check || (plan?.continue ? plan : undefined);
  if (check) {
    answer.content = [];
    return check;
  }
  if (pending.message) answer.content = [{ type: 'text', text: pending.message }];
  if (plan?.message) answer.content.push({ type: 'text', text: `\n\n${plan.message}` });
  const unfinished = turn.remaining?.length || turn.failed?.length;
  if (unfinished) {
    answer.content.push({ type: 'text', text: '\n\nQuedan pasos pendientes en el plan. Puedes usar Reanudar para continuar.' });
  }
  if (answer.stopReason === 'stop' && !answer.errorMessage && !unfinished) {
    const sessionId = await sessionForConversation(api.conversationId, api, context);
    if ((await sessions())[sessionId]?.continuation) {
      await commitSessions((sessions) => {
        if (sessions[sessionId]) delete sessions[sessionId].continuation;
      });
    }
  }
  finishOutcome(turn, answer);
  await closeTurnLog(answer, api);
  return undefined;
}

const prepareTool = require('./agent-response').toolHook(checkToolBeforeExecution);

async function checkToolBeforeExecution(call, api, context) {
  if (call.name === 'fs_read' && typeof call.arguments?.path === 'string' && call.arguments.path.startsWith('adj:')) {
    const path = shared.turns.get(api.conversationId)?.readPaths?.get(call.arguments.path);
    if (!path || call.arguments.verify_content) return { block: 'Para esta lectura usa la ruta completa autorizada del archivo.' };
    const args = { ...call.arguments, path };
    const decision = await beforeTool({ ...call, arguments: args }, api, context);
    return decision ?? { arguments: args };
  }
  if (call.name !== 'fs_write' && call.name !== 'fs_edit') return beforeTool(call, api, context);
  const turn = turnState(api.conversationId);
  if (needsWriteObservation(turn, call.arguments)) {
    return { block: 'El resultado anterior quedó incierto. Comprueba el archivo exacto con fs_read y verify_content=true antes de volver a escribir.' };
  }
  const decision = await beforeTool(call, api, context);
  startFileCheck(turn, call.arguments, !!decision?.block, call.name);
  return decision;
}

function needsVerification(turn) {
  if (turn.computerChecks?.size) return true;
  return turn.lastObserveSeq < turn.lastEffectSeq && (turn.planPublished || turn.effects >= 2);
}

function planCheck(answer, api) {
  const turn = shared.turns.get(api.conversationId);
  if (turn && emptyAnswer(answer) && !turn.emptyAnswerRetried) {
    turn.emptyAnswerRetried = true;
    return {
      continue:
        `${shared.CHECK_MARKER} Tu respuesta terminó sin texto visible para el usuario. ` +
        'Entrega el resultado usando la evidencia que ya obtuviste; si falta trabajo, continúa el encargo. ' +
        'Si no puedes completarlo, explica el bloqueo concreto.',
    };
  }
  if (!turn) return undefined;
  if (answer.errorMessage || answer.stopReason === 'aborted' || answer.stopReason === 'error') return undefined;
  if ((shared.rounds.get(api.conversationId) || 0) >= MAX_TOOL_STEPS) return undefined;
  const remaining = turn.remaining || [];
  const failed = turn.failed || [];
  if (remaining.length || failed.length) {
    const signature = JSON.stringify([[...remaining].sort(), [...failed].sort()]);
    const prior = turn.checkedPlans.get(signature);
    if (prior && (!remaining.length || prior.progress === turn.workProgress || prior.retried)) return undefined;
    turn.checkedPlans.set(signature, { progress: turn.workProgress, retried: !!prior });
    if (failed.length && !remaining.length) {
      const steps = failed.map((title) => `«${title}»`).join(', ');
      return { continue: `${shared.CHECK_MARKER} ${FAILED_PLAN_CHECK_TEXT.replace('{steps}', () => steps)}` };
    }
    const steps = remaining.map((title) => `«${title}»`).join(', ');
    const next = turn.planNext ? `«${turn.planNext}»` : 'el siguiente paso';
    const notice = PLAN_CHECK_TEXT.replace('{steps}', () => steps).replace('{next}', () => next);
    return { continue: `${shared.CHECK_MARKER} ${notice}` };
  }
  if (!needsVerification(turn) || turn.lastVerifyCheck) return undefined;
  if (messageText(answer.content).trim()) return { message: UNVERIFIED_NOTE };
  turn.lastVerifyCheck = `verify:${turn.lastEffectSeq}`;
  return { continue: `${shared.CHECK_MARKER} ${VERIFY_CHECK_TEXT}` };
}

module.exports = {
  budgetWarningText,
  planReminderText,
  discoveryReminderText,
  reminderTexts,
  refreshTools,
  leadingSystem,
  toolOutputBlock,
  envelopeToolResults,
  budgetWarning,
  planReminder,
  discoveryReminder,
  withSentNotices,
};
