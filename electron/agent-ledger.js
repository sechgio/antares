'use strict';

const policy = require('../shared/agent-context.json');
const { redactSecrets, unwrapCompactionSummary } = require('./agent-compaction');
const { sanitizeProviderError } = require('./agent-provider-registry');

const HARD =
  /(?:^|[.!?,:;\n]\s*)¡?(?:(?:por favor|please)[, ]+)?(?:no\b|nunca\b|siempre\b|solo\b|sólo\b|deja de\b|don['’]t\b|do not\b|never\b|always\b|only\b)/iu;
const DELIVERY =
  /\b(?:entrega|entregar|entrega(?:lo|la)|responde|contesta|redacta|escribe|devuelve|formato|idioma|answer|reply|respond|deliver|output|write)\b[^.!?\n]{0,72}\b(?:en|in|como|as|solo|only|pdf|docx|xlsx|csv|json|markdown|texto|text|ingl[eé]s|espa[ñn]ol|english|spanish)\b/iu;
const PROHIBITION =
  /\b(?:sin (?:enviar|modificar|borrar|publicar|compartir)|evita|prohibido|ni se te ocurra|no (?:env[ií]es|uses|borres|modifiques|publiques)|do not|don't|never|avoid|without (?:sending|changing|deleting))\b/iu;
const CORRECTION =
  /^(?:correcci[oó]n|correction)\s*[:,-]|\b(?:en vez de|en lugar de|te dije que|corrige|corrijo|instead|stop using|i told you|correct the|rather than)\b/iu;
const DURABLE = /\b(?:siempre|nunca|en adelante|por defecto|desde ahora|a partir de ahora|always|never|from now on|by default)\b/iu;
const SAVE = /^(?:por favor[, ]+)?(?:guarda|recuerda|memoriza|anota)\s+(?:en (?:la )?memoria|como (?:regla|preferencia)|esta (?:regla|preferencia)|que\b)/iu;
const TEMPORARY = /\b(?:s[oó]lo (?:por )?hoy|esta vez|este turno|este mensaje|just today|this time)\b|^hoy[, ]/iu;
const WORK_ONLY = /\b(?:este (?:encargo|expediente|informe|proyecto|archivo|chat)|esta (?:tarea|entrega|conversaci[oó]n))\b/iu;

function formatRequest(text) {
  const match = /^(?:(?:mejor|ahora|por favor|lo quiero|lo necesito|quiero|pásalo|dámelo|envíamelo|entrégalo|exporta|convierte|cámbialo)[, ]+)*(?:(?:en|a|como|formato) )*(pdf|excel|xlsx|word|docx|pptx|csv)(?:,? por favor)?[.!]?$/iu.exec(text);
  const target = match?.[1].toUpperCase();
  return ({ EXCEL: 'XLSX', WORD: 'DOCX' })[target] || target;
}

function correctionScope(text) {
  const line = text.trim();
  if (!line || /^[¿?]|\?$/.test(line) || NEGATED_FACT.test(line)) return '';
  if (TEMPORARY.test(line)) return 'turn';
  if (WORK_ONLY.test(line) && (DURABLE.test(line) || CORRECTION.test(line) || HARD.test(line))) return 'work';
  if (SAVE.test(line) || DURABLE.test(line)) return 'durable';
  return CORRECTION.test(line) || (HARD.test(line) && /\s+\S/.test(line)) ? 'work' : '';
}
const NEGATED_FACT =
  /^(?:no (?:s[eé]|hay|es|est[aá]|tengo|puedo|pude|funciona|veo|encuentro|recuerdo|existe)|don['’]t know|do not know|solo (?:hay|tengo|veo|queda))(?=\s|[.,!]|$)/iu;

function isCondition(text) {
  return text.split(/(?<=[.!?;])\s+|\n/).some((part) => {
    const line = part.trim().replace(/^¡?(?:por favor|please)[, ]+|^¡/iu, '');
    if (/^[¿?]|\?$/.test(line) || NEGATED_FACT.test(line)) return false;
    return DELIVERY.test(line) || PROHIBITION.test(line) || !!correctionScope(line);
  });
}

function clean(text) {
  return redactSecrets(sanitizeProviderError(text))
    .replaceAll('[Contexto de Antares]', '(Contexto de Antares)')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalized(text) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^[¿¡]+|[?!.;,]+$/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

function globalScope(session) {
  return session.profile?.id ? 'profile:' + session.profile.id : 'global';
}

function empty() {
  return { rules: [], questions: [] };
}

function forItem(item) {
  if (item.ledger) return item.ledger;
  const book = empty();
  for (const entry of item.user_conditions || []) {
    update(book, { rules_add: [entry.text] }, entry.source, item.id, item.updated_at, entry.key);
  }
  return book;
}

function store(doc, session, item) {
  if (item) {
    item.ledger ??= forItem(item);
    return item.ledger;
  }
  doc.ledgers ??= {};
  doc.ledgers[globalScope(session)] ??= empty();
  return doc.ledgers[globalScope(session)];
}

function limitedToSession(rule) {
  return rule.key === 'correction' || (rule.key !== 'original' && isCondition(rule.text));
}

function retireCorrection(doc, session, messageId) {
  const policy = require('./agent-work-policy');
  const matches = (row) => row.key !== 'original' && row.source.session_id === session.id &&
    row.source.message_id === messageId;
  function retire(book) {
    let changed = false;
    for (const row of book?.rules || []) {
      if (!row.removed && matches(row)) {
        row.removed = true;
        changed = true;
      }
    }
    return changed;
  }
  retire(doc.ledgers?.[globalScope(session)]);
  for (const item of Object.values(doc.items)) {
    if (item.home !== policy.homeOf(session) || !retire(item.ledger)) continue;
    if (item.user_conditions) item.user_conditions = item.user_conditions.filter(row => !matches(row));
    policy.bump(item, Date.now());
  }
}

function update(book, changes, source, scope, at, key) {
  const row = (text) => ({ text: clean(text), source, scope, at });
  const older = (entry) => entry.at < at || (entry.at === at && entry.source.submission_id <= source.submission_id);
  const visible = (entry) => entry.source.session_id === source.session_id ||
    !(scope === 'global' || scope.startsWith('profile:')) || !limitedToSession(entry);
  const remove = new Set((changes.rules_remove || []).map(normalized));
  for (const rule of book.rules) {
    const replaces = key === 'original' && rule.key === key && source.submission_id !== rule.source.submission_id;
    if (visible(rule) && older(rule) && (remove.has(normalized(rule.text)) || replaces)) Object.assign(rule, { removed: true, at });
  }
  for (const raw of changes.rules_add || []) {
    if (correctionScope(raw) === 'turn') continue;
    const rule = row(raw);
    const previous = book.rules.find((entry) => visible(entry) && normalized(entry.text) === normalized(rule.text));
    if (previous && (!older(previous) || (previous.source.submission_id === source.submission_id && previous.key)))
      continue;
    const value = { ...rule, hard: HARD.test(rule.text) || DELIVERY.test(rule.text) || PROHIBITION.test(rule.text), ...(key && { key }) };
    if (previous) book.rules.splice(book.rules.indexOf(previous), 1);
    book.rules.push(value);
  }
  const resolve = new Set((changes.questions_resolve || []).map(normalized));
  for (const question of book.questions) {
    if (older(question) && resolve.has(normalized(question.text))) Object.assign(question, { status: 'resolved', at });
  }
  for (const raw of changes.questions_add || []) {
    const question = row(raw);
    const previous = book.questions.find((entry) => normalized(entry.text) === normalized(question.text));
    if (previous && !older(previous)) continue;
    const value = { ...question, status: 'open' };
    if (previous) Object.assign(previous, value);
    else book.questions.push(value);
  }
}

function section(label, entries, limit) {
  if (!entries.length || limit < label.length + 5) return '';
  let text = label;
  const seen = new Set();
  for (const entry of entries) {
    const key = normalized(entry.text);
    if (seen.has(key)) continue;
    seen.add(key);
    const line = '\n- ' + entry.text;
    if (text.length + line.length > limit) {
      if (text === label) return text + line.slice(0, limit - text.length - 1) + '…';
      break;
    }
    text += line;
  }
  return text;
}

function render(book, tokens = policy.ledgerTokens) {
  const recent = (a, b) => b.at - a.at || b.source.submission_id - a.source.submission_id;
  const rules = book.rules
    .filter((r) => !r.removed)
    .reverse()
    .sort((a, b) => Number(b.hard) - Number(a.hard) || recent(a, b));
  const questions = book.questions
    .filter((q) => q.status === 'open')
    .reverse()
    .sort(recent);
  const title = 'Libro de estado (sin permisos nuevos)';
  // @external(Pi AI) estimateTextTokens redondea hacia arriba la longitud UTF-16 dividida entre cuatro.
  const space = tokens * 4 - title.length - 2;
  const quota = Math.floor(space * 0.7);
  const first = section('Condiciones vigentes', rules, quota);
  const pending = section('Preguntas abiertas', questions, space - first.length);
  const active = section('Condiciones vigentes', rules, space - pending.length);
  return active || pending ? [title, active, pending].filter(Boolean).join('\n') : '';
}

function context(doc, session, item, { rulesOnly = false } = {}) {
  const global = doc?.ledgers?.[globalScope(session)] || empty();
  const local = item ? forItem(item) : empty();
  return render({
    rules: [...global.rules.filter((rule) => rule.source.session_id === session.id || !limitedToSession(rule)), ...local.rules],
    questions: rulesOnly ? [] : [...global.questions, ...local.questions],
  });
}

function resolvedQuestions(doc, session, item, questions) {
  if (session.incognito || session.delegation || !Array.isArray(questions)) return [];
  const global = doc?.ledgers?.[globalScope(session)];
  const entries = [...(global?.questions || []), ...(item ? forItem(item).questions : [])];
  const resolved = new Set(entries
    .filter(entry => entry.status === 'resolved' && entry.source.session_id === session.id)
    .map(entry => normalized(entry.text)));
  return questions.filter(q => typeof q?.prompt === 'string' && resolved.has(normalized(q.prompt))).map(q => q.id);
}

function mergeSummary(messages, book = '', allowPrivate = true) {
  if (!book && allowPrivate) return messages;
  const index = messages.findIndex((row) => row.role === 'user');
  if (index < 0) return messages;
  const message = messages[index];
  const content = message.content;
  const text = typeof content === 'string' ? content : content?.[0]?.text;
  const summary = unwrapCompactionSummary(text);
  if (!summary) return messages;
  const known = new Set(book.split('\n').filter((line) => line.startsWith('- ')).map((line) => normalized(line.slice(2))));
  const visible = allowPrivate ? summary : require('./agent-compaction-record').withoutContinuity(summary);
  const lines = visible.split('\n').filter((line) => {
    if (/^".*"$/.test(line)) {
      try {
        return !known.has(normalized(JSON.parse(line)));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        console.warn('Se conservó una cita del resumen porque su formato JSON es inválido.');
        return true;
      }
    }
    return !known.has(normalized(line.replace(/^(?:> )?(?:[-*] )?/, '')));
  });
  const merged = lines.join('\n').replace(/^## Extractos de mensajes del usuario\n(?=\n)/m, '').trim();
  if ((!merged && allowPrivate) || merged === summary) return messages;
  const next = text.replace(summary, () => merged);
  return messages.with(index, { ...message, content: typeof content === 'string'
    ? next : content.with(0, { ...content[0], text: next }) });
}

module.exports = {
  resolvedQuestions, mergeSummary, isCondition, correctionScope, formatRequest, retireCorrection, clean, normalized,
  globalScope, forItem, store, update, render, context,
};
