'use strict';

const { control_tool_results: CONTROL_TOOL_RESULT_NAMES } = require('../shared/agent-tool-output.json');
const { catalogForWindow } = require('./agent-openai-tools');
const { trimWindowResult } = require('./agent-computer-evidence');
const { clipMiddle, fitSummaryTranscript } = require('./agent-summary-transcript');
const { shared } = require('./agent-shared');

const KEEP_RECENT_MESSAGES = 8;
const KEEP_RECENT_TOOL_RESULTS = 3;
const KEEP_RECENT_USER_TURNS = 2;
const OLD_TEXT_CHARS = 1200;
const HARD_TEXT_CHARS = 400;
const SAFETY_MARGIN_CAP = 16384;
const RESERVE_FLOOR = 2048;
// @external(pi-ai) En streamSimple, clampMaxTokensToContext descuenta una reserva fija.
const PI_CONTEXT_RESERVE = 4096;
const MESSAGE_FRAMING_TOKENS = 4;
const CONTROL_TOOL_RESULTS = new Set(CONTROL_TOOL_RESULT_NAMES);
const COMPACTION_WRAPPER_RE =
  /^The conversation history before this point was compacted into the following summary:\s*<summary>\s*([\s\S]*?)\s*<\/summary>\s*$/;

function unwrapCompactionSummary(text) {
  return String(text || '').match(COMPACTION_WRAPPER_RE)?.[1].trim() || null;
}

function requestBudget(contextWindow, maxTokens) {
  const window = Number(contextWindow) || 0;
  if (window <= 0) return 0;
  const answer = Math.max(0, Number(maxTokens) || 0);
  const margin = Math.min(SAFETY_MARGIN_CAP, Math.floor(window * 0.05));
  const reserve = Math.max(Math.min(RESERVE_FLOOR, Math.floor(window / 2)), answer + margin);
  return Math.max(1, window - reserve);
}

function estimateRequestMessage(message, estimator) {
  return MESSAGE_FRAMING_TOKENS + estimator.estimateMessageTokens(message);
}

function estimateRequest({ messages = [], tools = [] }, estimator) {
  const transcript = messages.reduce((total, message) => total + estimateRequestMessage(message, estimator), 0);
  return transcript + (tools.length ? estimator.estimateTextTokens(JSON.stringify(tools)) : 0);
}

function foldsSystemMessages(model) {
  return (
    (model.api === 'openai-completions' || model.api === 'anthropic-messages') &&
    model.compat?.supportsMidConvoSystemMessages !== true
  );
}

function effectiveContext(model, context, collapseSystemMessages) {
  if (foldsSystemMessages(model) && context.messages?.findLastIndex((message) => message.role === 'system') > 0) {
    return { ...context, ...collapseSystemMessages(context) };
  }
  return context;
}

function withPayloadTools(model, context, payload) {
  if (!foldsSystemMessages(model) || !Array.isArray(payload?.messages)) return context;
  const head = context.messages?.[0];
  const messages = head?.role === 'system'
    ? [{ ...head, toolsAdded: undefined, toolsRemoved: undefined }, ...context.messages.slice(1)]
    : context.messages;
  return { messages, tools: payload.tools || [] };
}

function budgetContext(model, input, collapseSystemMessages) {
  const context = effectiveContext(model, input, collapseSystemMessages);
  if (model.api !== 'openai-completions' || !foldsSystemMessages(model)) return context;
  const tools = catalogForWindow(context.messages, model.compat);
  return tools ? withPayloadTools(model, context, { messages: context.messages, tools }) : context;
}

function fitSimpleOutput(model, context, options, payload, estimator) {
  if (model.api !== 'openai-completions' || !payload) return payload;
  const field = payload.max_completion_tokens != null ? 'max_completion_tokens' : 'max_tokens';
  const requested = Math.min(options?.maxTokens ?? model.maxTokens, model.maxTokens);
  if (!(payload[field] < requested)) return payload;
  const { tokens } = estimator.estimateContextTokens(context);
  const window = model.workingWindow;
  if (payload[field] !== Math.max(1, window - tokens - PI_CONTEXT_RESERVE)) return payload;
  const input = Math.max(tokens, estimateRequest(withPayloadTools(model, context, payload), estimator));
  if (input > requestBudget(window, requested)) return payload;
  return { ...payload, [field]: requested };
}

async function withWorkingWindow(api) {
  const { collapseSystemMessages } = await import('@earendil-works/pi-ai/utils/transcript');
  const estimator = await import('@earendil-works/pi-ai/utils/estimate');
  const wrap = (stream, simple) => (model, context, options) => {
    if (!model?.workingWindow) return stream(model, context, options);
    const effective = effectiveContext(model, context, collapseSystemMessages);
    return stream({ ...model, contextWindow: model.workingWindow }, effective, {
      ...options,
      onPayload: async (payload, target) => {
        const fitted = simple ? fitSimpleOutput(model, effective, options, payload, estimator) : payload;
        const replacement = await options?.onPayload?.(fitted, target);
        const next = replacement === undefined ? fitted : replacement;
        const input = estimateRequest(withPayloadTools(model, effective, next), estimator);
        const output = next?.max_completion_tokens ?? next?.max_tokens ?? 0;
        if (input >= model.workingWindow || input + output > model.workingWindow) {
          throw new Error(
            'context_length_exceeded: el encargo y su contexto superan la ventana del modelo. Reduce los adjuntos o divide el encargo.',
          );
        }
        return next;
      },
    });
  };
  return { ...api, stream: wrap(api.stream, false), streamSimple: wrap(api.streamSimple, true) };
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block && block.type === 'text')
    .map((block) => block.text || '')
    .join('\n');
}

function isCheckpoint(message) {
  return message.role === 'user' && !!unwrapCompactionSummary(textOf(message.content));
}

function readArguments(messages, index) {
  const previous = messages[index - 1];
  if (previous?.role !== 'assistant' || !Array.isArray(previous.content)) return;
  const calls = previous.content.filter((block) => block.type === 'toolCall');
  const call = calls[0];
  if (calls.length === 1 && call.id === messages[index].toolCallId && call.name === messages[index].toolName &&
      call.arguments?.path) return JSON.stringify(call.arguments);
}

function deduplicateFileReads(messages, preservePrefix = false) {
  const seen = new Map([['fs_read', new Map()], ['file_read', new Map()]]);
  let next = messages;
  for (let index = messages.length - 1; index >= 0; index--) {
    const result = messages[index];
    if (result.role !== 'toolResult' || result.isError || !seen.has(result.toolName)) continue;
    if (Array.isArray(result.content) && result.content.some((block) => block.type !== 'text')) continue;
    const text = textOf(result.content);
    if (text.length <= 160) continue;
    const reads = seen.get(result.toolName);
    const later = reads.get(text);
    reads.set(text, index);
    if (later === undefined) continue;
    const args = preservePrefix && later === index + 2 && next[later] === messages[later] && readArguments(messages, index);
    const keepEarlier = args && args === readArguments(messages, later);
    const omitted = keepEarlier ? later : index;
    const marker = keepEarlier ? '[Lectura idéntica al resultado anterior de este archivo]' : '[Lectura idéntica omitida]';
    if (next === messages) next = messages.slice();
    next[omitted] = { ...messages[omitted], content: [{ type: 'text', text: marker }] };
  }
  return next;
}

function contentChars(content) {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (const block of content) {
    if (!block) continue;
    if (block.type === 'text') chars += String(block.text || '').length;
    else if (block.type === 'image') chars += 4800;
  }
  return chars;
}

function excerpt(text, max) {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  return clipMiddle(clean, max, ' […] ');
}

function truncate(text, max) {
  return clipMiddle(text, max, '… [recortado para ahorrar contexto] ');
}

function trimUser(message, max) {
  if (typeof message.content === 'string') {
    const text = truncate(message.content, max);
    return text === message.content ? null : { ...message, content: text };
  }
  if (!Array.isArray(message.content)) return null;
  let changed = false;
  let image = false;
  const blocks = [];
  for (const block of message.content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text') {
      const text = truncate(String(block.text || ''), max);
      if (text !== block.text) changed = true;
      blocks.push(text === block.text ? block : { ...block, text });
    } else if (block.type === 'image') {
      changed = true;
      if (!image) blocks.push({ type: 'text', text: '[imagen anterior omitida para ahorrar contexto]' });
      image = true;
    } else {
      blocks.push(block);
    }
  }
  if (!changed) return null;
  return { ...message, content: blocks.length ? blocks : [{ type: 'text', text: '… [contenido antiguo omitido]' }] };
}

function trimAssistant(message, max) {
  if (!Array.isArray(message.content)) return null;
  let changed = false;
  const blocks = message.content.map((block) => {
    if (!block || block.type !== 'text') return block;
    const text = truncate(String(block.text || ''), max);
    if (text === block.text) return block;
    changed = true;
    return { ...block, text };
  });
  return changed ? { ...message, content: blocks } : null;
}

function trimToolResult(message, max) {
  const text = textOf(message.content);
  const hasImage = Array.isArray(message.content) && message.content.some((block) => block && block.type === 'image');
  if (text.length <= max && !hasImage) return null;
  const output = trimWindowResult(message, text, max) ?? trimPlainResult(text, max, hasImage);
  return { ...message, content: [{ type: 'text', text: output }] };
}

function trimPlainResult(text, max, hasImage) {
  const bounded = clipMiddle(text, max, '\n[… recortado para ahorrar contexto …]\n');
  return hasImage ? `${bounded}\n[imagen omitida para ahorrar contexto]` : bounded;
}

function toolResultCount(messages) {
  return messages.filter((message) => message.role === 'toolResult').length;
}

function canPruneToolResult(message) {
  return (
    !message.isError && !CONTROL_TOOL_RESULTS.has(message.toolName) &&
    message.toolName !== 'fs_write' && message.toolName !== 'fs_edit'
  );
}

function pruneOldToolResults(messages, cut) {
  let seen = 0;
  let changed = false;
  const next = messages.map(function pruneResult(message) {
    if (message.role !== 'toolResult') return message;
    seen++;
    if (seen > cut || !canPruneToolResult(message)) return message;
    const chars = contentChars(message.content);
    if (chars <= 160) return message;
    const text = `[Resultado de ${message.toolName || 'herramienta'} omitido para ahorrar contexto: ${chars} caracteres]`;
    changed = true;
    return { ...message, content: [{ type: 'text', text }] };
  });
  return changed ? next : null;
}

function canTrim(message, index, cutoff, activeStart) {
  if (index >= cutoff || message.role === 'system' || isCheckpoint(message)) return false;
  return message.role !== 'user' || index < activeStart;
}

function trimHistory(messages, cutoff, max) {
  if (cutoff <= 0) return null;
  const activeStart = userTurnStarts(messages).at(-1) ?? messages.findLastIndex((message) => message.role === 'user');
  let changed = false;
  const next = messages.map((message, index) => {
    if (!canTrim(message, index, cutoff, activeStart)) return message;
    const trimmed =
      message.role === 'user'
        ? trimUser(message, max)
        : message.role === 'assistant'
          ? trimAssistant(message, max)
          : message.role === 'toolResult'
            ? trimToolResult(message, max)
            : null;
    if (!trimmed) return message;
    changed = true;
    return trimmed;
  });
  return changed ? next : null;
}

function callPairComplete(group) {
  const calls = new Set();
  const results = new Set();
  for (const message of group) {
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      for (const block of message.content) if (block && block.type === 'toolCall') calls.add(block.id);
    } else if (message.role === 'toolResult') {
      results.add(message.toolCallId);
    }
  }
  for (const id of calls) if (!results.has(id)) return false;
  for (const id of results) if (!calls.has(id)) return false;
  return true;
}

function summaryOf(dropped) {
  const asks = [];
  const answers = [];
  const tools = new Set();
  for (const message of dropped) {
    if (message.role === 'user') {
      const text = excerpt(textOf(message.content), 160);
      if (text) asks.push(`  - ${text}`);
    } else if (message.role === 'assistant') {
      const text = excerpt(textOf(message.content), 160);
      if (text) answers.push(`  - ${text}`);
      for (const block of message.content || []) if (block && block.type === 'toolCall') tools.add(block.name);
    } else if (message.role === 'toolResult' && message.toolName) {
      tools.add(message.toolName);
    }
  }
  const lines = [
    `[Contexto compactado por Antares: se omitieron ${dropped.length} mensajes anteriores para mantener la conversación dentro de la ventana del modelo.]`,
    '',
    'Resumen de lo omitido:',
    '- Peticiones del usuario:',
    ...(asks.length ? [asks[0], ...asks.slice(Math.max(1, asks.length - 3))] : ['  - (sin peticiones registradas)']),
  ];
  if (answers.length) lines.push('- Últimas respuestas del agente:', ...answers.slice(-2));
  if (tools.size) lines.push(`- Herramientas usadas: ${[...tools].slice(-8).join(', ')}`);
  return lines.join('\n');
}

function userTurnStarts(messages) {
  const starts = [];
  let answered = true;
  for (const [index, message] of messages.entries()) {
    if (message.role === 'assistant' && message.stopReason !== 'toolUse' &&
        !(Array.isArray(message.content) && message.content.some((block) => block?.type === 'toolCall'))) {
      answered = true;
    } else if (message.role === 'user' && !isCheckpoint(message)) {
      if (!starts.length || (answered && !textOf(message.content).startsWith(shared.CHECK_MARKER))) starts.push(index);
      answered = false;
    }
  }
  return starts;
}

function foldOldTurns(messages, keepTurns) {
  const starts = userTurnStarts(messages);
  if (starts.length <= keepTurns) return null;
  const cutoff = starts[starts.length - keepTurns];
  const dropped = [];
  const systems = [];
  let end = starts[0];
  for (let turn = 1; end < cutoff; turn++) {
    const groupEnd = starts[turn];
    const group = messages.slice(end, groupEnd);
    if (!callPairComplete(group)) break;
    for (const message of group) {
      if (message.role === 'system') systems.push(message);
      else dropped.push(message);
    }
    end = groupEnd;
  }
  if (!dropped.length) return null;
  const timestamp = dropped.reduce((latest, message) => Math.max(latest, Number(message.timestamp) || 0), 0);
  const summary = { role: 'user', content: summaryOf(dropped), timestamp: timestamp || Date.now() };
  return [...messages.slice(0, starts[0]), ...systems, summary, ...messages.slice(end)];
}

function trimOldMessages(messages, cutoff) {
  return trimHistory(messages, cutoff, OLD_TEXT_CHARS);
}

function hardTrim(messages) {
  return trimHistory(messages, messages.length - 2, HARD_TEXT_CHARS);
}

function trimRecentToolResults(messages) {
  let changed = false;
  const next = messages.map((message) => {
    if (message.role !== 'toolResult') return message;
    const trimmed = trimToolResult(message, HARD_TEXT_CHARS);
    changed ||= !!trimmed;
    return trimmed || message;
  });
  return changed ? next : null;
}

function applyStableCuts(messages, cuts, fits) {
  if (fits(messages) && !cuts?.toolResults && !cuts?.messages) return messages;
  const stableStages = [
    [pruneOldToolResults, 'toolResults', Math.max(0, toolResultCount(messages) - KEEP_RECENT_TOOL_RESULTS)],
    [trimOldMessages, 'messages', Math.max(0, messages.length - KEEP_RECENT_MESSAGES)],
  ];
  let current = messages;
  for (const [stage, key, fresh] of stableStages) {
    const previous = cuts?.[key];
    if (Number.isInteger(previous) && previous > 0 && previous <= fresh) current = stage(current, previous) || current;
  }
  for (const [stage, key, fresh] of stableStages) {
    if (fits(current)) break;
    if (cuts) cuts[key] = fresh;
    current = stage(current, fresh) || current;
  }
  return current;
}

function foldForBudget(messages, fits) {
  let current = messages;
  for (const keepTurns of [KEEP_RECENT_USER_TURNS, 1]) {
    if (fits(current)) break;
    current = foldOldTurns(messages, keepTurns) || current;
  }
  return current;
}

function estimateWithCuts(messages, estimate, messageTokens) {
  const measured = estimate(messages);
  const visible = (list) => list.reduce((sum, message) => sum + messageTokens(message), 0);
  let original;
  return (list) => {
    if (list === messages) return measured;
    original ??= visible(messages);
    return measured - original + visible(list);
  };
}

function readsForBudget(messages, preservePrefix, cuts, fits) {
  if (!preservePrefix || cuts?.toolResults || cuts?.messages) return deduplicateFileReads(messages);
  const unique = deduplicateFileReads(messages, true);
  return unique === messages || fits(unique) ? unique : deduplicateFileReads(messages);
}

function compactMessages(messages, { budget, estimate, messageTokens, cuts, preservePrefix }) {
  if (!Array.isArray(messages) || !budget || typeof estimate !== 'function') return undefined;
  const size = messageTokens ? estimateWithCuts(messages, estimate, messageTokens) : estimate;
  const fits = (list) => size(list) <= budget;
  const unique = readsForBudget(messages, preservePrefix, cuts, fits);
  let current = foldForBudget(applyStableCuts(unique, cuts, fits), fits);
  for (const stage of [hardTrim, trimRecentToolResults]) {
    if (fits(current)) break;
    const next = stage(current);
    if (next) current = next;
  }
  return current === messages ? undefined : current;
}

const requestCuts = new Map();
const MAX_REQUEST_CUTS = 256;

async function createRequestFitter(conversationId, messages, present) {
  const estimator = await import('@earendil-works/pi-ai/utils/estimate');
  const { collapseSystemMessages } = await import('@earendil-works/pi-ai/utils/transcript');
  const anchor = messages.find((message) => message.role === 'user')?.timestamp;
  return function fitRequest(model, input, options) {
    const budget = requestBudget(model.workingWindow || model.contextWindow, options?.maxTokens ?? model.maxTokens);
    if (!budget) return input;
    const key = JSON.stringify([conversationId, model.provider, model.id, anchor]);
    const cuts = requestCuts.get(key) || {};
    requestCuts.delete(key);
    requestCuts.set(key, cuts);
    if (requestCuts.size > MAX_REQUEST_CUTS) requestCuts.delete(requestCuts.keys().next().value);

    const effective = budgetContext(model, input, collapseSystemMessages);
    const initial = estimateRequest(effective, estimator);
    const { tokens, lastUsageIndex } = estimator.estimateContextTokens(effective);
    const sampled = effective.messages[lastUsageIndex];
    const margin = sampled?.provider === model.provider && sampled?.model === model.id ? Math.max(0, tokens - initial) : 0;
    let last;
    function estimate(candidate) {
      if (candidate === messages) return initial + margin;
      if (candidate === last?.candidate) return last.size;
      const presented = present(candidate);
      const rendered = budgetContext(model, { ...input, messages: presented }, collapseSystemMessages);
      last = { candidate, presented, size: estimateRequest(rendered, estimator) + margin };
      return last.size;
    }
    const preservePrefix = options?.cacheRetention === 'long' || options?.cacheRetention === 'short';
    const compacted = compactMessages(messages, { budget, cuts, estimate, preservePrefix });
    if (!compacted) return input;
    return { ...input, messages: compacted === last?.candidate ? last.presented : present(compacted) };
  };
}

module.exports = {
  PI_CONTEXT_RESERVE,
  clipMiddle,
  compactMessages,
  createRequestFitter,
  deduplicateFileReads,
  effectiveContext,
  estimateRequest,
  estimateRequestMessage,
  fitSummaryTranscript,
  requestBudget,
  unwrapCompactionSummary,
  withWorkingWindow,
};
