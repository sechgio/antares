'use strict';

const { historyDocument } = require('./agent-session-history');
const { redactSecrets } = require('./agent-compaction');
const { turnInput } = require('./agent-turn-input');
const { normalized, correctionScope, formatRequest } = require('./agent-ledger');
const { shared } = require('./agent-shared');

const approval = /^(?:apruebo|acepto|decido|elijo|confirmo|approved|i (?:approve|choose|confirm))\b/i;
const withdrawal = /^(?:retiro|revoco|cancelo|olvida|ya no|revoke|withdraw|forget|no longer)\b/i;

function cite(job, message, receipt, updates) {
  const source = { session_id: job.session.id, submission_id: receipt.id, message_id: receipt.entry };
  const quotes = new Set();
  const approvals = new Set();
  const changes = { rules_add: [], rules_remove: [] };
  for (const line of turnInput(message).split(/(?<=[.?!;])\s+|\n/)) {
    if (/[¿?]/.test(line)) continue;
    const quote = line.trim().replace(/[.!;]+$/, '');
    const key = normalized(quote);
    if (!key) continue;
    if (withdrawal.test(key)) {
      changes.rules_remove.push(...updates.rules_remove.filter((text) => key.includes(normalized(text))));
      continue;
    }
    if (!correctionScope(quote) && !formatRequest(quote)) {
      quotes.add(quote);
      quotes.add(line.trim());
    }
    if (approval.test(key)) approvals.add(key);
    if (updates.rules_add.some((text) => normalized(text) === key)) changes.rules_add.push(quote);
  }
  return { source, at: message.timestamp, changes, quotes, approvals };
}

async function citations(job, runtime, updates, context) {
  const range = shared.deps?.current ? { at: job.cutoff } : job.cutoff;
  const { entries } = await runtime.context(job.id, context, range);
  const visible = new Set(
    job.prefix.messages.filter((m) => m.role === 'user').map((m) => JSON.stringify([m.timestamp, turnInput(m)])),
  );
  const messages = new Map();
  for (const entry of entries) {
    if (entry.kind !== 'pi.user' || entry.id > job.cutoff) continue;
    const doc = historyDocument(entry, job.session, false, redactSecrets);
    if (!doc || doc.text.includes('[REDACTADO]')) continue;
    const { message } = doc;
    if (visible.has(JSON.stringify([message.timestamp, turnInput(message)]))) messages.set(entry.id, message);
  }
  const result = [];
  let cursor;
  do {
    const page = await job.state.scanSubmissions({ conversationId: job.id, status: 'done' }, 200, cursor, context);
    for (const receipt of page.items) {
      const message = messages.get(receipt.entry);
      if (receipt.type !== 'input' || !message) continue;
      if (receipt.id !== job.submission && message.timestamp < job.workSince) continue;
      result.push(cite(job, message, receipt, updates));
    }
    cursor = page.next;
  } while (cursor);
  return result.sort((a, b) => a.source.message_id - b.source.message_id);
}

module.exports = { citations };
