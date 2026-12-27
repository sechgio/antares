'use strict';

const { withCacheTelemetry } = require('./agent-cache-telemetry');
const { shared, bridge } = require('./agent-shared');
const { requestBudget, withWorkingWindow } = require('./agent-request-budget');
const { MAX_OPENAI_TOOLS, fitDeepSeekToolSchemas, limitOpenAITools } = require('./agent-openai-tools');
const compaction = require('./agent-compaction');
const { turnState } = require('./agent-turn-state');
const { apiForStyle } = require('./agent-import');
const { authBaseUrl, modelApis } = require('./agent-model-transport');
const { steerableStream } = require('./agent-generation-steering');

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
  ['openai', 'openai_responses', /(^|\.)api\.openai\.com$/i],
  ['openrouter', 'openai_chat', /(^|\.)openrouter\.ai$/i],
  ['openrouter', 'openai_responses', /(^|\.)openrouter\.ai$/i],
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

async function providerApi(api) {
  if (api === 'anthropic-messages')
    return withWorkingWindow(withCacheTelemetry(shared.deps.aiAnthropic.anthropicMessagesApi()));
  const streams =
    api === 'openai-responses' ? shared.deps.aiResponses.openAIResponsesApi() : shared.deps.aiOpenai.openAICompletionsApi();
  return cappedOpenAIApi(await withWorkingWindow(withCacheTelemetry(streams)));
}

// @external(Gemini) Gemini 3 requires the native signature on tool calls in the next request.
function providerTransport(info, id) {
  if (info.style === 'openai_chat' && /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai\/?$/.test(info.base_url)
      && id.startsWith('gemini-')) {
    return { api: 'google-generative-ai', url: 'https://generativelanguage.googleapis.com/v1beta' };
  }
  return { api: apiForStyle(info.style), url: info.base_url };
}

async function transportApi(api) {
  if (api !== 'google-generative-ai') return providerApi(api);
  const { googleGenerativeAIApi } = await import('@earendil-works/pi-ai/api/google-generative-ai.lazy');
  return withWorkingWindow(withCacheTelemetry(googleGenerativeAIApi()));
}

async function buildProvider(record) {
  const { createProvider } = await import('@earendil-works/pi-ai');
  const { info, modelIds } = record;
  const providerId = info.provider;
  const catalog = await catalogModels(catalogFor(info));
  const models = [...modelIds].map((id) => {
    const { api, url } = providerTransport(info, id);
    return modelDefinition({ ...info, base_url: url }, id, api, api === 'anthropic-messages' ? catalog[id] : undefined, catalog[id]);
  });
  const apis = new Set(models.map((model) => model.api));
  if (!apis.size) apis.add(apiForStyle(info.style));
  const nativeGoogle = apis.has('google-generative-ai');
  return createProvider({
    id: providerId,
    name: providerId,
    baseUrl: info.base_url,
    auth: {
      apiKey: {
        name: `${providerId} API key`,
        resolve: async () => {
          const fresh = await freshProviderInfo(record, providerId);
          const baseUrl = authBaseUrl(nativeGoogle, info, fresh);
          for (const secret of [fresh.api_key, ...Object.values(fresh.extra_headers || {})]) record.secrets.add(secret);
          record.info = fresh;
          return {
            auth: {
              apiKey: fresh.api_key || (fresh.auth_type === 'none' ? 'antares-local' : undefined),
              baseUrl,
              headers: fresh.extra_headers || undefined,
            },
          };
        },
      },
    },
    models,
    api: await modelApis(apis, transportApi),
  });
}

function preserveToolBreakpoint(tools, retained) {
  const breakpoint = tools.at(-1)?.cache_control;
  const last = retained.at(-1);
  if (breakpoint && !last?.cache_control) {
    retained[retained.length - 1] = { ...last, cache_control: breakpoint };
  }
  return retained;
}

function calledOpenAITools(payload) {
  const calls = (payload.messages || []).flatMap((message) => message.tool_calls || []);
  const input = Array.isArray(payload.input) ? payload.input : [];
  return [...calls, ...input.filter((item) => item?.type === 'function_call')];
}

function capOpenAITools(payload) {
  const tools = payload && payload.tools;
  if (!Array.isArray(tools) || tools.length <= MAX_OPENAI_TOOLS) return payload;
  const nameOf = (tool) => (tool?.function || tool?.custom || tool)?.name;
  const called = new Set(calledOpenAITools(payload).map(nameOf));
  const retained = limitOpenAITools(tools, called, nameOf);
  const kept = new Set(retained);
  const dropped = tools.filter((tool) => !kept.has(tool)).map(nameOf);
  try {
    require('./app-log').appendLogEvent('WARN', 'agent_tools_capped', {
      limit: MAX_OPENAI_TOOLS,
      offered: tools.length,
      dropped: dropped.length,
      dropped_tools: dropped.slice(0, 40).join(','),
    });
  } catch { console.warn('No se pudo informar de las herramientas omitidas.'); }
  return { ...payload, tools: preserveToolBreakpoint(tools, retained) };
}

function prepareOpenAITools(payload, target, model) {
  const capped = capOpenAITools(payload);
  return DEEPSEEK_V4_MODEL.test(target?.id || model?.id || '') ? fitDeepSeekToolSchemas(capped) : capped;
}

function internalReasoning(body, model, kind) {
  if (kind !== 'compaction' && kind !== 'memory_flush') return body;
  if (model.api !== 'openai-completions' || body?.reasoning_effort != null) return body;
  // @external(River) GLM-5.3 requires reasoning and defaults to max, sharing the output budget.
  if (!/^(?:zai-org\/)?GLM-5\.3(?:-Flash)?$/i.test(model.id)) return body;
  if (URL.parse(model.baseUrl)?.origin !== 'https://api.river.ai') return body;
  return { ...body, reasoning_effort: 'low' };
}

function cappedOpenAIApi(api) {
  const wrap = (stream) => (model, context, options) =>
    stream(model, context, {
      ...options,
      onPayload: async (payload, target) => {
        const next = options && options.onPayload ? await options.onPayload(payload, target) : undefined;
        const body = prepareOpenAITools(next === undefined ? payload : next, target, model);
        const sessionId = options?.sessionId;
        if (sessionId && options.cacheRetention !== 'none' && !body?.prompt_cache_key) {
          const url = URL.parse(target?.baseUrl || model?.baseUrl || '');
          if (url?.origin === 'https://api.x.ai') return { ...body, prompt_cache_key: sessionId };
        }
        return internalReasoning(body, model, options?.antaresRequest?.kind);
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

const modelKey = (ref) => `${ref.provider}/${ref.model}`;

function modelCandidates(primary, { backups, selected }) {
  const refs = [
    ...new Map([{ provider: primary.provider, model: primary.id }, ...backups].map((ref) => [modelKey(ref), ref])).values(),
  ];
  const first = selected ? refs.findIndex((ref) => modelKey(ref) === selected) : 0;
  return { refs, first };
}

function routeModelRequests(models, retry, modelRequests) {
  const stream = models.streamSimple.bind(models);
  models.streamSimple = (primary, input, options) => {
    const request = modelRequests.get(options?.sessionId);
    modelRequests.delete(options?.sessionId);
    options = { ...options, delegated: request?.delegated };
    const open = (opts) => request?.route
      ? streamWithFallbacks(primary, input, opts, request)
      : stream(primary, request?.prepare(primary, input, opts) ?? input, opts);
    return request?.pendingSteer && !options.deferred ? steerableStream(primary, options, request, open) : open(options);
  };

  function streamWithFallbacks(primary, input, options, { route, prepare }) {
    const { refs, first } = modelCandidates(primary, route);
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
          const events = stream(model, prepare(model, input, requestOptions), requestOptions);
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
              await route.select(modelKey(ref));
            }
            return;
          }
        }
      },
    };
  }
}

async function loadModelRoute(profile, rounds, api, context) {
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
  return {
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
  };
}

async function beginModelAttempt(api, context) {
  const { requestAttempts, harness } = shared.state;
  const { ProviderDoc } = shared.deps.pi;
  const { sessionId } = (await api.snapshot(ProviderDoc, api.conversationId, context)) ??
    (await harness.commit((tx) => tx.doc(ProviderDoc, api.conversationId), context));
  requestAttempts.delete(sessionId);
  return (request) => {
    requestAttempts.set(sessionId, request);
    if (requestAttempts.size > 256) requestAttempts.delete(requestAttempts.keys().next().value);
  };
}

module.exports = {
  providerTransport,
  sanitizeProviderError,
  supportsReasoning,
  REASONING_EFFORTS,
  reasoningLevels,
  thinkingLevelFor,
  providerInfo,
  freshProviderInfo,
  ensureProvider,
  loadModelRoute,
  beginModelAttempt,
  routeModelRequests,
  modelDefinition,
  catalogFor,
  withWorkingWindow,
  cappedOpenAIApi,
  contextWindowFor,
  compactionWindowFor,
};
