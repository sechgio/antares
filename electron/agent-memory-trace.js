'use strict';

const { bridge, conversation, ctx, requireSession, sessions } = require('./agent-shared');
const { localDay, sessionProfile } = require('./agent-tool-registry');

const memoryReads = new Set(['memory_search', 'memory_explain']);
const dateFields = new Set(['created_at', 'updated_at', 'last_used_at', 'expires_at']);
const MAX_REFS = 512;

function validTimestamp(ts) {
  return Number.isSafeInteger(ts) && ts > 0 && Number.isFinite(new Date(ts).getTime());
}

function datedMatch({ ts, ...match }, automatic) {
  return { ...match, ...(!automatic && { ts }), fecha_local_mensaje: validTimestamp(ts) ? localDay(ts) : null };
}

function localMemoryTime(key, value) {
  if (!dateFields.has(key) || !validTimestamp(value)) return value;
  const date = new Date(value);
  const offset = -date.getTimezoneOffset();
  const pad = (n) => String(n).padStart(2, '0');
  const zone = pad(Math.floor(Math.abs(offset) / 60)) + ':' + pad(Math.abs(offset) % 60);
  return localDay(value) + 'T' + date.toTimeString().slice(0, 8) + (offset < 0 ? '-' : '+') + zone;
}

function filterMemoryTools(session, filter, names) {
  if (!session?.incognito && !session?.delegation) return filter;
  return (name) => !names.includes(name) && filter?.(name) !== false;
}

function allowsMemory(session, profile) {
  return (
    !!session &&
    !session.deleted &&
    !session.incognito &&
    !session.delegation &&
    (!session.profile || session.profile.portable || !!profile) &&
    profile?.memory_scope !== 'none'
  );
}

function presentMemoryRead(message, add) {
  if (message.isError || !Array.isArray(message.content)) return message;
  const rows = [];
  const present = (line) => {
    try {
      const found = JSON.parse(line);
      for (const item of found.items ?? (found.item ? [found.item] : [])) {
        if (typeof item.id === 'string' && Number.isSafeInteger(item.version))
          rows.push({ id: item.id, version: item.version, confidence: item.confidence ?? 'inferred', via: 'search' });
      }
      return JSON.stringify(found, localMemoryTime);
    } catch {
      console.warn('No se pudo reconstruir una referencia de la memoria del agente.');
      return line;
    }
  };
  const content = message.content.map((part) =>
    typeof part.text === 'string' ? { ...part, text: part.text.replace(/^\{.*$/gm, present) } : part,
  );
  add(rows);
  return { ...message, content };
}

function traceRequest(messages, original, current, allowed, refs, turn, privateContext) {
  const collected = new Map();
  let memoryInHistory = false;
  const add = (refs) => {
    for (const ref of refs) collected.set(`${ref.id}:${ref.version}:${ref.via}`, ref);
  };
  const cleaned = messages.map((message, index) => {
    if (message.role === 'assistant' && message.antaresMemory) {
      const { antaresMemory, ...rest } = message;
      memoryInHistory = true;
      if (allowed && current >= 0 && index > current) add(antaresMemory);
      return rest;
    }
    if (message.role !== 'toolResult' || !memoryReads.has(message.toolName)) return message;
    const changed = JSON.stringify(message.content) !== JSON.stringify(original[index]?.content);
    if (!allowed || changed || current < 0 || index <= current) {
      return { ...message, content: [{ type: 'text', text: 'Consulta de memoria anterior. Usa la memoria vigente.' }] };
    }
    return presentMemoryRead(message, add);
  });
  if (allowed) add(refs);
  turn.memoryConsulted = [...collected.values()].slice(-MAX_REFS);
  if (turn.log && (privateContext || memoryInHistory || turn.memoryConsulted.length)) turn.log.memoryPrivate = true;
  return cleaned;
}

async function consultedMemory({ session_id, message_id, edit }) {
  const session = await requireSession(session_id);
  const profile = await sessionProfile(session);
  if (!allowsMemory(session, profile)) return { items: [] };
  const conv = await conversation(session.id);
  const page = await conv.entries({ minEntryId: message_id, maxEntryId: message_id }, 1, undefined, ctx());
  const entry = page.items[0];
  const refs = entry?.kind === 'pi.assistant' && entry.model?.[0]?.antaresMemory;
  if (!refs?.length) return { items: [] };
  const { items } = await bridge('agent_internal_memory_consulted', {
    session_id,
    profile_id: session.profile?.id ?? null,
    memory_scope: profile?.memory_scope ?? null,
    refs,
    ...(edit && { edit }),
  });
  const map = await sessions();
  const current = map[session_id];
  const fresh = await sessionProfile(current);
  if (
    !allowsMemory(current, fresh) ||
    current.profile?.id !== session.profile?.id ||
    fresh?.memory_scope !== profile?.memory_scope ||
    JSON.stringify(current.incognito_periods) !== JSON.stringify(session.incognito_periods)
  ) {
    return { items: [] };
  }
  return {
    items: items.map(({ message_origin: origin, ...item }) => {
      const source = origin && map[origin.session_id];
      if (
        source &&
        !source.deleted &&
        !source.incognito &&
        !source.delegation &&
        !source.incognito_periods?.length &&
        source.profile?.id === current.profile?.id &&
        /^[1-9]\d*$/.test(origin.message_id)
      )
        item.message_origin = origin;
      return item;
    }),
  };
}

module.exports = { allowsMemory, traceRequest, consultedMemory, filterMemoryTools, datedMatch };
