'use strict';

const { control_tool_results: CONTROL_TOOL_RESULT_NAMES } = require('../shared/agent-tool-output.json');
const { markDelegatedRequest } = require('./agent-cache-telemetry');
const { splitMemorySnapshot } = require('./agent-prompts');
const { shared, sessions, sessionForConversation, commitSessions } = require('./agent-shared');
const mcpProxy = require('./agent-mcp-proxy');
const { resolvePortableProfile } = require('./agent-profiles');
const compaction = require('./agent-compaction');
const { trackSilentTurn, trackSilentToolRound } = require('./agent-turn-policy');
const { sanitizeProviderError, compactRequest, routeRequest } = require('./agent-provider-registry');
const { allToolSpecs, sessionProfile, profileBudget, recordProfileUsage } = require('./agent-tool-registry');
const {
  MAX_TOOL_STEPS,
  LIMIT_NOTE,
  toolBudget,
  pauseForBudget,
  turnState,
  messageText,
  noteTurnStart,
  closeTurnLog,
} = require('./agent-turn-state');
const { requiredSkills, beforeTool } = require('./agent-tool-gating');
const { executeTool } = require('./agent-tool-execution');

const BUDGET_WARNING_STEPS = 32;

const PLAN_REMINDER_STEPS = 10;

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

function budgetWarningText(rounds) {
  return (
    `Aviso de Antares: llevas ${rounds} de ${MAX_TOOL_STEPS} pasos de herramienta en este turno. ` +
    'Actualiza task_plan con lo verificado y prioriza lo pendiente; al llegar al límite el turno se pausa y el usuario ' +
    `puede Reanudar. No te detengas solo por este aviso. ${shared.PLAN_TITLE_TRUST}`
  );
}

function planReminderText(since, planNext) {
  const next = planNext ? `«${planNext}»` : 'el siguiente paso';
  return (
    `Aviso de Antares: llevas ${since} pasos de herramienta sin actualizar task_plan. ` +
    `Actualiza el plan con lo verificado y el siguiente paso (${next}) antes de seguir.`
  );
}

function reminderTexts() {
  const next = 'el paso siguiente';
  return [
    LIMIT_NOTE,
    PLAN_CHECK_TEXT.replace('{steps}', `«Paso»`).replace('{next}', `«${next}»`),
    budgetWarningText(MAX_TOOL_STEPS),
    planReminderText(MAX_TOOL_STEPS, next),
  ];
}

async function refreshTools() {
  const { pi } = shared.deps;
  const tools = await allToolSpecs();
  shared.toolSpecs.clear();
  const registrations = tools.map((spec) => {
    shared.toolSpecs.set(spec.name, spec);
    return pi.defineTool({
      name: spec.name,
      description: String(spec.description || spec.name),
      parameters:
        spec.inputSchema && typeof spec.inputSchema === 'object'
          ? spec.inputSchema
          : { type: 'object', properties: {} },
      replay: spec.replay_safe === true ? 'safe' : 'unsafe',
      ...(spec.gated ? { executionMode: 'sequential' } : {}),
      execute: (args, api, context) => executeTool(spec, args, api, context),
    });
  });
  shared.state.registry.install(
    pi.defineExtension({
      name: 'antares.agent',
      tools: registrations,
      hooks: [
        pi.hook(pi.ToolTask, {
          beforeTool,
          afterTool: (call, _result, api) => {
            const turn = turnState(api.conversationId);
            if (!turn.toolCallIds) turn.toolCallIds = new Map();
            if (!turn.toolCallIds.has(call.id)) {
              if (turn.toolCallIds.size >= 300) turn.toolCallIds.delete(turn.toolCallIds.keys().next().value);
              turn.toolCallIds.set(call.id, String(call.name || ''));
            }
          },
        }),
        pi.hook(pi.CompactionTask, { beforeCompact: (c, r, context) => compaction.beforeCompact(c, r, context) }),
        pi.hook(pi.GenerationTask, {
          beforeRequest: async ({ messages }, api, context) => {
            await compaction.blockHeldTurn(api, context);
            resolvePortableProfile(shared.state.portableProfiles, api.conversationId);
            const rounds = await toolBudget(api, context);
            if (rounds >= MAX_TOOL_STEPS) await pauseForBudget(api, context);
            const session = (await sessions())[await sessionForConversation(api.conversationId, api, context)];
            const profile = await sessionProfile(session);
            const budget = await profileBudget(profile);
            if (budget?.exhausted)
              await pauseForBudget(api, context, budget.usdExhausted ? 'usd_budget' : 'token_budget');
            await noteTurnStart(api, messages || []);
            const currentMemory = withoutOldMemorySnapshots(messages);
            const turn = shared.turns.get(api.conversationId);
            const prepared = withSentNotices(api.conversationId, envelopeToolResults(currentMemory), (list) => {
              const planned = planReminder(list, turn, rounds);
              return budgetWarning(planned || list, rounds) || planned;
            });
            const compacted = await compactRequest(currentMemory, prepared, api, context);
            const next = compacted ? withSentNotices(api.conversationId, envelopeToolResults(compacted)) : prepared;
            const arranged = leadingSystem(next);
            const input = arranged?.messages || next;
            const routed = session?.profile && (await routeRequest(input, profile, rounds, api, context));
            const request = markDelegatedRequest(session, routed, input);
            return request ? { messages: request } : arranged || (next !== messages ? { messages: next } : undefined);
          },
          afterTools: async (_output, results, api, context) => {
            await trackSilentToolRound(turnState(api.conversationId), results, api, context);
            await countRound(api, context);
          },
          onYield: (answer, api) => planCheck(answer, api),
          afterResponse: async (message, api, context) => {
            try {
              const sessionId = await sessionForConversation(api.conversationId, api, context);
              const turn = turnState(api.conversationId);
              trackSilentTurn(message, turn, !!messageText(message.content).trim());
              if (emptyAnswer(message) && turn.emptyAnswerRetried) {
                message.stopReason = 'error';
                message.errorMessage =
                  'El proveedor terminó sin una respuesta visible después de volver a pedir el resultado. Intenta enviar el encargo de nuevo.';
                message.content.push({ type: 'text', text: message.errorMessage });
              }
              await recordProfileUsage((await sessions())[sessionId], message);
              if (message.stopReason !== 'toolUse') {
                try {
                  require('./agent-browser').release(sessionId);
                } catch {}
              }
              if (message.stopReason === 'aborted') return;
              if (message.errorMessage) message.errorMessage = sanitizeProviderError(message.errorMessage);
              await commitSessions((sessions) => {
                if (sessions[sessionId])
                  sessions[sessionId].last_error = message.errorMessage ? message.errorMessage.slice(0, 300) : null;
                if (
                  sessions[sessionId] &&
                  !message.errorMessage &&
                  message.stopReason === 'stop' &&
                  (shared.rounds.get(api.conversationId) || 0) < MAX_TOOL_STEPS
                )
                  delete sessions[sessionId].continuation;
              });
            } finally {
              if (message.stopReason !== 'toolUse' && !emptyAnswer(message)) requiredSkills.delete(api.conversationId);
              await closeTurnLog(message, api);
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

function withoutOldMemorySnapshots(messages) {
  const latest = messages.findLastIndex(
    (message) => message.role === 'system' && message.sections?.instructions !== undefined,
  );
  let cleaned;
  for (let index = 0; index < latest; index += 1) {
    const message = messages[index];
    if (message.role !== 'system' || !message.sections?.instructions) continue;
    const { stable, snapshot } = splitMemorySnapshot(message.sections.instructions);
    if (!snapshot) continue;
    cleaned ||= messages.slice();
    cleaned[index] = { ...message, sections: { ...message.sections, instructions: `${stable}\n</instructions>` } };
  }
  return cleaned || messages;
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
  const last = messages[messages.length - 1];
  if (rounds < BUDGET_WARNING_STEPS || rounds >= MAX_TOOL_STEPS || !last || last.role !== 'toolResult')
    return undefined;
  const notice = budgetWarningText(rounds);
  const content = Array.isArray(last.content) ? last.content : [{ type: 'text', text: String(last.content || '') }];
  return [...messages.slice(0, -1), { ...last, content: [...content, { type: 'text', text: notice }] }];
}

function planReminder(messages, turn, rounds) {
  if (!turn || !turn.remaining || !turn.remaining.length || rounds >= BUDGET_WARNING_STEPS) return undefined;
  const since = turn.sincePlan || 0;
  if (since - (turn.planReminderAt || 0) < PLAN_REMINDER_STEPS) return undefined;
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'toolResult') return undefined;
  const notice = planReminderText(since, turn.planNext);
  const content = Array.isArray(last.content) ? last.content : [{ type: 'text', text: String(last.content || '') }];
  turn.planReminderAt = since;
  return [...messages.slice(0, -1), { ...last, content: [...content, { type: 'text', text: notice }] }];
}

const sentNotices = new Map();

function withSentNotices(conversationId, messages, notify) {
  const sent = sentNotices.get(conversationId) || new Map();
  const blocksOf = (content) => (Array.isArray(content) ? content : [{ type: 'text', text: String(content || '') }]);
  const present = new Set();
  let next = messages.map((message) => {
    const blocks = message && message.role === 'toolResult' ? sent.get(message.toolCallId) : undefined;
    if (!blocks) return message;
    present.add(message.toolCallId);
    return { ...message, content: [...blocksOf(message.content), ...blocks] };
  });
  for (const id of sent.keys()) if (!present.has(id)) sent.delete(id);
  const last = messages[messages.length - 1];
  const notified =
    last && last.role === 'toolResult' && last.toolCallId && !present.has(last.toolCallId) ? notify?.(next) : undefined;
  if (notified) {
    sent.set(last.toolCallId, notified[notified.length - 1].content.slice(blocksOf(last.content).length));
    next = notified;
  }
  if (sent.size) sentNotices.set(conversationId, sent);
  else sentNotices.delete(conversationId);
  return present.size || notified ? next : messages;
}

async function countRound(api, context) {
  if ((await toolBudget(api, context, true)) >= MAX_TOOL_STEPS) await pauseForBudget(api, context);
}

function emptyAnswer(answer) {
  return (
    !answer.errorMessage &&
    ['stop', 'length', 'toolUse'].includes(answer.stopReason) &&
    !messageText(answer.content).trim() &&
    !(answer.content || []).some((block) => block && block.type === 'toolCall')
  );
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
    if (turn.checkedPlans.has(signature)) return undefined;
    turn.checkedPlans.add(signature);
    if (failed.length && !remaining.length) {
      const steps = failed.map((title) => `«${title}»`).join(', ');
      return { continue: `${shared.CHECK_MARKER} ${FAILED_PLAN_CHECK_TEXT.replace('{steps}', () => steps)}` };
    }
    const steps = remaining.map((title) => `«${title}»`).join(', ');
    const next = turn.planNext ? `«${turn.planNext}»` : 'el siguiente paso';
    const notice = PLAN_CHECK_TEXT.replace('{steps}', () => steps).replace('{next}', () => next);
    return { continue: `${shared.CHECK_MARKER} ${notice}` };
  }
  const needsVerification =
    turn.lastEffectSeq > 0 &&
    (turn.lastObserveSeq || 0) < turn.lastEffectSeq &&
    (turn.planPublished || (turn.effects || 0) >= 2);
  if (!needsVerification) return undefined;
  const verifySignature = `verify:${turn.lastEffectSeq}`;
  if (turn.lastVerifyCheck === verifySignature) return undefined;
  turn.lastVerifyCheck = verifySignature;
  return { continue: `${shared.CHECK_MARKER} ${VERIFY_CHECK_TEXT}` };
}

module.exports = {
  budgetWarningText,
  planReminderText,
  reminderTexts,
  refreshTools,
  leadingSystem,
  toolOutputBlock,
  envelopeToolResults,
  budgetWarning,
  planReminder,
  withSentNotices,
};
