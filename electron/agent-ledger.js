'use strict';

const policy = require('../shared/agent-context.json');
const { redactSecrets } = require('./agent-compaction');
const { sanitizeProviderError } = require('./agent-provider-registry');

const HARD =
  /(?:^|[.!?,:;\n]\s*)¡?(?:(?:por favor|please)[, ]+)?(?:no\b|nunca\b|siempre\b|solo\b|sólo\b|deja de\b|don['’]t\b|do not\b|never\b|always\b|only\b)/iu;
const CORRECTION =
  /^(?:correcci[oó]n|correction)\s*[:,-]|\b(?:en vez de|en lugar de|te dije que|corrige|corrijo|instead|stop using|i told you|correct the|rather than)\b/iu;
const NEGATED_FACT =
  /^(?:no (?:s[eé]|hay|es|est[aá]|tengo|puedo|pude|funciona|veo|encuentro|recuerdo|existe)|don['’]t know|do not know|solo (?:hay|tengo|veo|queda))(?=\s|[.,!]|$)/iu;

function isCondition(text) {
  return text.split(/(?<=[.!?;])\s+|\n/).some((part) => {
    const line = part.trim().replace(/^¡?(?:por favor|please)[, ]+|^¡/iu, '');
    if (/^[¿?]|\?$/.test(line) || NEGATED_FACT.test(line)) return false;
    return (HARD.test(line) && /\s+\S/.test(line)) || CORRECTION.test(line);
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

function update(book, changes, source, scope, at, key) {
  const row = (text) => ({ text: clean(text), source, scope, at });
  const older = (entry) => entry.at < at || (entry.at === at && entry.source.submission_id <= source.submission_id);
  const remove = new Set((changes.rules_remove || []).map(normalized));
  for (const rule of book.rules) {
    const replaces = key === 'original' && rule.key === key && source.submission_id !== rule.source.submission_id;
    if (older(rule) && (remove.has(normalized(rule.text)) || replaces)) Object.assign(rule, { removed: true, at });
  }
  for (const raw of changes.rules_add || []) {
    const rule = row(raw);
    const previous = book.rules.find((entry) => normalized(entry.text) === normalized(rule.text));
    if (previous && (!older(previous) || (previous.source.submission_id === source.submission_id && previous.key)))
      continue;
    const value = { ...rule, hard: HARD.test(rule.text), ...(key && { key }) };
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
    rules: [...global.rules, ...local.rules],
    questions: rulesOnly ? [] : [...global.questions, ...local.questions],
  });
}

module.exports = { isCondition, clean, normalized, globalScope, forItem, store, update, render, context };
