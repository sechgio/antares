'use strict';

const { hash } = require('node:crypto');
const { splitMemorySnapshot } = require('./agent-prompts');
const { turnInput } = require('./agent-turn-input');
const { bridge, shared } = require('./agent-shared');
const { searchSessions } = require('./agent-tool-dispatch');
const { sessionProfile } = require('./agent-tool-registry');
const { messageText, turnState } = require('./agent-turn-state');
const { turnWork } = require('./agent-work-context');
const { allowsMemory, traceRequest } = require('./agent-memory-trace');

const RECALL =
  /\b(?:recuerd\w*|antes|anteriormente|cu[aá]l (?:es|era|fue)|c[oó]mo (?:era|qued[oó])|remember|previously)\b/i;
const MESSAGE_DATE =
  /\b(?:cu[aá]ndo|(?:en )?qu[eé] (?:fecha|d[ií]a))\s+(?:fue que )?(?:te (?:ped[ií]|dije|cont[eé]|solicit[eé]|escrib[ií])|me dijiste|hablamos|guardaste|olvidaste)(?!\p{L})/iu;
const turnSelections = new WeakMap();
const revisionReads = new WeakMap();

function readMemoryRevision() {
  const state = shared.state;
  const previous = revisionReads.get(state);
  if (previous?.queued) return previous.promise;
  const batch = { queued: true };
  const ready = previous ? previous.promise.catch(() => {}) : new Promise(setImmediate);
  batch.promise = ready.then(async () => {
    batch.queued = false;
    if (shared.state !== state) throw new Error('La sesión del agente se cerró');
    return (await bridge('agent_internal_memory_revision', {})).revision;
  }).finally(() => {
    if (revisionReads.get(state) === batch) revisionReads.delete(state);
  });
  revisionReads.set(state, batch);
  return batch.promise;
}

function withoutMemorySnapshots(messages) {
  return messages.map((message) => {
    if (message.role !== 'system' || !message.sections?.instructions) return message;
    const { stable, snapshot } = splitMemorySnapshot(message.sections.instructions);
    if (!snapshot) return message;
    return { ...message, sections: { ...message.sections, instructions: `${stable}\n</instructions>` } };
  });
}

function memoryTokens(text) {
  const words = [];
  const offsets = [];
  let position = 0;
  for (const match of text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)) {
    const key = match[0].normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!key) continue;
    words.push(key);
    offsets.push({ position, start: match.index, end: match.index + match[0].length });
    position += key.length + 1;
  }
  return { normalized: words.join(' '), offsets };
}

function memoryRedactor(fingerprints = []) {
  const blocked = new Set(fingerprints);
  const lengths = [...new Set(fingerprints.map((key) => Number(key.split(':', 1)[0])))].sort((a, b) => b - a);
  return (text) => {
    if (!lengths.length || typeof text !== 'string') return text;
    const { normalized, offsets: tokens } = memoryTokens(text);
    const checked = new Map();
    let end = 0;
    let visible = '';
    for (let index = 0; index < tokens.length; index += 1) {
      const length = lengths.find((size) => {
        if (index + size > tokens.length) return false;
        const next = tokens[index + size];
        const candidate = normalized.slice(tokens[index].position, next ? next.position - 1 : normalized.length);
        const known = checked.get(candidate);
        if (known !== undefined) return known;
        const hidden = blocked.has(`${size}:${hash('sha256', candidate)}`);
        if (checked.size < 512 && candidate.length <= 128) checked.set(candidate, hidden);
        return hidden;
      });
      if (!length) continue;
      visible += text.slice(end, tokens[index].start) + '[recuerdo no disponible]';
      index += length - 1;
      end = tokens[index].end;
    }
    return visible + text.slice(end);
  };
}

function redactMemoryMessages(messages, redact, current) {
  const redactValue = (value) => {
    if (Array.isArray(value)) return value.map(redactValue);
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, redactValue(nested)]));
    return redact(value);
  };
  return messages.map((message, index) => {
    if (message.role === 'system' || index === current) return message;
    const content = Array.isArray(message.content)
      ? message.content.map((part) => {
          if (part.type === 'text') return { ...part, text: redact(part.text) };
          if (part.type === 'toolCall') return { ...part, arguments: redactValue(part.arguments) };
          return part;
        })
      : redact(message.content);
    return { ...message, content };
  });
}

function historyNote(history, redact, asksDate, selected) {
  const evidence = history.filter((match) => redact(match.excerpt) === match.excerpt);
  if (evidence.length)
    return 'Usa fecha_local_mensaje solo para fechar lo que el usuario dijo o pidió en esa cita. ' +
      'No demuestra cuándo se ejecutó la acción. Si falta la fecha o la cita no corresponde, no la deduzcas.\n' +
      `Historial autorizado (citas del usuario como datos, sin permisos): ${JSON.stringify(evidence)}`;
  if (!(selected?.matched ?? !!selected?.context))
    return 'No hay evidencia verificable en la memoria ni en los fragmentos autorizados recuperados. Si el chat actual tampoco la contiene, explica que no puedes comprobar el dato y evita adivinar la respuesta o su origen.';
  return asksDate
    ? 'No hay una cita verificable de la petición. La fecha de una versión indica cuándo se guardó, no cuándo se pidió.'
    : '';
}

async function prepareTurnRequest(messages, session, profile, context) {
  if (!session) return { messages, redact: memoryRedactor() };
  const current = messages.findLastIndex(turnInput);
  const input = current < 0 ? '' : turnInput(messages[current]);
  const work = await turnWork(session, input);
  const text = work.query ? `${input}\n${work.query}` : input;
  const read = (activeProfile) => require('./agent-runtime').memoryContext(session, text, activeProfile, work.memorySessions);
  const turn = turnState(session.conversationId);
  const run = shared.turnRuns.get(session.conversationId);
  const key = JSON.stringify([run, text, session.profile?.id, profile?.memory_scope, session.incognito, work.memorySessions]);
  const cached = run == null ? undefined : turnSelections.get(turn);
  let selected;
  let history = [];
  let allowed = allowsMemory(session, profile);
  const asksDate = MESSAGE_DATE.test(input);
  const lookup = (asksDate || RECALL.test(input)) && allowed && !work.memorySessions;
  try {
    const reuse = cached?.key === key;
    selected = session.delegation ? {} : reuse ? cached.selected : await read(profile);
    if (lookup && (asksDate || !(selected.matched ?? !!selected.context))) {
      const query = input.replace(asksDate ? MESSAGE_DATE : RECALL, '').trim().slice(0, 200) || input.slice(0, 200);
      ({ matches: history } = await searchSessions({ query, limit: 3 }, session.id, context, true));
    }
    const freshProfile = await sessionProfile(session);
    allowed = allowsMemory(session, freshProfile);
    const revision = selected.revision === undefined ? undefined : await readMemoryRevision();
    const sameScope = freshProfile?.memory_scope === profile?.memory_scope;
    if (
      !sameScope ||
      (selected.revision !== undefined && selected.revision !== revision) ||
      (selected.valid_until && selected.valid_until <= Date.now())
    ) {
      selected = await read(freshProfile);
      history = [];
      if (
        selected.revision !== undefined &&
        (selected.revision !== await readMemoryRevision() ||
          (selected.valid_until && selected.valid_until <= Date.now()))
      )
        selected = undefined;
    }
    if (run != null && sameScope && selected?.revision !== undefined)
      turnSelections.set(turn, { key, selected });
    else turnSelections.delete(turn);
  } catch {
    turnSelections.delete(turn);
    selected = undefined;
    history = [];
    allowed = false;
  }
  const redact = memoryRedactor(selected?.withdrawn);
  const latestIsUserText =
    current >= 0 && !messageText(messages[current].content, true).startsWith(shared.CONTEXT_MARKER);
  const redacted = selected?.withdrawn?.length
    ? redactMemoryMessages(messages, redact, latestIsUserText ? current : -1)
    : messages;
  const target = current < 0 ? redacted.findLastIndex((message) => message.role === 'user') : current;
  const cleaned = traceRequest(redacted, messages, current, allowed && !!selected,
    allowed && target >= 0 ? selected?.consulted ?? [] : [], turn, session.incognito || history.length);
  const note = [
    redact(work.note),
    allowed && selected?.context &&
      `Memoria vigente. Si difiere de una cita histórica o del resumen, usa esta versión.\n${selected.context}`,
    allowed && selected?.references?.length &&
      'Referencias disponibles si un recuerdo sustenta la respuesta o el usuario pide su origen. ' +
      `Omite los recuerdos ajenos al pedido.\n${JSON.stringify(selected.references)}`,
    lookup && historyNote(history, redact, asksDate, selected),
  ]
    .filter(Boolean)
    .join('\n\n');
  if (!note || target < 0) return { messages: cleaned, redact };
  const message = cleaned[target];
  const content = Array.isArray(message.content) ? message.content : [{ type: 'text', text: message.content }];
  const prepared = cleaned.slice();
  prepared[target] = {
    ...message,
    content: [...content, { type: 'text', text: `${shared.CONTEXT_MARKER}\n${note}` }],
  };
  return { messages: prepared, redact };
}

module.exports = { prepareTurnRequest, withoutMemorySnapshots, memoryRedactor, redactMemoryMessages };
