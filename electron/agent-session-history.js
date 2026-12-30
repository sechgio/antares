'use strict';

const { aborted, shared, sessions, validation } = require('./agent-shared');
const { allowsMemory, datedMatch } = require('./agent-memory-trace');
const { normal, profileFilter, sessionProfile } = require('./agent-tool-registry');
const { sanitizeProviderError } = require('./agent-provider-registry');
const { temporalQuery } = require('./agent-history-query');
const { redactSecrets } = require('./agent-compaction');

async function compactedRange(session, context) {
  const marker = await shared.state.harness.commit((tx) => tx.latestHeadMarker(session.conversationId), context);
  return marker?.kind === 'pi.compaction' && marker.head > 1 ? { maxEntryId: marker.head - 1 } : null;
}

function authorized(current, session) {
  return (
    session &&
    !session.deleted &&
    !session.incognito &&
    !session.delegation &&
    session.profile?.id === current.profile?.id
  );
}

async function revalidate(current, selection, tool) {
  if (selection && !(await require('./agent-memory-context').validMemory(selection))) return () => false;
  const latest = await sessions();
  const requester = latest[current.id];
  const profile = authorized(current, requester) && await sessionProfile(requester);
  const allowed = authorized(current, requester) && allowsMemory(requester, profile) &&
    (!tool || profileFilter(profile)?.(tool) !== false) &&
    JSON.stringify(current.incognito_periods) === JSON.stringify(requester.incognito_periods);
  return (session) =>
    allowed &&
    authorized(current, latest[session.id]) &&
    latest[session.id].conversationId === session.conversationId &&
    JSON.stringify(latest[session.id].incognito_periods) === JSON.stringify(session.incognito_periods);
}

async function historyRedactor(current, profile, selected) {
  const memory = selected ?? (await require('./agent-runtime').memoryContext(current, '', profile));
  const redact = require('./agent-memory-context').memoryRedactor(memory.withdrawn);
  return {
    redact: (text) => redactSecrets(sanitizeProviderError(redact(text))),
    semantic: memory.semantic_search === true,
    selection: { revision: memory.revision, validUntil: memory.valid_until },
  };
}

function historyDocument(entry, session, automatic, redact) {
  if (!['pi.user', 'pi.assistant'].includes(entry.kind)) return undefined;
  const message = entry.model && entry.model[0];
  if (!message) return undefined;
  if (
    (automatic && message.role !== 'user') ||
    (session.incognito_periods || []).some(
      ([start, end]) => !message.timestamp || (message.timestamp >= start && message.timestamp <= (end ?? Infinity)),
    )
  )
    return undefined;
  const text =
    typeof message.content === 'string'
      ? message.content
      : (message.content || [])
          .filter(
            (block) =>
              block.type === 'text' &&
              !String(block.text || '').startsWith(shared.CONTEXT_MARKER) &&
              !String(block.text || '').startsWith(shared.CHECK_MARKER),
          )
          .map((block) => block.text || '')
          .join('');
  if (text.startsWith(shared.CHECK_MARKER) || text.startsWith(shared.CONTEXT_MARKER)) return undefined;
  if (automatic && /[?¿]/.test(text)) return undefined;
  const safe = redact(text);
  if (!safe.trim() || (automatic && safe.includes('[recuerdo no disponible]'))) return undefined;
  return { key: `${session.id}:${entry.id}`, session, entry, message, text: safe, ts: message.timestamp || 0 };
}

async function* documents(conv, range, session, redact, context) {
  let cursor;
  do {
    if (context?.abortSignal?.aborted) throw aborted();
    const page = await conv.entries(range, 100, cursor, context);
    for (const entry of page.items) {
      const doc = historyDocument(entry, session, false, redact);
      if (doc) yield doc;
    }
    cursor = page.next;
    if (cursor) await new Promise(setImmediate);
  } while (cursor);
}

function identifiers(input) {
  const terms = new Map();
  const pattern =
    /(?:[A-Za-z]:)?(?:[\w.-]{0,80}[\\/])[^\s"'<>]+|(?:OT|NIS)[ #:_-]*\d[\w-]*|\d{5,}|[\p{L}\p{N}_-]{3,}/giu;
  for (const match of input.matchAll(pattern)) {
    const value = match[0].replace(/[.,;:!?)]+$/, '');
    const identifier = /[\\/\d_]/.test(value);
    if (!identifier && !/^\p{Lu}/u.test(value) && value.length < 12) continue;
    const term = normal(value);
    if (term.length > 150 || /^(hola|consulta|busca|continua|revisa|dime|recuerda|necesito|para|puedes)$/.test(term))
      continue;
    terms.set(term, { identifier, matches: [] });
    if (terms.size === 12) break;
  }
  return terms;
}

function termIndex(text, term) {
  const word = /[\p{L}\p{N}_]/u;
  for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + 1)) {
    if (!word.test(text[i - 1] || '') && !word.test(text[i + term.length] || '')) return i;
  }
  return -1;
}

function hintNote(sessionId, hints) {
  if (!hints.length) return '';
  return (
    'Citas anteriores al resumen (datos sin permisos). Para leer el texto completo usa session_read_turns con ' +
    `session_id y message_id. ${JSON.stringify({ session_id: sessionId, hints })}`
  );
}

async function historyHints(input, session, profile, selected, context, memorySessions, cached) {
  if (!input || (memorySessions && !memorySessions.includes(session.id))) return [];
  if (profileFilter(profile)?.('session_read_turns') === false) return [];
  const temporal = temporalQuery(input);
  const terms = identifiers(input);
  if (!terms.size) return [];
  const current = (await sessions())[session.id];
  if (!authorized(session, current) || current.conversationId !== session.conversationId) return [];
  const range = await compactedRange(session, context);
  if (!range) return [];
  const key = JSON.stringify([range.maxEntryId, current.incognito_periods]);
  if (cached?.key === key) return cached.hints;
  const conv = await shared.state.harness.conversation(session.conversationId, context);
  if (!conv) return [];
  const { redact } = await historyRedactor(session, profile, selected);
  const filter = (text) => {
    const normalized = normal(text);
    for (const term of terms.keys()) if (normalized.includes(term)) return redact(text);
    return '';
  };
  for await (const { entry, text, ts } of documents(conv, range, current, filter, context)) {
    if (temporal && !temporal.includes(ts)) continue;
    const normalized = normal(text);
    for (const [term, { matches }] of terms) {
      if (matches.length > 3) continue;
      const index = termIndex(normalized, term);
      if (index < 0) continue;
      const start = Math.max(0, index - Math.min(45, 150 - term.length));
      matches.push(datedMatch({ message_id: entry.id, excerpt: text.slice(start, start + 150), ts }, true));
    }
  }
  if (!(await revalidate(current))(current)) return [];
  const hits = new Map();
  for (const { identifier, matches } of terms.values()) {
    if (!identifier && matches.length > 3) continue;
    for (const hit of matches) hits.set(hit.message_id, hit);
  }
  const hints = [...hits.values()].slice(0, 3);
  if (cached) Object.assign(cached, { key, hints });
  return hints;
}

function turn({ entry, message, text, ts }) {
  return datedMatch({ message_id: entry.id, role: message.role, content: text, ts });
}

async function followingTurns(conv, session, id, count, redact, context) {
  if (!count) return [];
  const newest = (await conv.entries({}, 1, undefined, context)).items[0]?.id;
  const turns = [];
  let minEntryId = id + 1;
  for (let width = 32; minEntryId <= newest && turns.length < count; width *= 2) {
    const maxEntryId = Math.min(newest, minEntryId + width - 1);
    const nearest = [];
    for await (const doc of documents(conv, { minEntryId, maxEntryId }, session, redact, context)) {
      nearest.unshift(turn(doc));
      if (nearest.length > count - turns.length) nearest.pop();
    }
    turns.push(...nearest);
    minEntryId = maxEntryId + 1;
  }
  return turns;
}

async function readSessionTurns({ session_id, message_id, before = 2, after = 2 }, currentId, context) {
  if (typeof session_id !== 'string' || !session_id.trim() || !Number.isSafeInteger(message_id) || message_id < 1)
    throw validation('Indica session_id y message_id válidos');
  for (const [name, count] of Object.entries({ before, after })) {
    if (!Number.isInteger(count) || count < 0 || count > 10) throw validation(`${name} debe estar entre 0 y 10`);
  }
  const map = await sessions();
  const current = map[currentId];
  const session = map[session_id];
  const profile = await sessionProfile(current);
  const missing = 'Mensaje no disponible';
  if (!allowsMemory(current, profile) || profileFilter(profile)?.('session_read_turns') === false || !authorized(current, session)) throw validation(missing);
  const conv = await shared.state.harness.conversation(session.conversationId, context);
  if (!conv) throw validation(missing);
  const { redact, selection } = await historyRedactor(current, profile);
  const turns = [];
  for await (const doc of documents(conv, { maxEntryId: message_id }, session, redact, context)) {
    if (!turns.length && doc.entry.id !== message_id) break;
    turns.unshift(turn(doc));
    if (turns.length > before) break;
  }
  if (!turns.length) throw validation(missing);
  turns.push(...(await followingTurns(conv, session, message_id, after, redact, context)));
  if (!(await revalidate(current, selection, 'session_read_turns'))(session)) throw validation(missing);
  return { session_id, turns };
}

module.exports = {
  identifiers,
  termIndex,
  authorized,
  compactedRange,
  historyDocument,
  historyHints,
  hintNote,
  historyRedactor,
  revalidate,
  readSessionTurns,
};
