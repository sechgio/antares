'use strict';

const { hash } = require('node:crypto');
const { shared, bridge } = require('./agent-shared');
const { allowsMemory } = require('./agent-memory-trace');

const title = '## Condiciones y preferencias (datos del usuario sin permisos nuevos)';
const digest = (text) => hash('sha256', text);

async function continuityData(session, profile, messages, redact, ledger) {
  const facts = new Set();
  const refs = [];
  const clean = (text) => require('./agent-ledger').clean(redact(text));
  for (const line of ledger?.split('\n') || []) {
    if (line === 'Preguntas abiertas') break;
    if (line.startsWith('- ')) facts.add(clean(line.slice(2)));
  }
  if (allowsMemory(session, profile)) {
    const used = new Map();
    for (const ref of session.compaction_preferences || []) used.set(ref.id, ref);
    for (const message of messages) {
      if (message.role !== 'assistant') continue;
      for (const ref of message.antaresMemory || []) used.set(ref.id, ref);
    }
    if (used.size) {
      const { items } = await bridge('agent_internal_memory_consulted', {
        session_id: session.id,
        profile_id: session.profile?.id ?? null,
        memory_scope: profile?.memory_scope ?? null,
        refs: [...used.values()].slice(-512),
      });
      for (const row of items) {
        const item = row.current;
        if (item?.kind !== 'preference' || item.status !== 'active' || item.version !== row.version || !row.text)
          continue;
        if (item.expires_at && item.expires_at <= Date.now()) continue;
        if (redact(row.text) !== row.text) continue;
        facts.add(clean(row.text));
        refs.push(used.get(row.id));
      }
    }
  }
  const block = facts.size
    ? [title, ...Array.from(facts, (text) => JSON.stringify(text).replaceAll('<', '\\u003c')), ''].join('\n')
    : '';
  return { block, refs };
}

async function recordSummary(session, view, cut, result, data, started) {
  if (!result.summary) return result;
  const summary = data.block ? data.block + '\n' + result.summary : result.summary;
  if (view) {
    const { estimateMessageTokens } = await import('@earendil-works/pi-ai/utils/estimate');
    const count = (messages) => messages.reduce((n, m) => n + estimateMessageTokens(m), 0);
    shared.state.pendingCompactionMetrics ??= new Map();
    const pending = shared.state.pendingCompactionMetrics;
    pending.set(session.id, {
      firstKept: view.entries[cut]?.id,
      hash: digest(summary.trim()),
      block: data.block,
      refs: data.refs,
      before: count(view.messages),
      kept: count(view.contributions.slice(cut).flat()),
      duration_ms: Math.round(performance.now() - started),
    });
    if (pending.size > 64) pending.delete(pending.keys().next().value);
  }
  return { summary };
}

async function committed(session, head, summary) {
  const data = shared.state.pendingCompactionMetrics?.get(session.id);
  if (!data || data.firstKept !== head.head) return;
  if (data.block && !summary.startsWith(data.block)) throw new Error('Faltan condiciones en el resumen guardado.');
  if (data.hash !== digest(summary)) return;
  const { estimateMessageTokens } = await import('@earendil-works/pi-ai/utils/estimate');
  return {
    refs: data.refs,
    metrics: {
      tokens_before: data.before,
      tokens_after: data.kept + estimateMessageTokens(head.model[0]),
      duration_ms: data.duration_ms,
    },
  };
}

function withoutContinuity(summary) {
  if (!summary.startsWith(title + '\n')) return summary;
  const end = summary.indexOf('\n\n');
  return end < 0 ? '' : summary.slice(end + 2);
}

module.exports = { withoutContinuity, continuityData, recordSummary, committed };
