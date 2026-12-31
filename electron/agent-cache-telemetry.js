'use strict';

const crypto = require('node:crypto');
const appLog = require('./app-log');
const { stableJson } = require('./stable-json');
const { unwrapCompactionSummary } = require('./agent-compaction');

const MAX_SCOPES = 256;
const CACHE_CONTROL = new Set(['cache_control']);
const REQUEST_OUTCOMES = { error: 'failed', aborted: 'cancelled' };
const USAGE_EVENTS = {
  generation: 'agent.cache_usage',
  compaction: 'agent.compaction_usage',
  memory_flush: 'agent.memory_flush_usage',
  checkpoint: 'agent.checkpoint_usage',
};
const sessions = new Map();
function cacheOptions(model, options) {
  if (options?.delegated && options.cacheRetention === 'long' && model?.api === 'anthropic-messages') {
    const target = URL.parse(model.baseUrl || '');
    if (target?.origin === 'https://api.anthropic.com') return { ...options, cacheRetention: 'short' };
  }
  return options;
}

function digest(value) {
  return crypto.createHash('sha256').update(stableJson(value, CACHE_CONTROL)).digest('hex');
}

function textDigest(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function messageDigest(message) {
  const content = message?.content;
  const block = Array.isArray(content) && content.length === 1 ? content[0] : null;
  // @external(pi-ai) Al añadir cache_control, una cadena se convierte en un bloque de texto.
  if (
    block?.type === 'text' &&
    typeof block.text === 'string' &&
    Object.keys(block).every((key) => key === 'type' || key === 'text' || key === 'cache_control')
  ) {
    return digest({ ...message, content: block.text });
  }
  return digest(message);
}

function requestMessages(payload) {
  const input = payload?.messages ?? payload?.input;
  if (Array.isArray(input)) return input;
  return typeof input === 'string' ? [input] : [];
}

function prefixSegments(payload) {
  const messages = requestMessages(payload);
  const system = [];
  if (payload?.instructions != null) system.push(payload.instructions);
  if (payload && payload.system !== undefined) {
    system.push(...(Array.isArray(payload.system) ? payload.system : [payload.system]));
  }
  let index = 0;
  while (
    index < messages.length &&
    messages[index] &&
    (messages[index].role === 'system' || messages[index].role === 'developer')
  ) {
    system.push(messages[index]);
    index += 1;
  }
  const historyHashes = messages.slice(index).map(messageDigest);
  const toolsJson = stableJson(payload?.tools ?? [], CACHE_CONTROL);
  return {
    systemHash: digest(system.map(messageDigest)),
    systemBlocks: system.length,
    systemJsonChars: system.reduce((total, part) => total + stableJson(part, CACHE_CONTROL).length, 0),
    toolsJsonChars: toolsJson.length,
    toolsHash: textDigest(toolsJson),
    toolCount: Array.isArray(payload && payload.tools) ? payload.tools.length : 0,
    historyHashes,
    historyHash: digest(historyHashes),
  };
}

function comparePrefixes(previous, current) {
  if (!previous) return { break: 'initial', historyIndex: null, previousMessages: null };
  let historyIndex = 0;
  while (
    historyIndex < previous.historyHashes.length &&
    historyIndex < current.historyHashes.length &&
    previous.historyHashes[historyIndex] === current.historyHashes[historyIndex]
  )
    historyIndex += 1;
  const previousMessages = previous.historyHashes.length;
  if (previous.systemHash !== current.systemHash) return { break: 'system', historyIndex: null, previousMessages };
  if (previous.toolsHash !== current.toolsHash) return { break: 'tools', historyIndex: null, previousMessages };
  if (historyIndex < previousMessages) return { break: 'history', historyIndex, previousMessages };
  return { break: 'none', historyIndex: null, previousMessages };
}

function emit(event, fields) {
  try {
    appLog.appendLogEvent('INFO', event, fields);
  } catch { console.warn('No se pudo registrar el evento de caché.'); }
}

function contextChanges(context) {
  const messages = context?.messages || [];
  const firstUser = messages.find((message) => message.role === 'user');
  const content = firstUser?.content;
  const text = typeof content === 'string' ? content : content?.[0]?.text;
  const summary = unwrapCompactionSummary(text);
  const pruned = messages
    .filter((message) => message.role === 'toolResult' && Array.isArray(message.content) &&
      message.content.some((block) => block.type === 'text' && /\[Resultado de [^\n]+ omitido para ahorrar contexto:/.test(block.text)))
    .map((message) => message.toolCallId);
  return { checkpoint: summary ? textDigest(summary) : null, pruned: pruned.length ? digest(pruned) : null };
}

function recordRequest(sessionId, model, context, payload, retention) {
  const sessionHash = textDigest(sessionId).slice(0, 16);
  const key = digest([
    sessionId,
    model?.provider,
    model?.api,
    model?.baseUrl,
    model?.id,
    payload?.model,
    payload?.prompt_cache_key,
    retention,
  ]);
  const current = { ...prefixSegments(payload), ...contextChanges(context), at: Date.now() };
  const previous = sessions.get(key);
  const comparison = comparePrefixes(previous, current);
  let expectedRebuild = null;
  if (previous && comparison.break !== 'none') {
    if (current.checkpoint && current.checkpoint !== previous.checkpoint) expectedRebuild = 'compaction';
    else if (comparison.break === 'history' && current.pruned && current.pruned !== previous.pruned)
      expectedRebuild = 'tool_pruning';
  }
  sessions.delete(key);
  sessions.set(key, current);
  if (sessions.size > MAX_SCOPES) sessions.delete(sessions.keys().next().value);
  const requestHash = textDigest(`${key}:${current.systemHash}:${current.toolsHash}:${current.historyHash}`).slice(0, 16);
  const requestId = crypto.randomUUID();
  const scope = key.slice(0, 16);
  emit('agent.cache_prefix', {
    session: sessionHash,
    scope,
    request_hash: requestHash,
    request_id: requestId,
    break: comparison.break,
    expected_rebuild: expectedRebuild,
    cache_retention: retention,
    request_gap_ms: previous ? Math.max(0, current.at - previous.at) : null,
    history_index: comparison.historyIndex,
    messages: current.historyHashes.length,
    previous_messages: comparison.previousMessages,
    system_blocks: current.systemBlocks,
    system_json_chars: current.systemJsonChars,
    tools: current.toolCount,
    tools_json_chars: current.toolsJsonChars,
    system_hash: current.systemHash.slice(0, 16),
    tools_hash: current.toolsHash.slice(0, 16),
    history_hash: current.historyHash.slice(0, 16),
  });
  return {
    session: sessionHash, scope, requestHash, requestId, retention, kind: 'generation',
    startedAt: performance.now(), firstTokenMs: null,
  };
}

function usageCounts(usage) {
  const count = (value) => Math.max(0, Number(value) || 0);
  return {
    input: count(usage?.input),
    output: count(usage?.output),
    cache_read: count(usage?.cacheRead),
    cache_write: count(usage?.cacheWrite),
  };
}

function requestKind(options) {
  const kind = options?.antaresRequest?.kind;
  return kind === 'compaction' || kind === 'memory_flush' || kind === 'checkpoint' ? kind : 'generation';
}

function recordUsage(request, message) {
  const usage = message && message.usage;
  if (!request || !usage) return;
  const counts = usageCounts(usage);
  const { input, cache_read, cache_write } = counts;
  const prompt = input + cache_read + cache_write;
  emit(USAGE_EVENTS[request.kind], {
    session: request.session,
    scope: request.scope,
    request_hash: request.requestHash,
    request_id: request.requestId,
    cache_retention: request.retention,
    outcome: REQUEST_OUTCOMES[message.stopReason],
    duration_ms: performance.now() - request.startedAt,
    first_token_ms: request.firstTokenMs,
    ...counts,
    cache_write_1h: usage.cacheWrite1h,
    prompt,
    cache_read_percent: prompt > 0 ? Math.round((cache_read * 1000) / prompt) / 10 : null,
  });
}

function observeFirstToken(streamed, getRequest) {
  if (typeof streamed[Symbol.asyncIterator] !== 'function') return;
  const iterate = streamed[Symbol.asyncIterator].bind(streamed);
  streamed[Symbol.asyncIterator] = async function* () {
    for await (const event of iterate()) {
      const request = getRequest();
      if (request?.firstTokenMs === null && event.delta) request.firstTokenMs = performance.now() - request.startedAt;
      if (request && !request.textStarted && event.type === 'text_delta' && event.delta?.trim()) {
        request.textStarted = true;
        emit('agent.first_text', {
          request_id: request.requestId,
          duration_ms: performance.now() - request.startedAt,
        });
      }
      yield event;
    }
  };
}

function internalRequest(kind, sessionId, retention) {
  if (kind === 'generation') return null;
  return {
    session: textDigest(sessionId).slice(0, 16),
    requestId: crypto.randomUUID(),
    retention,
    kind,
    startedAt: performance.now(),
    firstTokenMs: null,
  };
}

function withCacheTelemetry(api) {
  const wrap = (stream) => (model, context, options) => {
    options = cacheOptions(model, options);
    const kind = requestKind(options);
    const sessionId = kind === 'generation' ? options?.sessionId : options.antaresRequest.sessionId;
    if (typeof sessionId !== 'string') return stream(model, context, options);
    if (!sessionId) return stream(model, context, options);
    let request = internalRequest(kind, sessionId, options.cacheRetention);
    const providerOptions = {
      ...options,
      onPayload: async (payload, target) => {
        const next = await options.onPayload?.(payload, target);
        const observed = next === undefined ? payload : next;
        if (kind === 'generation') {
          try {
            request = recordRequest(sessionId, { ...model, ...target }, context, observed, options?.cacheRetention);
          } catch {
            request = null;
          }
        }
        return observed;
      },
    };
    delete providerOptions.antaresRequest;
    const streamed = stream(model, context, providerOptions);
    if (!streamed || typeof streamed.result !== 'function') return streamed;
    let reported = false;
    try {
      observeFirstToken(streamed, () => request);
      const result = streamed.result.bind(streamed);
      streamed.result = async () => {
        const message = await result();
        if (!reported) {
          reported = true;
          try {
            recordUsage(request, message);
          } catch { console.warn('No se pudo contabilizar el consumo del modelo.'); }
        }
        return message;
      };
    } catch { console.warn('No se pudo activar la medición del consumo.'); }
    return streamed;
  };
  return { ...api, stream: wrap(api.stream), streamSimple: wrap(api.streamSimple) };
}

function contextLayers(id, counts) {
  emit('agent.context_layers', { session: textDigest(id).slice(0, 16), ...counts });
}

function checkpointUsage(id, before, after, ledgerTokens, attempt) {
  const counts = (usage) => {
    const { cache_read, cache_write, input } = usageCounts(usage);
    return { cached: cache_read, uncached: input + cache_write };
  };
  emit('agent.checkpoint_comparison', {
    session: textDigest(id).slice(0, 16), before: counts(before), after: counts(after), ledger_tokens: ledgerTokens, attempt,
  });
}

module.exports = { contextLayers, usageCounts, contextChanges, checkpointUsage, requestKind, withCacheTelemetry, emit };
