'use strict';

const { withDelegationRole, withCacheTelemetry } = require('./agent-cache-telemetry');
const { shared, bridge } = require('./agent-shared');
const { compactMessages, estimateRequest, estimateRequestMessage, requestBudget } = require('./agent-request-budget');
const mcpProxy = require('./agent-mcp-proxy');
const compaction = require('./agent-compaction');
const { turnState } = require('./agent-turn-state');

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

// A saturated IPC queue is transient: reuse the credentials already loaded instead of failing the turn as an auth error.
async function freshProviderInfo(record, provider) {
  try {
    return await providerInfo(provider);
  } catch (err) {
    if (err?.details?.retryable === true && record.info?.provider === provider) return record.info;
    throw err;
  }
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

const OPENAI_NATIVE_HOST = /(^|\.)(openai\.com|openrouter\.ai|openai\.azure\.com)$/i;
const LONG_CACHE_HOST = /(^|\.)(openai\.com|openrouter\.ai|anthropic\.com)$/i;

function modelDefinition(info, id, api, verified, catalogModel) {
  const capabilities = info.capabilities || {};
  const catalog = catalogModel || verified || {};
  const working = compaction.workingWindow(
    Number(capabilities.context_window) || Number(catalog.contextWindow) || compaction.WORKING_CONTEXT_CAP,
  );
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
  const maxTokens = Math.min(
    Number(catalog.maxTokens) || (reasoning ? REASONING_MAX_TOKENS : DEFAULT_MAX_TOKENS),
    Math.floor(working / 4),
  );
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
      requestBudget(working, maxTokens),
    ),
    workingWindow: working,
    maxTokens,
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
          const fresh = await freshProviderInfo(record, providerId);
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

function withWorkingWindow(api) {
  const wrap = (stream) => (model, context, options) => {
    if (!model?.workingWindow) return stream(model, context, options);
    return stream({ ...model, contextWindow: model.workingWindow }, context, {
      ...options,
      onPayload: async (payload, target) => {
        tokenEstimator ||= await import('@earendil-works/pi-ai/utils/estimate');
        const input = estimateRequest(context, tokenEstimator);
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

function preserveToolBreakpoint(tools, retained) {
  const breakpoint = tools.at(-1)?.cache_control;
  const last = retained.at(-1);
  if (breakpoint && !last?.cache_control) {
    retained[retained.length - 1] = { ...last, cache_control: breakpoint };
  }
  return retained;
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
  return { ...payload, tools: preserveToolBreakpoint(tools, tools.filter((_, index) => kept.has(index))) };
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

function contextWindowFor(session) {
  const model =
    shared.state &&
    shared.state.models &&
    shared.state.models.getModel(session && session.provider, session && session.model);
  if (model && Number(model.contextWindow) > 0) return Number(model.workingWindow || model.contextWindow);
  const record = shared.providers.get(session && session.provider);
  const window = Number(record && record.info && record.info.capabilities && record.info.capabilities.context_window);
  return compaction.workingWindow(window > 0 ? window : compaction.WORKING_CONTEXT_CAP);
}

function compactionWindowFor(session) {
  const model =
    shared.state &&
    shared.state.models &&
    shared.state.models.getModel(session && session.provider, session && session.model);
  if (model && Number(model.contextWindow) > 0) return Number(model.contextWindow);
  const window = contextWindowFor(session);
  const output = Math.min(DEFAULT_MAX_TOKENS, Math.floor(window / 4));
  return compaction.compactionWindow(
    window,
    shared.state?.compaction || compaction.DEFAULT_POLICY,
    requestBudget(window, output),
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
    // Usage can describe an earlier pruned request, while prepared still contains the full tool results.
    estimate: () =>
      Math.max(
        tokenEstimator.estimateContextTokens(prepared).tokens,
        estimateRequest({ messages: prepared }, tokenEstimator),
      ),
    messageTokens: (message) => estimateRequestMessage(message, tokenEstimator),
  });
}

const modelRoutes = new WeakMap();

function routeModelRequests(models, retry) {
  const stream = models.streamSimple.bind(models);
  models.streamSimple = (primary, input, options) => {
    options = withDelegationRole(input.messages[0], options);
    const route = modelRoutes.get(input.messages[0]);
    if (!route) return stream(primary, input, options);
    const key = (ref) => `${ref.provider}/${ref.model}`;
    const refs = [
      ...new Map(
        [{ provider: primary.provider, model: primary.id }, ...route.backups].map((ref) => [key(ref), ref]),
      ).values(),
    ];
    const first = route.selected ? refs.findIndex((ref) => key(ref) === route.selected) : 0;
    const hasImages = input.messages.some(
      (message) => Array.isArray(message.content) && message.content.some((part) => part.type === 'image'),
    );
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
              if (index === first)
                throw new Error('El modelo de respaldo activo no está disponible para esta solicitud');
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
          if (
            result.stopReason !== 'error' ||
            !status ||
            emitted ||
            options.signal.aborted ||
            (index === first && retry.enabled && route.attempt <= retry.maxRetries && isRetryableAssistantError(result))
          ) {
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

module.exports = {
  sanitizeProviderError,
  compactRequest,
  supportsReasoning,
  REASONING_EFFORTS,
  reasoningLevels,
  thinkingLevelFor,
  providerInfo,
  freshProviderInfo,
  ensureProvider,
  routeModelRequests,
  routeRequest,
  modelDefinition,
  catalogFor,
  withWorkingWindow,
  cappedOpenAIApi,
  contextWindowFor,
  compactionWindowFor,
};
