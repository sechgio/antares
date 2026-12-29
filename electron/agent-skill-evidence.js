'use strict';
const { shared, ctx, sessions } = require('./agent-shared');
const { eligible, detect, corrections } = require('./agent-skill-candidates');
const limits = require('../shared/agent-context.json').skillCrystallize;
const { verifiedTrial } = require('./agent-task-review');

async function receipt(state, session, task, run) {
  if (run.message_id) return { entry: run.start_id, answer: run.message_id };
  const request = task.kind === 'queue' ? 'queue:' + task.id : 'schedule:' + task.id + ':' + run.due_at;
  return state.harness.commit((tx) => tx.submissionByRequest(session.conversationId, request), ctx());
}

function measured(entries, receipt) {
  const range = entries.filter((entry) => entry.id >= receipt.entry && entry.id <= receipt.answer);
  if (!range.some((e) => e.id === receipt.answer && e.kind === 'pi.assistant')) return;
  const tools = [];
  let tokens = 0;
  for (const entry of range) {
    const m = entry.model?.[0];
    if (entry.kind === 'pi.tool-result' && !m?.isError && m?.toolName) tools.push(m.toolName);
    if (entry.kind === 'pi.assistant') tokens += Number(m?.usage?.totalTokens) || 0;
  }
  return { tools, tokens, message_id: receipt.answer };
}

async function taskRuns(state, task, session, load, signal) {
  const result = [];
  for (const run of task.runs || []) {
    signal.throwIfAborted();
    const legacy = !run.id && run === task.runs.at(-1) && verifiedTrial(task);
    if (run.noop || run.status !== 'delivered' || (!run.verified_at && !legacy)) continue;
    const placed = await receipt(state, session, task, run);
    const facts = placed?.answer && measured(await load(session), placed);
    if (!facts) continue;
    const types = (run.evidence?.outputs || [])
      .map((o) =>
        require('node:path')
          .extname(String(o.target || ''))
          .toLowerCase(),
      )
      .filter((ext) => /^\.[a-z0-9]{1,8}$/.test(ext));
    result.push({
      ...facts,
      types,
      id: run.id || task.id,
      session_id: session.id,
      verified_at: run.verified_at || run.at,
      status: run.status,
      trial: task.procedure_trial,
    });
  }
  return result;
}

async function revisions(links, known, sources, load, signal) {
  const updates = [];
  for (const link of links) {
    const previous = known.find((row) => row.key === link.key);
    if (previous?.status === 'pending') continue;
    const notes = [];
    for (const session of sources) {
      signal.throwIfAborted();
      if (session.updated_at < link.approved_at) continue;
      notes.push(...corrections(await load(session), link, session.id));
    }
    const old = new Set(previous?.corrections || []);
    const recent = notes.filter((n) => !old.has(n.id));
    if (recent.length < limits.corrections) continue;
    updates.push({
      item: {
        ...previous,
        corrections: notes.map((n) => n.id),
        last: Math.max(...recent.map((n) => n.at)),
        sessions: [...new Set([...previous.sessions, ...recent.map((n) => n.session_id)])],
      },
      notes: recent,
      link,
    });
  }
  return updates;
}

function proceduresFor(profile, learned = []) {
  const workflow = profile.workflow_template;
  if (!workflow) return learned;
  const { WORKFLOW_PREFIX, workflowProcedure } = require('./agent-workflow-template');
  const { receipt, text } = workflowProcedure(profile, WORKFLOW_PREFIX + profile.id, workflow.version);
  return [...learned, { ...receipt, steps: text, applied: [] }];
}

async function collect(state, profile, data, signal) {
  const map = await sessions();
  const sources = Object.values(map).filter((s) => eligible(s, profile.id));
  const cache = new Map();
  async function load(session) {
    if (!cache.has(session.id)) {
      const conv = await state.harness.conversation(session.conversationId, ctx());
      const entries = [];
      let cursor;
      do {
        signal.throwIfAborted();
        const page = await conv.entries({}, 500, cursor, ctx());
        entries.push(...page.items);
        cursor = page.next;
      } while (cursor);
      cache.set(session.id, entries.reverse());
    }
    return cache.get(session.id);
  }
  const doc = await state.harness.snapshot(state.TasksDoc, ctx());
  const runs = [];
  for (const task of Object.values(doc?.tasks || {})) {
    const session = map[task.target_session_id || task.session_id];
    if (!eligible(session, profile.id) || !eligible(map[task.session_id], profile.id)) continue;
    runs.push(...(await taskRuns(state, task, session, load, signal)));
  }
  const { skill_history: known = [], skill_links: links = [] } = data;
  const procedures = proceduresFor(profile, data.procedures);
  const updates = await revisions(links, known, sources, load, signal);
  const items = detect({ profile: profile.id, sessions: sources, procedures, runs, known });
  for (const item of items) {
    if (updates.some((u) => u.item.key === item.key)) continue;
    updates.push({ item, notes: [], link: links.find((l) => l.key === item.key) });
  }
  return updates.map(({ item, link, notes }) => {
    const matches = runs.filter((r) => item.runs.includes(r.id));
    const baseline = matches.length
      ? Math.round(matches.reduce((sum, r) => sum + r.tokens, 0) / matches.length)
      : link?.baseline;
    const procedure = procedures.find((p) => p.id === item.procedure);
    const { status, ...evidence } = item;
    return { evidence: { ...evidence, baseline }, link, procedure, quotes: [...matches.slice(-4), ...notes.slice(-4)] };
  });
}
module.exports = { collect };
