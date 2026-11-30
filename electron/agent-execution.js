'use strict';

const crypto = require('node:crypto');
const { usageCounts, withCacheTelemetry } = require('./agent-cache-telemetry');
const { channelFor, channelLabel } = require('./agent-channels');
const { control_tool_results: CONTROL_TOOL_RESULT_NAMES } = require('../shared/agent-tool-output.json');
const { stableJson } = require('./stable-json');
const { clampRetryAfterMs } = require('./agent-http');
const { connectionErrorResult } = require('./cloud-connector-common');
const { splitMemorySnapshot } = require('./agent-prompts');
const script = require('./agent-script');

const {
  shared,
  bridge,
  aborted,
  conversation,
  profiles,
  sessions,
  validation,
  sessionForConversation,
  commitSessions,
  planFromParams,
  savePlan,
  requireSession,
  dispatchCallId,
  providerCallId,
  dispatchTaskId,
  ctx,
} = require('./agent-shared');
const { compactMessages, requestBudget } = require('./agent-request-budget');
const policyEngine = require('./agent-policy-engine');
const mcpProxy = require('./agent-mcp-proxy');
const { resolvePortableProfile } = require('./agent-profiles');
const sessionSearch = require('./session-search');

const compaction = require('./agent-compaction');

const { appendTurn, redactText: redactTurnSecrets } = require('./turn-log');
const { MAX_CALLS_PER_SIGNATURE, trackSilentTurn, trackSilentToolRound } = require('./agent-turn-policy');

const MAX_TOOL_STEPS = 40;
const LIMIT_NOTE =
  'Alcancé el límite de pasos de herramienta para este turno. Conservé un punto de continuación; ' +
  'explica lo que queda pendiente y pide usar Reanudar para continuar.';
const BUDGET_WARNING_STEPS = 32;
const MAX_REPEATS = 3;
const PLAN_REMINDER_STEPS = 10;
const MAX_RECOVERABLE_FAILURES = 6;
const DISPATCH_POLL_INTERVAL_MS = 400;
const DISPATCH_POLL_MAX_FAILURES = 8;
const DISPATCH_POLL_ERROR_BACKOFF_MAX_MS = 4000;
const DISPATCH_POLL_DEADLINE_MS = require('../shared/ipc-method-catalog').TIMEOUTS.heavy;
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
const OBSERVE_EXCLUDED_MODULES = new Set(['agent', 'plan', 'agenda']);
const OBSERVE_TOOL_NAMES = new Set([
  'desktop_observe',
  'script_run',
  'web_read',
  'web_find',
  'web_screenshot',
  'web_text',
  'web_console',
  'web_network',
  'web_wait',
]);

function countsAsObservation(spec) {
  if (!spec) return false;
  if (OBSERVE_TOOL_NAMES.has(spec.name)) return true;
  if (spec.gated || spec.kind === 'meta' || spec.replay_safe !== true) return false;
  return !OBSERVE_EXCLUDED_MODULES.has(spec.module);
}
const INTERRUPTED_RESULT = shared.INTERRUPTED_RESULT;
const SUBAGENT_TOOL = 'subagent_run';
const SCRIPT_TOOL = script.SCRIPT_TOOL;
const SUBAGENT_DESCRIPTION_MAX = 80;
const SUBAGENT_MAX_DEPTH = 1;
const SUBAGENT_MAX_TASKS = 4;
const TOOLS_LOAD = 'tools_load';
const requiredSkills = new Map();
const CORE_MODULES = new Set(['computer', 'documents', 'drafts', 'agent', 'plan']);
const CORE_TOOLS = new Set([SUBAGENT_TOOL, TOOLS_LOAD, 'task_schedule', ...mcpProxy.META]);
const MEMORY_TOOLS = ['memory_search', 'memory_explain', 'memory_remember', 'procedure_learn'];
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
const MAX_LOADED_TOOLS = 25;
const CHILD_CONTROL_TOOLS = new Set(['agent_wake_parent', 'agent_progress_note', 'agent_room', 'task_report']);
const REPLAY_SAFE_EFFECTS = new Set([...CHILD_CONTROL_TOOLS, 'agent_delegate', 'agent_message', 'agent_stop']);
const MAX_DEFAULT_TOOLS = 100;
const MAX_OPENAI_TOOLS = 128;

const REASONING_OPENAI_MODEL = /deepseek-(r1|reasoner)|qwq|qwen3|gpt-oss|thinking/i;
const REASONING_ANTHROPIC_MODEL = /claude-(3-7|(opus|sonnet|haiku|fable)-[4-9])/i;
const DEEPSEEK_V4_MODEL = /\bdeepseek[-_ ]v4(?:[.\-_:]|$)/i;
const DEEPSEEK_V4_LEVEL_MAP = {
  off: 'none',
  minimal: null,
  low: 'low',
  medium: null,
  high: 'high',
  xhigh: null,
  max: 'max',
};
const VISION_MODEL =
  /gpt-4o|gpt-4\.1|gpt-5|\bo[34]\b|\bo[34]-|claude|gemini|vision|[-_/]vl\b|\bvl[-_]|llava|pixtral|grok-4|llama-4|gemma-3/i;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const DEFAULT_CONTEXT_WINDOW = 128000;
const DEFAULT_MAX_TOKENS = 8192;
const REASONING_MAX_TOKENS = 32768;

function supportsVision(modelId) {
  return VISION_MODEL.test(String(modelId || ''));
}

function supportsReasoning(style, modelId) {
  const id = String(modelId || '');
  return style === 'anthropic_messages'
    ? REASONING_ANTHROPIC_MODEL.test(id)
    : REASONING_OPENAI_MODEL.test(id) || DEEPSEEK_V4_MODEL.test(id);
}

const REASONING_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

async function reasoningLevels(providerId, modelId) {
  const model = shared.state.models.getModel(providerId, modelId);
  if (!model) return [];
  const { getSupportedThinkingLevels } = await import('@earendil-works/pi-ai');
  return getSupportedThinkingLevels(model).filter((level) => REASONING_EFFORTS.includes(level));
}

function thinkingLevelFor(levels, effort) {
  if (!levels.length) return 'off';
  const wanted = REASONING_EFFORTS.indexOf(REASONING_EFFORTS.includes(effort) ? effort : 'low');
  return levels.filter((level) => REASONING_EFFORTS.indexOf(level) <= wanted).at(-1) ?? levels[0];
}

async function providerInfo(provider) {
  return bridge('agent_internal_provider', { provider });
}

function sanitizeProviderError(message) {
  let safe = String(message || '');
  for (const record of shared.providers.values()) {
    const info = record.info;
    for (const secret of [info.api_key, ...Object.values(info.extra_headers || {}), ...(record.secrets || [])]) {
      if (typeof secret === 'string' && secret) {
        safe = safe.replaceAll(secret, '<REDACTED>');
        if (secret.toLowerCase().startsWith('bearer ') && secret.length >= 15)
          safe = safe.replaceAll(secret.slice(7), '<REDACTED>');
      }
    }
  }
  return safe;
}

async function ensureProvider(providerId, modelId) {
  const override = shared.providerOverrides.get(providerId);
  if (override) {
    shared.state.models.setProvider(override);
    return;
  }
  const info = await providerInfo(providerId);
  const existing = shared.providers.get(providerId);
  if (
    existing &&
    existing.modelIds.has(modelId) &&
    existing.info.base_url === info.base_url &&
    JSON.stringify(existing.info.capabilities || {}) === JSON.stringify(info.capabilities || {}) &&
    shared.state.models.getModel(providerId, modelId)
  )
    return;
  const record = existing || { info, modelIds: new Set(), secrets: new Set() };
  record.info = info;
  if (modelId) record.modelIds.add(modelId);
  shared.providers.set(providerId, record);
  shared.state.models.setProvider(await buildProvider(record));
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
    await recordProfileUsage(session, message.usage);
  } catch {}
  if (message.stopReason !== 'stop') throw new Error(`el revisor no terminó (${message.stopReason})`);
  const text = (message.content || [])
    .filter((block) => block && block.type === 'text')
    .map((block) => block.text || '')
    .join('\n');
  if (!text.trim()) throw new Error('el revisor no devolvió texto');
  return text;
}

const OPENAI_NATIVE_HOST = /(^|\.)(openai\.com|openrouter\.ai|openai\.azure\.com)$/i;
const LONG_CACHE_HOST = /(^|\.)(openai\.com|openrouter\.ai|anthropic\.com)$/i;

function modelDefinition(info, id, api, verified, catalogModel) {
  const capabilities = info.capabilities || {};
  const catalog = catalogModel || verified || {};
  const contextWindow = Number(capabilities.context_window) || Number(catalog.contextWindow) || DEFAULT_CONTEXT_WINDOW;
  const working = compaction.workingWindow(contextWindow);
  const rates = catalog.cost || {};
  let host = '';
  try {
    host = new URL(info.base_url).hostname;
  } catch {}
  const classic = info.custom && api === 'openai-completions' && !OPENAI_NATIVE_HOST.test(host);
  const official = LONG_CACHE_HOST.test(host);
  const flags = official && verified && verified.api === api ? verified.compat || {} : {};
  const compat = {
    ...(official ? {} : { supportsLongCacheRetention: false }),
    ...(flags.supportsMidConvoSystemMessages && flags.supportsMidConvoToolChanges
      ? { supportsMidConvoSystemMessages: true, supportsMidConvoToolChanges: true }
      : {}),
    ...(api === 'openai-completions' && /(^|\.)openrouter\.ai$/i.test(host) && id.startsWith('anthropic/')
      ? { cacheControlFormat: 'anthropic' }
      : {}),
    ...(classic ? { supportsStore: false, supportsDeveloperRole: false, maxTokensField: 'max_tokens' } : {}),
    ...(flags.forceAdaptiveThinking ? { forceAdaptiveThinking: true } : {}),
  };
  const reasoning =
    typeof capabilities.reasoning === 'boolean'
      ? capabilities.reasoning
      : typeof catalog.reasoning === 'boolean'
        ? catalog.reasoning
        : supportsReasoning(info.style, id);
  const thinkingLevelMap =
    catalog.thinkingLevelMap || (reasoning && DEEPSEEK_V4_MODEL.test(id) ? DEEPSEEK_V4_LEVEL_MAP : undefined);
  return {
    id,
    name: id,
    api,
    provider: info.provider,
    baseUrl: info.base_url,
    input: (typeof capabilities.vision === 'boolean' ? capabilities.vision : supportsVision(id))
      ? ['text', 'image']
      : ['text'],
    cost: {
      input: Number(rates.input) || 0,
      output: Number(rates.output) || 0,
      cacheRead: Number(rates.cacheRead) || 0,
      cacheWrite: Number(rates.cacheWrite) || 0,
      ...(Array.isArray(rates.tiers) ? { tiers: rates.tiers } : {}),
    },
    contextWindow: compaction.compactionWindow(
      working,
      (shared.state && shared.state.compaction) || compaction.DEFAULT_POLICY,
    ),
    workingWindow: working,
    maxTokens: Math.min(
      Number(catalog.maxTokens) || (reasoning ? REASONING_MAX_TOKENS : DEFAULT_MAX_TOKENS),
      Math.floor(contextWindow / 4),
    ),
    reasoning,
    ...(reasoning && thinkingLevelMap ? { thinkingLevelMap } : {}),
    ...(Object.keys(compat).length ? { compat } : {}),
  };
}

const MODEL_CATALOGS = {
  openai: ['@earendil-works/pi-ai/providers/openai.models', 'OPENAI_MODELS'],
  anthropic: ['@earendil-works/pi-ai/providers/anthropic.models', 'ANTHROPIC_MODELS'],
  openrouter: ['@earendil-works/pi-ai/providers/openrouter.models', 'OPENROUTER_MODELS'],
};

const CATALOG_HOSTS = [
  ['anthropic', 'anthropic_messages', /(^|\.)api\.anthropic\.com$/i],
  ['openai', 'openai_chat', /(^|\.)api\.openai\.com$/i],
  ['openrouter', 'openai_chat', /(^|\.)openrouter\.ai$/i],
];

function catalogFor(info) {
  if (MODEL_CATALOGS[info.provider]) return info.provider;
  let host = '';
  try {
    host = new URL(info.base_url).hostname;
  } catch {}
  const match = CATALOG_HOSTS.find(([, style, pattern]) => style === info.style && pattern.test(host));
  return match ? match[0] : null;
}

async function catalogModels(provider) {
  const entry = MODEL_CATALOGS[provider];
  if (!entry) return {};
  const module = await import(entry[0]);
  return module[entry[1]] || {};
}

async function buildProvider(record) {
  const { createProvider } = await import('@earendil-works/pi-ai');
  const { info, modelIds } = record;
  const anthropic = info.style === 'anthropic_messages';
  const api = anthropic ? 'anthropic-messages' : 'openai-completions';
  const providerId = info.provider;
  const catalog = await catalogModels(catalogFor(info));
  return createProvider({
    id: providerId,
    name: providerId,
    baseUrl: info.base_url,
    auth: {
      apiKey: {
        name: `${providerId} API key`,
        resolve: async () => {
          const fresh = await providerInfo(providerId);
          for (const secret of [fresh.api_key, ...Object.values(fresh.extra_headers || {})]) record.secrets.add(secret);
          record.info = fresh;
          return {
            auth: {
              apiKey: fresh.api_key || (fresh.auth_type === 'none' ? 'antares-local' : undefined),
              baseUrl: fresh.base_url || undefined,
              headers: fresh.extra_headers || undefined,
            },
          };
        },
      },
    },
    models: [...modelIds].map((id) => modelDefinition(info, id, api, anthropic ? catalog[id] : undefined, catalog[id])),
    api: withWorkingWindow(
      anthropic
        ? withCacheTelemetry(shared.deps.aiAnthropic.anthropicMessagesApi())
        : cappedOpenAIApi(withCacheTelemetry(shared.deps.aiOpenai.openAICompletionsApi())),
    ),
  });
}

const modelRoutes = new WeakMap();

function routeModelRequests(models, retry) {
  const stream = models.streamSimple.bind(models);
  models.streamSimple = (primary, input, options) => {
    const route = modelRoutes.get(input.messages[0]);
    if (!route) return stream(primary, input, options);
    const key = (ref) => `${ref.provider}/${ref.model}`;
    const refs = [...new Map([
      { provider: primary.provider, model: primary.id }, ...route.backups,
    ].map((ref) => [key(ref), ref])).values()];
    const first = route.selected ? refs.findIndex((ref) => key(ref) === route.selected) : 0;
    const hasImages = input.messages.some((message) =>
      Array.isArray(message.content) && message.content.some((part) => part.type === 'image'));
    let result;
    return {
      result: async () => result,
      async *[Symbol.asyncIterator]() {
        const { isRetryableAssistantError } = await import('@earendil-works/pi-ai/utils/retry');
        for (const [index, ref] of refs.entries()) {
          if (index < first || (index > first && route.blocked)) continue;
          options.signal.throwIfAborted();
          let model = primary;
          let requestOptions = options;
          if (index > 0) {
            try {
              await ensureProvider(ref.provider, ref.model);
              model = models.getModel(ref.provider, ref.model);
            } catch {
              options.signal.throwIfAborted();
              model = undefined;
            }
            if (!model || (hasImages && !model.input.includes('image'))) {
              if (index === first) throw new Error('El modelo de respaldo activo no está disponible para esta solicitud');
              continue;
            }
            const levels = await reasoningLevels(ref.provider, ref.model);
            const reasoning = options.reasoning && thinkingLevelFor(levels, options.reasoning);
            requestOptions = { ...options, reasoning: reasoning === 'off' ? undefined : reasoning };
          }
          const events = stream(model, input, requestOptions);
          let emitted = false;
          for await (const event of events) {
            if (event.type === 'error' || event.type === 'done' || !event.partial?.content.length) continue;
            emitted = true;
            yield event;
          }
          result = await events.result();
          const status = /^(?:(?:HTTP|Error)\s+)?(429|5\d\d)(?:\b|:)/i.test(result.errorMessage || '');
          if (result.stopReason !== 'error' || !status || emitted || options.signal.aborted ||
              (index === first && retry.enabled && route.attempt <= retry.maxRetries && isRetryableAssistantError(result))) {
            if (index > 0 && (emitted || !['error', 'aborted'].includes(result.stopReason))) {
              await route.select(key(ref));
            }
            return;
          }
        }
      },
    };
  };
}

async function routeRequest(messages, profile, rounds, api, context) {
  if (!messages.length) return;
  const { harness, BudgetDoc } = shared.state;
  const { LiveDoc } = shared.deps.pi;
  const budget = await api.snapshot(BudgetDoc, api.conversationId, context);
  let route = budget?.modelRoute;
  if (!route && rounds === 0 && profile?.fallback_models?.length) {
    route = { backups: profile.fallback_models };
    await harness.commit(async (tx) => {
      (await tx.doc(BudgetDoc, api.conversationId)).modelRoute = route;
    }, context);
  }
  if (!route) return;
  const live = await api.snapshot(LiveDoc, api.conversationId, context);
  const first = { ...messages[0] };
  modelRoutes.set(first, {
    ...route,
    attempt: live.generation.attempt,
    select: async (selected) => {
      const record = turnState(api.conversationId).log;
      if (record) record.routed_model = sanitizeProviderError(selected);
      if (selected === route.selected) return;
      await harness.commit(async (tx) => {
        const current = await tx.doc(BudgetDoc, api.conversationId);
        if (current.run === budget.run) current.modelRoute.selected = selected;
      }, context);
    },
  });
  return [first, ...messages.slice(1)];
}

async function blockModelFallback(api, context) {
  const { harness, BudgetDoc } = shared.state;
  const route = (await api.snapshot(BudgetDoc, api.conversationId, context))?.modelRoute;
  if (!route || route.blocked) return;
  await harness.commit(async (tx) => {
    (await tx.doc(BudgetDoc, api.conversationId)).modelRoute.blocked = true;
  }, context);
}

function withWorkingWindow(api) {
  const wrap = (stream) => (model, context, options) => {
    if (!model?.workingWindow) return stream(model, context, options);
    return stream({ ...model, contextWindow: model.workingWindow }, context, {
      ...options,
      onPayload: async (payload, target) => {
        tokenEstimator ||= await import('@earendil-works/pi-ai/utils/estimate');
        const input = (context.messages || []).reduce(
          (sum, message) => sum + tokenEstimator.estimateMessageTokens(message),
          0,
        );
        if (input >= model.workingWindow) {
          throw new Error(
            'context_length_exceeded: el encargo y su contexto superan la ventana del modelo. Reduce los adjuntos o divide el encargo.',
          );
        }
        return options?.onPayload?.(payload, target);
      },
    });
  };
  return { ...api, stream: wrap(api.stream), streamSimple: wrap(api.streamSimple) };
}

function capOpenAITools(payload) {
  const tools = payload && payload.tools;
  if (!Array.isArray(tools) || tools.length <= MAX_OPENAI_TOOLS) return payload;
  const nameOf = (tool) => ((tool && (tool.function || tool.custom)) || {}).name;
  const called = new Set((payload.messages || []).flatMap((message) => (message.tool_calls || []).map(nameOf)));
  // Prioridad: llamadas del turno y proxy MCP, nativas sin efecto, nativas con efecto y, al final,
  // las MCP de la cargada más recientemente a la más antigua.
  const rank = (tool, index) => {
    const name = nameOf(tool);
    const spec = shared.toolSpecs.get(name);
    if (called.has(name) || mcpProxy.META.has(name)) return [0, index];
    if (!mcpProxy.isMcp(spec)) return [spec?.gated ? 2 : 1, index];
    return [3, -index];
  };
  const kept = new Set(
    tools
      .map((tool, index) => [...rank(tool, index), index])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1])
      .slice(0, MAX_OPENAI_TOOLS)
      .map(([, , index]) => index),
  );
  const dropped = tools.filter((_, index) => !kept.has(index)).map(nameOf);
  try {
    require('./app-log').appendLogEvent('WARN', 'agent_tools_capped', {
      limit: MAX_OPENAI_TOOLS,
      offered: tools.length,
      dropped: dropped.length,
      dropped_tools: dropped.slice(0, 40).join(','),
    });
  } catch {}
  return { ...payload, tools: tools.filter((_, index) => kept.has(index)) };
}

function cappedOpenAIApi(api) {
  const wrap = (stream) => (model, context, options) =>
    stream(model, context, {
      ...options,
      onPayload: async (payload, target) => {
        const next = options && options.onPayload ? await options.onPayload(payload, target) : undefined;
        const capped = capOpenAITools(next === undefined ? payload : next);
        const sessionId = options?.sessionId;
        if (sessionId && options.cacheRetention !== 'none' && !capped?.prompt_cache_key) {
          const url = URL.parse(target?.baseUrl || model?.baseUrl || '');
          if (url?.origin === 'https://api.x.ai') return { ...capped, prompt_cache_key: sessionId };
        }
        return capped;
      },
    });
  return { ...api, stream: wrap(api.stream), streamSimple: wrap(api.streamSimple) };
}

async function allToolSpecs() {
  const { tools } = await bridge('agent_internal_tools', {});
  for (const tool of tools) {
    if (tool.delegable === undefined) tool.delegable = tool.kind === 'backend' && tool.replay_safe === true;
  }
  const merged = new Map(tools.map((tool) => [tool.name, tool]));
  const scheduleTool = require('./agent-tasks').TOOL;
  merged.set(scheduleTool.name, scheduleTool);
  const reportTool = require('./agent-task-utils').TASK_REPORT_TOOL;
  merged.set(reportTool.name, reportTool);
  const eventTool = require('./agent-events').TOOL;
  merged.set(eventTool.name, eventTool);
  for (const tool of nativeTools().nativeToolSpecs()) {
    const current = merged.get(tool.name);
    merged.set(tool.name, {
      ...current,
      ...tool,
      ...(tool.inheritSchema && current ? { inputSchema: current.inputSchema } : {}),
    });
  }
  const saved = Object.values(await profiles()).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  if (saved.length > 0) {
    const tasks = require('./agent-tasks');
    for (const tool of [
      tasks.DELEGATE_TOOL,
      tasks.CHECK_TOOL,
      tasks.TRANSCRIPT_TOOL,
      tasks.MESSAGE_TOOL,
      tasks.STOP_TOOL,
      tasks.WAKE_TOOL,
      tasks.PROGRESS_NOTE_TOOL,
      require('./agent-rooms').TOOL,
    ]) {
      merged.set(tool.name, tool);
    }
    merged.set(SUBAGENT_TOOL, {
      name: SUBAGENT_TOOL,
      description:
        `Delega trabajo acotado en uno de los agentes guardados del usuario y devuelve el resultado con sus pasos y su rol. ` +
        `Por defecto solo lee; role=reviewer pide una revisión y role=worker solo funciona si la ficha del agente tiene ese rol, ` +
        `con cada efecto aprobado en esta conversación. Admiten task o hasta ${SUBAGENT_MAX_TASKS} tasks agrupadas. ` +
        `output_schema valida la respuesta como JSON Schema. No hay delegación recursiva (profundidad máxima ${SUBAGENT_MAX_DEPTH}). ` +
        `${shared.DELEGATION_GUIDE} ` +
        `Agentes disponibles: ${saved.map((profile) => `«${profile.name}» (${String(profile.description || 'agente personalizado').slice(0, SUBAGENT_DESCRIPTION_MAX)})`).join('; ')}.`,
      gated: false,
      kind: 'subagent',
      inputSchema: {
        type: 'object',
        properties: {
          agent: {
            type: 'string',
            description: 'Identificador del agente mencionado o nombre exacto y único del agente guardado',
          },
          task: { type: 'string', description: 'Encargo concreto y autocontenido para el subagente' },
          tasks: {
            type: 'array',
            minItems: 1,
            maxItems: SUBAGENT_MAX_TASKS,
            description: 'Encargos que se ejecutan en orden y se devuelven agrupados; no lo combines con task',
            items: {
              type: 'object',
              properties: {
                task: { type: 'string', description: 'Encargo concreto y autocontenido' },
                role: { type: 'string', enum: ['explorer', 'reviewer', 'worker'] },
                exclude_tools: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'Herramientas que este encargo no debe usar',
                },
                output_schema: { type: 'object', description: 'JSON Schema que debe cumplir la respuesta' },
              },
              required: ['task'],
            },
          },
          role: {
            type: 'string',
            enum: ['explorer', 'reviewer', 'worker'],
            description: 'Rol del encargo; worker requiere que la ficha lo permita',
          },
          exclude_tools: {
            type: 'array',
            items: { type: 'string' },
            description: 'Sustrae herramientas de las que permite la ficha',
          },
          output_schema: { type: 'object', description: 'JSON Schema que debe cumplir la respuesta final' },
        },
        required: ['agent'],
      },
    });
  } else {
    merged.delete(SUBAGENT_TOOL);
    merged.delete('agent_delegate');
    merged.delete('agent_message');
    merged.delete('agent_check');
    merged.delete('agent_stop');
    merged.delete('agent_wake_parent');
    merged.delete('agent_progress_note');
    merged.delete('agent_room');
  }
  merged.set(TOOLS_LOAD, {
    name: TOOLS_LOAD,
    description:
      'Catálogo · tools_load (sin efectos): busca herramientas de Antares que aún no tienes por texto o por módulo y ' +
      'las habilita desde la siguiente ronda. Sin argumentos lista los módulos disponibles. Úsala cuando el encargo ' +
      'necesite un módulo de Antares (reportes, Canvas, AutoIMG, Espacios, conexiones, MCP…).',
    gated: false,
    kind: 'meta',
    module: 'agent',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Qué necesitas hacer o el nombre aproximado de la herramienta' },
        modules: { type: 'array', items: { type: 'string' }, description: 'Módulos cuyas herramientas quieres cargar' },
        names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Nombres exactos de herramientas para cargar, por ejemplo los que devuelve mcp_search',
        },
      },
    },
  });
  merged.set('sessions_search', {
    name: 'sessions_search',
    description:
      'Busca texto en conversaciones locales anteriores y devuelve fragmentos con su conversación y mensaje de origen. ' +
      'No busca razonamiento ni resultados de herramientas. Usa session_id para limitar la búsqueda a una conversación.',
    gated: false,
    kind: 'meta',
    module: 'agent',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 200 },
        session_id: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 10 },
      },
      required: ['query'],
    },
  });
  const proxied = mcpProxy.proxiedServers([...merged.values()]);
  if (proxied.size) {
    for (const spec of merged.values()) {
      if (mcpProxy.isMcp(spec) && proxied.has(spec.mcp_server)) merged.set(spec.name, { ...spec, proxied: true });
    }
    for (const spec of mcpProxy.SPECS) merged.set(spec.name, spec);
  }
  return [...merged.values()].map((spec) => ({ ...spec, channel: channelFor(spec.name, spec.module) }));
}

async function searchSessions(args, currentSessionId, context) {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query || query.length > 200) throw validation('Indica un texto de búsqueda de hasta 200 caracteres');
  const limit = args.limit === undefined ? 5 : args.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw validation('El límite debe estar entre 1 y 10');
  if (args.session_id !== undefined && typeof args.session_id !== 'string')
    throw validation('Indica una conversación válida');
  const words = normal(query).split(/\s+/);
  const ranked = sessionSearch.available();
  const docs = [];
  const candidates = Object.values(await sessions())
    .filter(
      (session) =>
        !session.deleted && (args.session_id ? session.id === args.session_id : session.id !== currentSessionId),
    )
    .sort((first, second) => (second.updated_at || 0) - (first.updated_at || 0));
  const matches = [];
  let searched = 0;
  let truncated = false;
  for (const session of candidates) {
    if (context?.abortSignal?.aborted) throw aborted();
    const conv = await shared.state.harness.conversation(session.conversationId, context);
    if (!conv) continue;
    searched += 1;
    let cursor;
    for (let pageIndex = 0; pageIndex < 4; pageIndex += 1) {
      if (context?.abortSignal?.aborted) throw aborted();
      const page = await conv.entries({}, 500, cursor, context);
      for (const entry of page.items) {
        if (!['pi.user', 'pi.assistant'].includes(entry.kind)) continue;
        const message = entry.model && entry.model[0];
        if (!message) continue;
        const text =
          typeof message.content === 'string'
            ? message.content
            : (message.content || [])
                .filter((block) => block.type === 'text' && !String(block.text || '').startsWith(shared.CONTEXT_MARKER))
                .map((block) => block.text || '')
                .join('');
        if (text.startsWith(shared.CHECK_MARKER)) continue;
        const safe = sanitizeProviderError(text);
        if (ranked) {
          if (safe.trim()) docs.push({ session, entry, message, text: safe, ts: message.timestamp || 0 });
          continue;
        }
        const normalized = normal(safe);
        if (!words.every((word) => normalized.includes(word))) continue;
        const start = Math.max(0, normalized.indexOf(words[0]) - 80);
        matches.push({
          session_id: session.id,
          title: session.title,
          message_id: entry.id,
          role: message.role,
          ts: message.timestamp || 0,
          excerpt: `${start ? '…' : ''}${safe.slice(start, start + 300)}${safe.length > start + 300 ? '…' : ''}`,
        });
        if (matches.length >= limit) return { matches, searched_sessions: searched, truncated: true };
      }
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    if (cursor) truncated = true;
  }
  if (ranked) {
    const order = sessionSearch.rank(query, docs);
    const picked = order
      ? order.map(({ index, snippet }) => ({ ...docs[index], excerpt: snippet }))
      : docs.filter((doc) => words.every((word) => normal(doc.text).includes(word)));
    for (const doc of picked.slice(0, limit)) {
      const start = Math.max(0, normal(doc.text).indexOf(words[0]) - 80);
      matches.push({
        session_id: doc.session.id,
        title: doc.session.title,
        message_id: doc.entry.id,
        role: doc.message.role,
        ts: doc.ts,
        excerpt:
          doc.excerpt ?? `${start ? '…' : ''}${doc.text.slice(start, start + 300)}${doc.text.length > start + 300 ? '…' : ''}`,
      });
    }
    truncated = truncated || picked.length > limit;
  }
  return { matches, searched_sessions: searched, truncated };
}

function defaultToolNames(specs) {
  const visible = specs.filter((spec) => !spec.proxied);
  if (specs.length <= MAX_DEFAULT_TOOLS && visible.length === specs.length) return null;
  if (visible.length < specs.length && visible.length <= MAX_DEFAULT_TOOLS) return visible.map((spec) => spec.name);
  return visible.filter((spec) => CORE_MODULES.has(spec.module) || CORE_TOOLS.has(spec.name)).map((spec) => spec.name);
}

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

function moduleToolNames(modules) {
  const wanted = new Set(modules);
  return [...shared.toolSpecs.values()].filter((spec) => wanted.has(spec.module)).map((spec) => spec.name);
}

function normal(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

const SEARCH_STOPWORDS = new Set([
  'para',
  'con',
  'los',
  'las',
  'del',
  'una',
  'uno',
  'unos',
  'unas',
  'que',
  'por',
  'como',
  'mas',
  'quiero',
  'necesito',
  'hacer',
  'este',
  'esta',
  'esto',
  'ese',
  'esa',
  'sus',
  'mis',
  'sobre',
  'desde',
  'hasta',
  'entre',
  'cuando',
  'donde',
  'todo',
  'todos',
  'toda',
  'todas',
  'muy',
  'sin',
  'hay',
  'puedes',
  'favor',
  'usuario',
  'requiere',
  'aprobacion',
  'solo',
  'lectura',
  'efecto',
  'the',
  'and',
  'for',
  'with',
]);

function rankTools(specs, args) {
  const modules = Array.isArray(args.modules) ? args.modules.map(String) : [];
  const query = normal(args.query);
  const words = query.split(/[^a-z0-9_]+/).filter((word) => word.length > 2 && !SEARCH_STOPWORDS.has(word));
  const catalog = require('../shared/agent-modules.json').modules;
  const hints = (module) => normal([module, catalog[module]?.label, ...(catalog[module]?.aliases || [])].join(' '));
  const score = (spec) => {
    if (modules.includes(spec.module)) return 100;
    if (words.includes(normal(spec.name))) return 50;
    const name = normal(spec.name);
    const hint = hints(spec.module);
    const description = normal(`${spec.label || ''} ${spec.description || ''}`);
    return words.reduce(
      (total, word) =>
        total + (name.includes(word) ? 3 : 0) + (hint.includes(word) ? 2 : 0) + (description.includes(word) ? 1 : 0),
      0,
    );
  };
  const scored = specs
    .map((spec) => [spec, score(spec)])
    .filter(([, value]) => value > 0)
    .sort((a, b) => b[1] - a[1]);
  const floor = scored.length ? Math.ceil(scored[0][1] / 2) : 0;
  return scored
    .filter(([, value]) => value >= floor)
    .slice(0, MAX_LOADED_TOOLS)
    .map(([spec]) => spec);
}

async function loadTools(args, sessionId, context) {
  const conv = await conversation(sessionId);
  const enabled = new Set((await conv.agent(context)).tools.map((tool) => tool.name));
  const allows = await profileToolFilter(await requireSession(sessionId));
  const specs = [...shared.toolSpecs.values()].filter(
    (spec) =>
      (spec.kind !== 'meta' ||
        [
          'task_schedule',
          'agent_delegate',
          'agent_message',
          'agent_check',
          'agent_stop',
          'agent_room',
          'wait_event',
          ...mcpProxy.META,
        ].includes(spec.name)) &&
      (!allows || allows(spec.name)),
  );
  const modules = Array.isArray(args.modules) ? args.modules.map(String) : [];
  const names = Array.isArray(args.names) ? args.names.map(String) : [];
  const words = normal(args.query)
    .split(/[^a-z0-9_]+/)
    .filter((word) => word.length > 2);
  if (!modules.length && !words.length && !names.length) {
    const catalog = new Map();
    for (const spec of specs) {
      const id = spec.module || 'otros';
      const item = catalog.get(id) || { module: id, tools: 0, loaded: 0 };
      item.tools += 1;
      if (enabled.has(spec.name)) item.loaded += 1;
      catalog.set(id, item);
    }
    return {
      text: JSON.stringify({ modules: [...catalog.values()].sort((a, b) => a.module.localeCompare(b.module)) }),
    };
  }
  const found = names.length
    ? specs.filter((spec) => names.includes(spec.name)).slice(0, MAX_LOADED_TOOLS)
    : rankTools(specs, args);
  const added = found.filter((spec) => !enabled.has(spec.name)).map((spec) => spec.name);
  const text = JSON.stringify({
    loaded: added,
    already_enabled: found.filter((spec) => enabled.has(spec.name)).map((spec) => spec.name),
    tools: found.map((spec) => ({
      name: spec.name,
      module: spec.module || null,
      gated: !!spec.gated,
      description: String(spec.description || '').slice(0, 160),
    })),
    ...(found.length ? {} : { note: 'Sin coincidencias; llama a tools_load sin argumentos para ver los módulos' }),
  });
  return { text, added };
}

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

function nativeTools() {
  return shared.nativeTools || require('./agent-native-tools');
}

function browserProfileId(session) {
  const profile = session.profile;
  return profile?.portable ? `portable:${profile.id}` : profile?.id;
}

async function nativeContext(name, sessionId, params) {
  const profileId = name.startsWith('web_') ? browserProfileId(await requireSession(sessionId)) : undefined;
  return nativeTools().nativeToolContext(name, sessionId, params, profileId);
}

function contextWindowFor(session) {
  const model =
    shared.state &&
    shared.state.models &&
    shared.state.models.getModel(session && session.provider, session && session.model);
  if (model && Number(model.contextWindow) > 0) return Number(model.workingWindow || model.contextWindow);
  const record = shared.providers.get(session && session.provider);
  const window = Number(record && record.info && record.info.capabilities && record.info.capabilities.context_window);
  return compaction.workingWindow(window > 0 ? window : DEFAULT_CONTEXT_WINDOW);
}

function compactionWindowFor(session) {
  const model =
    shared.state &&
    shared.state.models &&
    shared.state.models.getModel(session && session.provider, session && session.model);
  if (model && Number(model.contextWindow) > 0) return Number(model.contextWindow);
  return compaction.compactionWindow(contextWindowFor(session), shared.state && shared.state.compaction);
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
            resolvePortableProfile(shared.state.portableProfiles, api.conversationId);
            const rounds = await toolBudget(api, context);
            if (rounds >= MAX_TOOL_STEPS) await pauseForBudget(api, context);
            const session = (await sessions())[await sessionForConversation(api.conversationId, api, context)];
            const profile = await sessionProfile(session);
            const budget = await profileBudget(profile);
            if (budget?.exhausted) await pauseForBudget(api, context, budget.usdExhausted ? 'usd_budget' : 'token_budget');
            await noteTurnStart(api, messages || []);
            const currentMemory = withoutOldMemorySnapshots(messages);
            const turn = shared.turns.get(api.conversationId);
            const prepared = withSentNotices(api.conversationId, envelopeToolResults(currentMemory), (list) => {
              const planned = planReminder(list, turn, rounds);
              return budgetWarning(planned || list, rounds) || planned;
            });
            const compacted = await compactRequest(currentMemory, prepared, api, context);
            const next = compacted
              ? withSentNotices(api.conversationId, envelopeToolResults(compacted))
              : prepared;
            const arranged = leadingSystem(next);
            const routed = session?.profile && await routeRequest(arranged?.messages || next, profile, rounds, api, context);
            return routed ? { messages: routed } : arranged || (next !== messages ? { messages: next } : undefined);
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

let tokenEstimator;
const requestCuts = new Map();
const MAX_REQUEST_CUTS = 256;

async function compactRequest(messages, prepared, api, context) {
  const { model: ref } = await api.agent(context);
  const model = ref && api.models.getModel(ref.provider, ref.modelId);
  const window = model && (model.workingWindow || model.contextWindow);
  const budget = requestBudget(window, model && (api.settings.stream?.maxTokens ?? model.maxTokens));
  if (!budget) return undefined;
  tokenEstimator ||= await import('@earendil-works/pi-ai/utils/estimate');
  const anchor = messages.find((message) => message.role === 'user')?.timestamp;
  const previous = requestCuts.get(api.conversationId);
  const current =
    previous?.anchor === anchor && previous?.provider === ref.provider && previous?.modelId === ref.modelId
      ? previous
      : { anchor, provider: ref.provider, modelId: ref.modelId, cuts: {} };
  requestCuts.delete(api.conversationId);
  requestCuts.set(api.conversationId, current);
  if (requestCuts.size > MAX_REQUEST_CUTS) requestCuts.delete(requestCuts.keys().next().value);
  return compactMessages(messages, {
    cuts: current.cuts,
    budget,
    estimate: () => tokenEstimator.estimateContextTokens(prepared).tokens,
    messageTokens: tokenEstimator.estimateMessageTokens,
  });
}

function leadingSystem(messages) {
  const index = messages.findIndex((message) => message.role === 'system');
  if (index <= 0) return undefined;
  return { messages: [messages[index], ...messages.slice(0, index), ...messages.slice(index + 1)] };
}

function withoutOldMemorySnapshots(messages) {
  const latest = messages.findLastIndex((message) => message.role === 'system' && message.sections?.instructions !== undefined);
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
const NO_ATTACH_IMAGE = /^cua_/;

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
          ? message.content.filter((block) => block && block.type === 'toolCall').map((block) => [block.id, block.arguments])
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

async function toolBudget(api, context, completed = false) {
  const { harness, BudgetDoc } = shared.state;
  const { rounds, submission_id } = await harness.commit(async (tx) => {
    const live = await tx.doc(shared.deps.pi.LiveDoc, api.conversationId);
    const budget = await tx.doc(BudgetDoc, api.conversationId);
    const run = live.run?.inputs[0];
    if (budget.run !== run) {
      budget.run = run;
      budget.rounds = 0;
      delete budget.lastRound;
      delete budget.modelRoute;
    }
    if (completed && budget.lastRound !== api.taskId) {
      budget.rounds += 1;
      budget.lastRound = api.taskId;
    }
    return { rounds: budget.rounds, submission_id: typeof run === 'number' ? run : null };
  }, context);
  shared.rounds.set(api.conversationId, rounds);
  shared.turnRuns.set(api.conversationId, submission_id);
  return rounds;
}

async function pauseForBudget(api, context, reason = 'tool_budget') {
  const sessionId = await sessionForConversation(api.conversationId, api, context);
  const remaining = turnState(api.conversationId).remaining || [];
  await commitSessions((map) => {
    if (map[sessionId])
      map[sessionId].continuation = {
        reason,
        ...(reason === 'tool_budget' ? { rounds: MAX_TOOL_STEPS } : {}),
        pending_steps: remaining,
        created_at: Date.now(),
      };
  });
  const conv = await conversation(sessionId);
  const stopped = shared.state.harness.abortTask(api.taskId, ctx()).then(async () => {
    await conv.waitForIdle(ctx());
    return conv.submit(
      {
        type: 'write',
        requestId: `budget:${api.taskId}`,
        entry: {
          kind: shared.NOTICE_KIND,
          data: {
            text:
              (reason === 'usd_budget'
                ? 'El agente agotó su presupuesto diario en USD. Conservé un punto de continuación; ' +
                  'podrás reanudar mañana o al ampliar su presupuesto.'
                : reason === 'token_budget'
                ? 'El agente agotó su presupuesto diario de tokens. Conservé un punto de continuación; ' +
                  'podrás reanudar mañana o al ampliar su presupuesto.'
                : 'Este turno alcanzó su límite de pasos. Conservé un punto de continuación. Usa Reanudar para seguir.') +
              (remaining.length
                ? `\nPendiente: ${remaining.map((title) => `«${shared.neutralizePlanText(title)}»`).join('; ')}\n${shared.PLAN_TITLE_TRUST}`
                : ''),
          },
        },
      },
      ctx(),
    );
  });
  try {
    await shared.deps.chord.awaitWithContext(stopped, context);
  } finally {
    await closeTurnLog({ stopReason: 'aborted', errorMessage: null, content: [] }, api);
  }
}

function turnState(conversationId) {
  let turn = shared.turns.get(conversationId);
  if (!turn) {
    turn = {
      calls: new Map(),
      failures: new Map(),
      remaining: null,
      failed: null,
      checkedPlans: new Set(),
      lastVerifyCheck: null,
      planNext: null,
      planPublished: false,
      toolSeq: 0,
      lastEffectSeq: 0,
      lastObserveSeq: 0,
      effects: 0,
      sincePlan: 0,
      planReminderAt: 0,
      toolCallIds: new Map(),
      checked: false,
      silentTurns: 0,
      pendingSilent: false,
      roundProgress: false,
    };
    shared.turns.set(conversationId, turn);
  }
  return turn;
}

const TURN_SUMMARY_CHARS = 300;

function boundedSummary(value) {
  const collapsed = String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
  return collapsed.length > TURN_SUMMARY_CHARS ? `${collapsed.slice(0, TURN_SUMMARY_CHARS)}...` : collapsed;
}

function messageText(content, excludeContext = false) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter(
        (part) =>
          part &&
          part.type === 'text' &&
          (!excludeContext || !String(part.text || '').startsWith(shared.CONTEXT_MARKER)),
      )
      .map((part) => part.text)
      .join(' ');
  }
  return '';
}

function noteTurnStart(api, messages) {
  return (async () => {
    const turn = turnState(api.conversationId);
    const input = [...messages]
      .reverse()
      .find((message) => message.role === 'user' && !messageText(message.content).startsWith(shared.CHECK_MARKER));
    if (turn.emptyAnswerInput !== input?.timestamp) {
      turn.emptyAnswerInput = input?.timestamp;
      delete turn.emptyAnswerRetried;
      turn.silentTurns = 0;
      turn.pendingSilent = false;
      turn.roundProgress = false;
    }
    if (turn.log) return;
    const sessionId = (await sessionForConversation(api.conversationId, api, null)) || '';
    let agent = '';
    try {
      const session = sessionId ? await requireSession(sessionId) : null;
      agent = session ? `${session.provider || ''}/${session.model || ''}` : '';
    } catch {}
    turn.log = {
      turn_id: `turn_${crypto.randomUUID()}`,
      session_id: sessionId,
      agent,
      started_at: new Date().toISOString(),
      input_summary: boundedSummary(messageText(lastUserContent(messages), true)),
      tool_calls: [],
    };
  })().catch((err) => {
    console.error('[agent] registro de turnos: inicio no registrado:', (err && err.message) || err);
  });
}

function lastUserContent(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i] && messages[i].role === 'user') return messages[i].content;
  }
  return '';
}

function noteSecurityReview(api, name, review) {
  try {
    const turn = shared.turns.get(api.conversationId);
    if (!turn || !turn.log) return;
    turn.log.security_reviews ||= [];
    if (turn.log.security_reviews.length >= 20) return;
    turn.log.security_reviews.push({
      method: String(name || ''),
      verdict: String((review && review.verdict) || ''),
      reason: boundedSummary((review && review.reason) || ''),
    });
  } catch (err) {
    console.error('[agent] registro de turnos: revisión no registrada:', (err && err.message) || err);
  }
}

function noteToolResult(api, name, text, isError) {
  try {
    const turn = shared.turns.get(api.conversationId);
    if (!turn || !turn.log) return;
    turn.log.tool_calls.push({
      name: String(name || ''),
      applied: !isError,
      verified: { kind: 'capture', value: boundedSummary(text) },
    });
  } catch (err) {
    console.error('[agent] registro de turnos: llamada no registrada:', (err && err.message) || err);
  }
}

async function closeTurnLog(message, api) {
  const turn = shared.turns.get(api.conversationId);
  const record = turn && turn.log;
  if (!record) return;
  const stopReason = message && message.stopReason;
  if (stopReason !== 'stop' && stopReason !== 'error' && stopReason !== 'aborted' && stopReason !== 'length') return;
  turn.log = null;
  const error = message && message.errorMessage ? String(message.errorMessage) : null;
  try {
    appendTurn({
      turn_id: record.turn_id,
      session_id: record.session_id,
      agent: record.agent || '',
      ...(record.routed_model ? { routed_model: record.routed_model } : {}),
      started_at: record.started_at,
      ended_at: new Date().toISOString(),
      status: stopReason === 'stop' && !error ? 'ok' : stopReason === 'aborted' ? 'failed' : 'error',
      tool_calls: record.tool_calls,
      security_reviews: record.security_reviews,
      input_summary: record.input_summary || '',
      output_summary: boundedSummary(messageText(message && message.content)),
      error: stopReason === 'length' && !error ? 'respuesta truncada por límite de longitud' : error,
    });
  } catch (err) {
    console.error('[agent] registro de turnos: no se pudo escribir', record.turn_id, ':', (err && err.message) || err);
  }
}

function callSignature(name, args) {
  return `${name}:${stableJson(args || {})}`;
}

function errorSignature(message) {
  return String(message || '')
    .toLowerCase()
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/g, '<url>')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
    .replace(/(["'`«“])[^"'`»”]*["'`»”]/g, '<valor>')
    .replace(/(?:[a-z]:)?[\\/][^\s,;)]+/g, '<ruta>')
    .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g, '<id>')
    .replace(/\b[0-9a-f]{8,}\b/g, '<id>')
    .replace(/\d+(?:[.,]\d+)?/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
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

async function mailRunAllowsSend(conversationId, context) {
  const { harness } = shared.state;
  const live = await harness.snapshot(shared.deps.pi.LiveDoc, conversationId, context);
  const inputs = live?.run?.inputs || [];
  if (!inputs.length) return false;
  for (const id of inputs) {
    const submission = await harness.submission(id, context);
    const record = submission && await submission.status(context);
    if (!record || String(record.requestId || '').startsWith('schedule:')) return false;
  }
  return true;
}

async function beforeTool(call, api, context) {
  // mcp_call se evalúa como la herramienta MCP real: mismas reglas, permisos y aprobación que una llamada directa.
  const enabledName = call.name;
  if (call.name === mcpProxy.MCP_CALL) {
    const target = mcpProxy.resolveCall([...shared.toolSpecs.values()], call.arguments);
    if (target.error) return { block: target.error };
    call = { ...call, name: target.spec.name, arguments: target.args };
  }
  const spec = shared.toolSpecs.get(call.name);
  const rounds = await toolBudget(api, context);
  if (rounds >= MAX_TOOL_STEPS) return { block: LIMIT_NOTE };
  if (!spec) return { block: `Herramienta no disponible para el agente: ${call.name}` };
  const skillId = requiredSkills.get(api.conversationId);
  if (skillId && !(call.name === 'skills_read' && (call.arguments || {}).skill_id === skillId)) {
    return {
      block: `Antes de cualquier otra herramienta carga la skill elegida por el usuario con skills_read y skill_id "${skillId}".`,
    };
  }
  const sessionId = await sessionForConversation(api.conversationId, api, context);
  const session = await requireSession(sessionId);
  const trialRead = (spec.kind === 'backend' && spec.delegable === true && !spec.gated) ||
    ['task_plan', 'task_report'].includes(call.name);
  if (!trialRead) {
    const { harness, TasksDoc } = shared.state;
    const tasks = (await harness.snapshot(TasksDoc, context))?.tasks || {};
    if (Object.values(tasks).some((task) => task.session_id === sessionId &&
      task.status === 'delivering' && task.procedure_trial)) {
      return { block: 'La prueba de un procedimiento solo admite lecturas. Describe cómo ejecutarías este paso.' };
    }
  }
  if (call.name === 'mail_send' && !(await mailRunAllowsSend(api.conversationId, context))) {
    return { block: 'Una rutina no puede enviar correo. Guarda el borrador con mail_draft e informa al usuario de que quedó pendiente.' };
  }
  const childControl = !!session.delegation && CHILD_CONTROL_TOOLS.has(call.name);
  if (!childControl && !(await toolEnabled(sessionId, enabledName, context))) {
    return { block: `Herramienta deshabilitada en esta conversación: ${enabledName}` };
  }
  if (enabledName !== call.name) {
    const allows = await profileToolFilter(session);
    if (allows && !allows(call.name)) return { block: `Herramienta deshabilitada en esta conversación: ${call.name}` };
  }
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
    const detail =
      spec.name === 'web_click'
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
  if (session.delegation && !childControl && spec.delegable !== true) {
    return { block: 'El agente delegado solo puede usar lecturas idempotentes autorizadas' };
  }
  const retryDelay = Math.max(repeated.retryAt || 0, failing?.retryAt || 0) - Date.now();
  if (retryDelay > 0) {
    await waitResource(context, clampRetryAfterMs(retryDelay));
    if (!childControl && !(await toolEnabled(sessionId, enabledName, context))) {
      return { block: `Herramienta deshabilitada en esta conversación: ${enabledName}` };
    }
  }
  const mode = session.permission_mode || 'auto';
  const rules = { ...shared.globalRules, ...(session.approval_rules || {}) };
  const channel = spec.channel || channelFor(call.name, spec.module);
  const rule = rules[channel];
  const web = call.name.startsWith('web_');
  const reading = spec.name === 'task_schedule' && (call.arguments || {}).action === 'list';
  const sessionOpen = call.name === 'web_open' && !!require('./agent-browser').sessionOpenContext(call.arguments || {});
  const scopedRules = scopedRulesFor(session, api.conversationId);
  const mcpIdentity = typeof spec.mcp_server === 'string' ? { mcp_server: spec.mcp_server, mcp_tool: spec.mcp_tool } : null;
  if (scopedRules.length) {
    const early = policyEngine.evaluateScoped(
      scopedRules,
      policyEngine.extractTargets(call.name, call.arguments || {}, mcpIdentity || undefined),
    );
    if (early && early.decision === 'deny') return scopedDenyBlock(early);
  }
  if (reading || (!spec.gated && !sessionOpen && !(web && (mode === 'ask' || rule !== undefined)) &&
    !(call.name === 'mail_draft' && rule === 'deny'))) return undefined;
  if (rule === 'deny') {
    return {
      block:
        `El usuario bloqueó el canal «${channelLabel(channel)}» en esta conversación. ` +
        'No repitas esta acción: pide permiso, cambia la regla en Permisos o propone otra vía.',
    };
  }
  const unattendedApps = await unattendedAllowlist(api, context, mode, spec);
  if (unattendedApps && DESKTOP_ACTION_TOOLS.has(call.name)) {
    return {
      block:
        'En un encargo programado las acciones desktop_* no se aprueban porque no identifican la aplicación. ' +
        'Usa cua_launch_app y las herramientas cua_* sobre una app de la lista blanca del encargo.',
    };
  }
  if (unattendedApps && UNATTENDED_ACTION_TOOLS.has(call.name)) {
    const turn = turnState(api.conversationId);
    turn.uiActions = (turn.uiActions || 0) + 1;
    if (turn.uiActions > MAX_UNATTENDED_ACTIONS) {
      return {
        block:
          `Alcanzaste el techo de ${MAX_UNATTENDED_ACTIONS} acciones sobre apps de este encargo programado. ` +
          'Detente e informa de lo hecho y de lo que quedó pendiente.',
      };
    }
  }

  const callId = dispatchCallId(call.id, api.taskId);
  let approval;
  try {
    const approvedContext =
      spec.kind === 'native'
        ? await nativeContext(spec.name, sessionId, call.arguments || {})
        : undefined;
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

async function dispatchAndWait(request, context, api) {
  const signal = context && context.abortSignal;
  if (signal && signal.aborted) throw aborted();
  const first = await bridge('agent_internal_dispatch', request);
  if (signal && signal.aborted) {
    bridge('agent_internal_dispatch_cancel', { session_id: request.session_id, call_id: request.call_id }).catch(
      () => {},
    );
    throw aborted();
  }
  let result = first.result;
  let shown = 0;
  const onOutput = (output) => {
    if (!api || output.length <= shown) return;
    api.output(output.slice(shown));
    shown = output.length;
  };
  if (result === null || result === undefined) {
    result = await pollDispatch(request.session_id, request.call_id, context, onOutput);
  }
  return String(result);
}

async function validateEvidenceRefs(args, turn, sessionId) {
  const steps = Array.isArray(args && args.steps) ? args.steps : [];
  const missing = [];
  const resultsBySession = new Map();
  const toolResult = async (source, id) => {
    if (!resultsBySession.has(source)) {
      const entries = await require('./agent-projection').allEntries(await conversation(source));
      resultsBySession.set(source, new Set(entries.flatMap((entry) => {
        const message = entry.model?.[0];
        return entry.kind === 'pi.tool-result' && message && !message.isError &&
          countsAsObservation(shared.toolSpecs.get(message.toolName))
          ? [message.toolCallId] : [];
      })));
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
      const assigned = child && !child.deleted && child.delegation?.parent_session_id === sessionId &&
        child.delegation.step_id && child.delegation.step_id === step.id;
      if (assigned && ref.kind === 'tool_call' && await toolResult(source, id)) continue;
      if (assigned && ref.kind === 'artifact') {
        const { artifacts } = await bridge('agent_internal_artifacts', { session_id: source });
        if (artifacts?.some((artifact) => artifact.id === id)) continue;
      }
    } else if (ref.kind !== 'tool_call' || turn.toolCallIds?.has(id) || await toolResult(sessionId, id)) continue;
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
  const uiAction = UI_ACTION_TOOLS.has(spec.name);
  if (uiAction) require('./agent-overlay').showOverlay(sessionId, turnState(api.conversationId).uiRect);
  let text;
  let added;
  let planWarning = '';
  try {
    ({ text, added } = await dispatchTool(spec, args, sessionId, api, context));
  } catch (err) {
    text = connectionErrorResult(err);
    if (!text) {
      noteToolResult(api, spec.name, `error: ${(err && err.message) || err}`, true);
      throw err;
    }
  } finally {
    if (uiAction) require('./agent-overlay').hideOverlay(sessionId);
  }
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {}
  const rect =
    parsed &&
    (Array.isArray(parsed.window_rect)
      ? parsed.window_rect
      : parsed.window && Array.isArray(parsed.window.rect)
        ? parsed.window.rect
        : null);
  if (rect) turnState(api.conversationId).uiRect = rect;
  if (spec.name === 'task_plan' && parsed && !script.toolFailure(parsed)) {
    const refError = await validateEvidenceRefs(parsed.plan || args, turnState(api.conversationId), sessionId);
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
  if (spec.name === 'task_plan' && !isError) {
    const plan = planFromParams(parsed && parsed.plan) || planFromParams(args);
    if (plan && !(await savePlan(sessionId, plan))) {
      planWarning =
        'El plan se publicó en la conversación, pero no se pudo guardar su respaldo persistente; ' +
        'la próxima lectura lo reconstruirá desde el historial.';
    }
  }
  const image =
    isError || NO_ATTACH_IMAGE.test(spec.name) || !(await acceptsImages(api, context))
      ? null
      : await resultImage(parsed);
  const turn = turnState(api.conversationId);
  turn.toolSeq = (turn.toolSeq || 0) + 1;
  if (!isError) {
    if (spec.gated) {
      turn.lastEffectSeq = turn.toolSeq;
      turn.effects = (turn.effects || 0) + 1;
    }
    const selfObserves =
      parsed &&
      typeof parsed === 'object' &&
      (parsed.page || parsed.observation || parsed.image || parsed.screenshot);
    if (countsAsObservation(spec) || selfObserves) {
      turn.lastObserveSeq = turn.toolSeq;
    }
  }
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
  const progress =
    spec.name === 'web_click'
      ? stableJson({ url: parsed && parsed.page && parsed.page.url ? String(parsed.page.url) : '' })
      : outcome;
  const hash = crypto.createHash('sha256').update(progress).digest('hex');
  if (!isError && (!trackOutcome || repeated.outcome === undefined || repeated.outcome !== hash)) {
    turn.roundProgress = true;
  }
  repeated.uncertain = !!(parsed && parsed.uncertain === true && (spec.gated || spec.replay_safe !== true));
  const exempt = !!(
    !spec.gated &&
    spec.replay_safe === true &&
    isError &&
    parsed &&
    typeof parsed === 'object' &&
    (parsed.retryable === true || parsed.recoverable === true) &&
    parsed.uncertain !== true
  );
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
  if (trackOutcome) repeated.outcome = hash;
  if (!isError) {
    repeated.recoveries = 0;
    repeated.retryAt = 0;
  }
  const failures = turnState(api.conversationId).failures;
  if (!isError) {
    failures.delete(spec.name);
  } else {
    const message = String(
      typeof parsed.error === 'string'
        ? parsed.error
        : (parsed.error && parsed.error.message) || parsed.message || text,
    );
    const key = errorSignature(message);
    const previous = failures.get(spec.name);
    const sameCause = previous && previous.key === key;
    failures.set(spec.name, {
      key,
      message: message.replace(/\s+/g, ' ').slice(0, 160),
      count: exempt ? 0 : sameCause ? previous.count + 1 : 1,
      recoveries: (sameCause ? previous.recoveries || 0 : 0) + (exempt ? 1 : 0),
      retryAt: exempt ? repeated.retryAt : 0,
    });
  }
  noteToolResult(api, spec.name, text, isError);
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
  return {
    content: [
      ...(pre ? [{ type: 'text', text: pre }] : []),
      { type: 'text', text },
      ...(planWarning ? [{ type: 'text', text: planWarning }] : []),
      ...(image ? [image] : []),
      ...(post ? [{ type: 'text', text: post }] : []),
    ],
    isError,
    ...(added && added.length ? { control: { addTools: added } } : {}),
  };
}

async function dispatchTool(spec, args, sessionId, api, context) {
  if (spec.name === SCRIPT_TOOL) {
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
  if (spec.gated || spec.replay_safe !== true || REPLAY_SAFE_EFFECTS.has(spec.name)) await blockModelFallback(api, context);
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
    if (spec.name === 'agent_room') {
      return { text: JSON.stringify(await require('./agent-rooms').act(args || {}, sessionId)) };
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
    return loadTools(args || {}, sessionId, context);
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
    ...(spec.kind === 'native'
      ? { context: await nativeContext(spec.name, sessionId, args || {}) }
      : {}),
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
        instructions: profile.instructions,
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
  if (spec.name === 'ask_user') shared.waitingInput.add(sessionId);
  try {
    const text =
      spec.kind === 'native'
        ? await dispatchNative(spec, request, context)
        : await dispatchAndWait(request, context, api);
    return { text };
  } finally {
    if (spec.name === 'ask_user') shared.waitingInput.delete(sessionId);
  }
}

async function acceptsImages(api, context) {
  const ref = (await api.agent(context)).model;
  const model = ref && shared.state.models.getModel(ref.provider, ref.modelId);
  return !!(model && model.input.includes('image'));
}

async function resultImage(parsed) {
  const ref = parsed && (parsed.image || (parsed.observation && parsed.observation.image));
  if (!ref || typeof ref.path !== 'string' || ref.mime !== 'image/jpeg') return null;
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

async function dispatchMeta(spec, args, sessionId, api, context, options = {}) {
  const callId = options.callId || dispatchCallId(api.callId, api.taskId);
  const approvalId = options.approvalId || shared.approvalsByCall.get(callKey(sessionId, callId));
  const request = {
    session_id: sessionId,
    call_id: callId,
    name: spec.name,
    params: args || {},
    approval_id: approvalId,
    meta: true,
    gated: true,
    channel: spec.channel || channelFor(spec.name, spec.module),
  };
  const first = await bridge('agent_internal_dispatch', request);
  if (first.execute !== 'meta') {
    let result = first.result;
    if (result === null || result === undefined) {
      result = await pollDispatch(sessionId, callId, context);
    }
    return String(result);
  }
  let text;
  try {
    text = JSON.stringify(await require('./agent-tasks').schedule(args || {}, sessionId, api));
  } catch (err) {
    text = JSON.stringify({ error: String((err && err.message) || err).slice(0, 500) });
  }
  const finished = await bridge('agent_internal_dispatch_finish', {
    session_id: sessionId,
    call_id: callId,
    op_id: first.dispatch.op_id,
    result: text,
  });
  return String(finished.result);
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

async function renewMailApproval(request, context) {
  if (!request.approval_id) return;
  for (;;) {
    const session = await requireSession(request.session_id);
    const rules = { ...shared.globalRules, ...session.approval_rules };
    if (rules.mensajes === 'deny') throw new Error('El usuario bloqueó el canal «Mensajes»');
    const { approval } = await bridge('agent_internal_approval_status', { approval_id: request.approval_id });
    if (approval?.status !== 'approved' || approval.source !== 'manual' ||
      approval.context?.mail_draft?.sha256 === request.context.mail_draft.sha256) return;
    const { approval: next } = await bridge('agent_internal_approval_ensure', {
      session_id: request.session_id, call_id: request.call_id, method: request.name, params: request.params,
      channel: request.channel, context: request.context, replaces: approval.id,
    });
    request.approval_id = next.id;
    const key = callKey(request.session_id, request.call_id);
    if (shared.approvalsByCall.has(key)) shared.approvalsByCall.set(key, next.id);
    shared.liveApprovals.add(next.id);
    require('./agent-projection').notifyChanged(session.conversationId);
    try {
      let current = next;
      while (current?.status === 'pending') {
        await waitForDecision(next.id, context);
        ({ approval: current } = await bridge('agent_internal_approval_status', { approval_id: next.id }));
      }
      if (current?.status !== 'approved') return;
      request.context = await nativeTools().nativeToolContext(request.name, request.session_id, request.params);
    } finally {
      shared.liveApprovals.delete(next.id);
    }
  }
}

async function dispatchNative(spec, request, context) {
  if (spec.name === 'mail_send') await renewMailApproval(request, context);
  let first = await bridge('agent_internal_dispatch', { ...request, native: true, gated: !!spec.gated });
  while (first.busy) {
    await waitResource(context);
    if (!(await toolEnabled(request.session_id, spec.name, context))) {
      return JSON.stringify({ error: `Herramienta deshabilitada en esta conversación: ${spec.name}` });
    }
    request.context = await nativeContext(spec.name, request.session_id, request.params);
    if (spec.name === 'mail_send') await renewMailApproval(request, context);
    first = await bridge('agent_internal_dispatch', { ...request, native: true, gated: !!spec.gated });
  }
  if (first.execute !== 'native') {
    let result = first.result;
    if (result === null || result === undefined) {
      result = await pollDispatch(request.session_id, request.call_id, context);
    }
    return String(result);
  }
  let text;
  let uncertain = false;
  try {
    if (!(await toolEnabled(request.session_id, spec.name, context))) {
      throw new Error(`Herramienta deshabilitada en esta conversación: ${spec.name}`);
    }
    const session = spec.name.startsWith('web_') ? await requireSession(request.session_id) : null;
    const result = await nativeTools().runNativeTool(spec.name, request.params, {
      sessionId: request.session_id,
      approvedContext: request.context,
      ...(session
        ? {
            profileId: browserProfileId(session),
            browserMode: (await sessionProfile(session))?.browser_mode,
            signal: context?.abortSignal,
          }
        : {}),
    });
    text = JSON.stringify(result === undefined ? null : result);
  } catch (err) {
    uncertain = err?.uncertain === true;
    text = connectionErrorResult(err) || JSON.stringify({
      error: String((err && err.message) || err).slice(0, 500),
      ...(err?.code ? { code: String(err.code) } : {}),
      ...(err?.retryable === true ? { retryable: true } : {}),
      ...(err?.recoverable === true ? { recoverable: true } : {}),
      ...(Number.isFinite(err?.retryAfterMs)
        ? { retry_after_ms: Math.round(clampRetryAfterMs(err.retryAfterMs)) }
        : {}),
      ...(uncertain ? { interrupted: true, uncertain: true } : {}),
    });
  }
  const finished = await bridge('agent_internal_dispatch_finish', {
    session_id: request.session_id,
    call_id: request.call_id,
    op_id: first.dispatch.op_id,
    result: text,
    uncertain,
  });
  return String(finished.result);
}

async function dispatchApproved(approval, context) {
  try {
    const spec = (await allToolSpecs()).find((tool) => tool.name === approval.method);
    if (!spec) return JSON.stringify({ error: 'La herramienta aprobada ya no está disponible' });
    if (!(await toolEnabled(approval.session_id, spec.name, context))) {
      return JSON.stringify({ error: `Herramienta deshabilitada en esta conversación: ${spec.name}` });
    }
    const request = {
      session_id: approval.session_id,
      call_id: approval.call_id,
      name: approval.method,
      params: approval.params || {},
      approval_id: approval.id,
      channel: approval.channel || spec.channel || channelFor(spec.name, spec.module),
    };
    if (spec.kind === 'native') {
      request.context = await nativeContext(spec.name, request.session_id, request.params);
      return dispatchNative(spec, request, context);
    }
    if (spec.kind === 'meta' && spec.name === 'task_schedule' && spec.gated) {
      const taskId = dispatchTaskId(approval.call_id) || approval.call_id;
      return dispatchMeta(
        spec,
        approval.params || {},
        approval.session_id,
        { callId: providerCallId(approval.call_id), taskId },
        context,
        { callId: approval.call_id, approvalId: approval.id },
      );
    }
    return dispatchAndWait(request, context);
  } catch (err) {
    return connectionErrorResult(err) || JSON.stringify({ error: String((err && err.message) || err).slice(0, 500) });
  }
}

async function sessionProfile(session) {
  const id = session && session.profile && !session.profile.portable ? session.profile.id : null;
  return id ? (await profiles())[id] || null : null;
}

function profileDenied(profile) {
  const denied = new Set((profile && profile.tools_deny) || []);
  if (profile && profile.memory_scope === 'none') for (const name of MEMORY_TOOLS) denied.add(name);
  return denied;
}

function profileFilter(profile) {
  const denied = profileDenied(profile);
  if (!profile || (!Array.isArray(profile.tools) && !denied.size)) return null;
  const allowed = Array.isArray(profile.tools) ? new Set(profile.tools) : null;
  return (name) => (!allowed || allowed.has(name)) && !denied.has(name);
}

async function profileToolFilter(session) {
  return profileFilter(await sessionProfile(session));
}

function localDay(now = Date.now()) {
  const date = new Date(now);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const DEFAULT_UNATTENDED_DAILY_TOKENS = 2_000_000;

async function budgetFor(profile, limit) {
  const doc = limit ? await shared.state.harness.snapshot(shared.state.ProfilesDoc, ctx()) : null;
  const entry = doc && doc.usage && doc.usage[profile.id];
  const day = localDay();
  const delegated = await bridge('agent_internal_profile_usage', {
    profile_id: profile.id, day, ...(profile.daily_usd ? { include_usd: true } : {}),
  });
  const used = (entry && entry.day === day ? Number(entry.tokens) || 0 : 0) + (Number(delegated.tokens) || 0);
  const tokensExhausted = limit > 0 && used >= limit;
  const usdExhausted = !tokensExhausted && profile.daily_usd > 0 && delegated.used_usd >= profile.daily_usd;
  return { limit, used, exhausted: tokensExhausted || usdExhausted, usdExhausted, day };
}

async function profileBudget(profile) {
  const limit = Number(profile && profile.daily_tokens) || 0;
  if (!limit && !profile?.daily_usd) return null;
  return budgetFor(profile, limit);
}

async function unattendedBudget(profile) {
  const limit = Number(profile && profile.daily_tokens) || 0;
  if (limit) return budgetFor(profile, limit);
  const day = localDay();
  const doc = await shared.state.harness.snapshot(shared.state.ProfilesDoc, ctx());
  const used = Object.values((doc && doc.usage) || {})
    .filter((entry) => entry && entry.day === day)
    .reduce((sum, entry) => sum + (Number(entry.tokens) || 0), 0);
  const usdExhausted = !!profile?.daily_usd && (await budgetFor(profile, 0)).usdExhausted;
  return {
    limit: DEFAULT_UNATTENDED_DAILY_TOKENS, used, exhausted: used >= DEFAULT_UNATTENDED_DAILY_TOKENS || usdExhausted,
    usdExhausted, day,
  };
}

async function usageRoutine(session) {
  if (session.delegation?.usage_routine_id) return session.delegation.usage_routine_id;
  const { harness, TasksDoc } = shared.state;
  const live = await harness.snapshot(shared.deps.pi.LiveDoc, session.conversationId, ctx());
  const first = live?.run?.inputs[0];
  if (!first) return '';
  const handle = await harness.submission(first, ctx());
  const submission = await handle?.status(ctx());
  const match = /^(schedule|queue):([^:]+)(?::|$)/.exec(submission?.requestId || '');
  if (!match) return '';
  const tasks = (await harness.snapshot(TasksDoc, ctx()))?.tasks;
  const task = tasks?.[match[2]];
  if (task?.status !== 'delivering' || (task.target_session_id || task.session_id) !== session.id) return '';
  const routine = task?.kind === 'queue' ? tasks[task.origin_task_id] : task;
  return routine && (routine.interval_ms > 0 || routine.trigger) ? routine.id : '';
}

async function recordDailyUsage(session, message) {
  const usage = usageCounts(message.usage);
  if (!session || !Object.values(usage).some(Boolean)) return;
  try {
    const privateUsage = session.incognito === true || session.delegation?.usage_private === true;
    await bridge('agent_internal_profile_usage_record', {
      profile_id: session.profile?.id || '',
      routine_id: session.conversationId && !privateUsage ? await usageRoutine(session) : '',
      private: privateUsage,
      provider: message.provider || session.provider || '',
      model: message.model || session.model || '',
      usage,
    });
  } catch {
    require('./app-log').appendLogEvent('WARN', 'agent.daily_usage_write_failed');
  }
}

async function recordProfileUsage(session, message) {
  await recordDailyUsage(session, message);
  const { usage } = message;
  const id = session && session.profile && !session.profile.portable ? session.profile.id : null;
  const tokens = (Number(usage && usage.input) || 0) + (Number(usage && usage.output) || 0);
  if (!id || !tokens) return;
  const day = localDay();
  await shared.state.harness.commit(async (tx) => {
    const doc = await tx.doc(shared.state.ProfilesDoc);
    if (!doc.profiles[id]) return;
    doc.usage ||= {};
    const entry = doc.usage[id];
    doc.usage[id] = { day, tokens: (entry && entry.day === day ? Number(entry.tokens) || 0 : 0) + tokens };
  }, ctx());
}

function profileInitialTools(profile, specs) {
  const available = new Set(specs.map((spec) => spec.name));
  const allows = profileFilter(profile);
  const base =
    profile && Array.isArray(profile.tools)
      ? profile.tools.filter((name) => available.has(name))
      : defaultToolNames(specs);
  return allows ? (base || [...available]).filter(allows) : base;
}

async function toolEnabled(sessionId, name, context) {
  const allows = await profileToolFilter((await sessions())[sessionId]);
  if (allows && !allows(name)) return false;
  const conv = await conversation(sessionId);
  return (await conv.agent(context)).tools.some((tool) => tool.name === name);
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

function dispatchLost(err) {
  return !!err && (err.code === -32004 || err.category === 'NOT_FOUND');
}

function pollDispatch(sessionId, callId, context, onOutput) {
  const signal = context && context.abortSignal;
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(aborted());
    let settled = false;
    let timer;
    let failures = 0;
    const deadline = Date.now() + DISPATCH_POLL_DEADLINE_MS;
    const done = (error, result) => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(result);
      return true;
    };
    const onAbort = () => {
      if (done(aborted())) {
        bridge('agent_internal_dispatch_cancel', { session_id: sessionId, call_id: callId }).catch(() => {});
      }
    };
    const poll = async () => {
      if (settled) return;
      try {
        const next = await bridge('agent_internal_dispatch_result', { session_id: sessionId, call_id: callId });
        if (settled) return;
        failures = 0;
        if (onOutput && typeof next.output === 'string') onOutput(next.output);
        if (settled) return;
        if (next.result !== null && next.result !== undefined) return void done(null, next.result);
        if (Date.now() >= deadline) return void done(null, INTERRUPTED_RESULT);
        timer = setTimeout(poll, DISPATCH_POLL_INTERVAL_MS);
      } catch (err) {
        failures += 1;
        if (dispatchLost(err) || failures >= DISPATCH_POLL_MAX_FAILURES || Date.now() >= deadline) {
          done(null, INTERRUPTED_RESULT);
        } else {
          const backoff = Math.min(DISPATCH_POLL_INTERVAL_MS * 2 ** failures, DISPATCH_POLL_ERROR_BACKOFF_MAX_MS);
          timer = setTimeout(poll, backoff);
        }
      }
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(poll, DISPATCH_POLL_INTERVAL_MS);
  });
}

function requireSkill(conversationId, skillId) {
  if (skillId) requiredSkills.set(conversationId, skillId);
  else requiredSkills.delete(conversationId);
}

module.exports = {
  allToolSpecs,
  defaultToolNames,
  budgetWarningText,
  planReminderText,
  reminderTexts,
  moduleToolNames,
  rankTools,
  WEB_AUTO_APPROVE,
  localDay,
  profileBudget,
  unattendedBudget,
  usageRoutine,
  recordDailyUsage,
  recordProfileUsage,
  DEFAULT_UNATTENDED_DAILY_TOKENS,
  profileFilter,
  profileInitialTools,
  profileToolFilter,
  scopedRulesFor,
  sessionProfile,
  TOOLS_LOAD,
  modelDefinition,
  catalogFor,
  leadingSystem,
  budgetWarning,
  envelopeToolResults,
  toolOutputBlock,
  planReminder,
  withSentNotices,
  callKey,
  providerInfo,
  thinkingLevelFor,
  reasoningLevels,
  supportsReasoning,
  REASONING_EFFORTS,
  ensureProvider,
  routeModelRequests,
  cappedOpenAIApi,
  refreshTools,
  notifyDecision,
  dispatchApproved,
  sanitizeProviderError,
  contextWindowFor,
  compactionWindowFor,
  withWorkingWindow,
  requireSkill,
};
