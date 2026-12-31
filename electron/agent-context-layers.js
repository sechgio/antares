'use strict';

const { hash } = require('node:crypto');
const { shared } = require('./agent-shared');
const { ledgerTokens } = require('../shared/agent-context.json');

const limits = { rules: 768, ledger: ledgerTokens, memory: 1536, hints: 448, citations: 640 };
const totalLimit = 4096;
const marker = shared.CONTEXT_MARKER + '\n';
const tokens = (text) => Math.ceil(text.length / 4);

function bounded(text, limit) {
  if (!text || limit <= 0) return '';
  if (text.length <= limit) return text;
  const end = text.lastIndexOf('\n', limit - 1);
  return end > 0 ? text.slice(0, end) : text.slice(0, limit - 1) + '…';
}

function memoryBlock(selected) {
  if (!selected?.context) return '';
  const limit = limits.memory * 4;
  const index = bounded(
    'Memoria vigente. Si difiere de una cita histórica o del resumen, usa esta versión.\n' + selected.context,
    limit,
  );
  const header =
    '\n\nReferencias disponibles si un recuerdo sustenta la respuesta o el usuario pide su origen. ' +
    'Omite los recuerdos ajenos al pedido.\n';
  const refs = [...(selected.references || [])];
  while (refs.length) {
    const text = index + header + JSON.stringify(refs);
    if (text.length <= limit) return text;
    refs.pop();
  }
  return index;
}

function append(messages, index, text) {
  const message = messages[index];
  const content = Array.isArray(message.content) ? message.content : [{ type: 'text', text: message.content }];
  messages[index] = { ...message, content: [...content, { type: 'text', text: marker + text }] };
}

function restoreMemory(messages, target, session, selected, scope, query, layers) {
  shared.state.memoryPrefixes ??= new Map();
  const cache = shared.state.memoryPrefixes;
  const id = session.conversationId;
  const previous = cache.get(id);
  cache.delete(id);
  const text = memoryBlock(selected);
  if (selected?.revision == null || !text) return { memory: text, layers };
  const key = hash(
    'sha256',
    JSON.stringify([scope, session.incognito_periods, selected.withdrawn ?? selected.revision]),
  );
  const blocks = previous?.key === key ? previous.blocks : new Map();
  const otherLayers = hash('sha256', JSON.stringify(layers));
  const active = new Map();
  let last;
  let prefixTokens = 0;
  for (let index = 0; index <= target; index++) {
    const row = messages[index];
    if (row.role !== 'user') continue;
    const anchor = hash('sha256', JSON.stringify([index, row.timestamp, row.content]));
    if (index === target) {
      const selection = JSON.stringify([selected.revision, query, selected.consulted]);
      const stable = last?.selection === selection ? last.text : text;
      if (stable && (last?.text !== stable || last.revision !== selected.revision))
        active.set(anchor, {
          selection,
          text: stable,
          revision: selected.revision,
          until: selected.valid_until,
          otherLayers,
        });
      else if (stable) return remember('', last.otherLayers === otherLayers ? {} : layers);
      return remember(stable);
    }
    const block = blocks.get(anchor);
    if (!block || (block.until && block.until <= Date.now())) continue;
    append(messages, index, block.otherLayers === otherLayers ? partition(layers, block.text).note : block.text);
    prefixTokens += tokens(block.text);
    active.set(anchor, block);
    last = block;
  }
  return { memory: text, layers };

  function remember(value, current = layers) {
    if (active.size > 32) active.delete(active.keys().next().value);
    if (active.size) cache.set(id, { key, blocks: active });
    if (cache.size > 64) cache.delete(cache.keys().next().value);
    return { memory: value, layers: current, prefixTokens };
  }
}

function partition(layers, memory) {
  const counts = {};
  const parts = [];
  let left = totalLimit - tokens(marker) - 4;
  for (const [name, cap] of Object.entries(limits)) {
    const source = name === 'memory' ? memory : layers[name];
    const limit = Math.min(cap, left) * 4;
    const structured = name === 'hints' || name === 'citations';
    const text = structured && source?.length > limit ? '' : bounded(source, limit);
    counts[name] = tokens(text);
    left -= counts[name];
    if (text) parts.push(text);
  }
  const note = parts.join('\n\n');
  return { note, counts: { ...counts, total: tokens(note ? marker + note : '') } };
}

function prepareLayers(messages, target, session, selected, scope, query, layers) {
  if (target < 0) return messages;
  const prepared = messages.slice();
  const current = restoreMemory(prepared, target, session, selected, scope, query, layers);
  const { note, counts } = partition(current.layers, current.memory);
  if (note) append(prepared, target, note);
  require('./agent-cache-telemetry').contextLayers(session.id, { ...counts, memory_prefix: current.prefixTokens ?? 0 });
  return prepared;
}

module.exports = { prepareLayers };
