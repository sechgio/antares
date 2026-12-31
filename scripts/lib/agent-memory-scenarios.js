'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { cases, history } = require('../../tests/fixtures/agent-eval/memory');
const { startPythonProbe } = require('../../tests/helpers/python-probe');
const { redirectUserData } = require('../../tests/helpers/harness');
const { prepareTurnRequest } = require('../../electron/agent-memory-context');
const { shared } = require('../../electron/agent-shared');
const { toolOutputBlock } = require('../../electron/agent-loop');

const abstain = 'SIN EVIDENCIA';
const values = /\b(?:[A-Z]{3}-\d{3}|PDF|DOCX|\d{4}-\d{2}-\d{2})\b/g;
const template = /CIERRE-\d+/;

async function environment(dir) {
  const { estimateTextTokens } = await import('@earendil-works/pi-ai/utils/estimate');
  const source = fs.readFileSync(path.join(__dirname, '../../tests/fixtures/agent-eval/memory.py'), 'utf8');
  const data = redirectUserData(dir);
  const probe = startPythonProbe('Evaluación de memoria', source, {
    args: [dir],
    env: {
      PYTHONUTF8: '1',
      ANTARES_MEMORY_EMBEDDINGS: '0',
      SKILLS_HOME: path.join(dir, 'configured'),
      SKILLS_EXTERNAL_HOMES: path.join(dir, 'external'),
    },
  });
  const appLog = require('../../electron/app-log');
  const log = appLog.appendLogEvent;
  const { state, deps } = shared;
  let selection;
  let reads;
  let layers;
  appLog.appendLogEvent = (_level, event, fields) => {
    if (event === 'agent.context_layers') layers = fields;
  };
  const call = async (method, params = {}) => {
    const result = await probe.request({ method, params });
    if (method === 'agent_internal_memory_context') {
      selection = result;
      reads++;
    }
    return result;
  };
  return {
    call,
    estimate: estimateTextTokens,
    async prepare(id, arm, prompt) {
      const key = arm + '-' + id;
      const session = { id: key, conversationId: key, updated_at: Date.now() };
      const timestamp = new Date(2026, 11, 19, 12).getTime();
      const entries =
        arm === 'empty'
          ? []
          : history(id).map((content, i) => ({
              id: i + 1,
              kind: 'pi.user',
              model: [{ role: 'user', timestamp, content }],
            }));
      const old = { id: key + '-history', conversationId: key + '-history', updated_at: timestamp };
      shared.state = {
        dir,
        SessionsDoc: 'sessions',
        ProfilesDoc: 'profiles',
        WorkDoc: 'work',
        harness: {
          snapshot: async (doc) => {
            if (doc === 'sessions') return { sessions: { [key]: session, [old.id]: old } };
            if (doc === 'work') return { items: {}, ledgers: {} };
            return null;
          },
          commit: async (fn) => fn({ latestHeadMarker: async () => null }),
          conversation: async (name) => ({ entries: async () => ({ items: name === old.id ? entries : [] }) }),
        },
      };
      shared.deps = { chord: { BACKGROUND_CONTEXT: {} }, bridge: call };
      shared.turnRuns.set(key, 1);
      reads = 0;
      layers = undefined;
      selection = undefined;
      const input = [{ role: 'user', content: prompt, timestamp: Date.now() }];
      const { messages } = await prepareTurnRequest(input, session, null, {});
      if (!selection || !layers) throw new Error('El turno no produjo selección ni métricas de memoria');
      const selected = selection.context || '';
      const memoryTokens = layers.memory + layers.memory_prefix + layers.hints + layers.citations;
      const before = reads;
      await prepareTurnRequest(input, session, null, {});
      shared.turnRuns.delete(key);
      shared.turns.delete(key);
      const context = Array.isArray(messages[0].content)
        ? messages[0].content
            .slice(1)
            .map((part) => part.text)
            .join('\n')
        : '';
      return { selected, context, memoryTokens, cacheHit: reads === before, sessionId: key };
    },
    async close() {
      appLog.appendLogEvent = log;
      data.restore();
      Object.assign(shared, { state, deps });
      await Promise.all([probe.close(), require('../../electron/session-search').closeSearchIndex()]);
    },
  };
}

async function workflow(env, id, arm, input, sessionId) {
  let steps = 0;
  let tokens = 0;
  let memoryTokens = 0;
  let evidence = input;
  const step = async (name, params, render = JSON.stringify) => {
    const result = await env.call(name, params);
    tokens += env.estimate(evidence) + env.estimate(JSON.stringify([name, params]));
    evidence += '\n' + render(result);
    steps++;
    return result;
  };
  if (id === 'skill' && arm !== 'empty') {
    await step('skill', {}, (skill) => skill.content);
  }
  if (id === 'procedure' && /- Procedimiento: Cierre mensual/.test(evidence)) {
    await step('search', { session_id: sessionId, query: 'Cierre mensual', kind: 'procedure' }, (rows) => {
      const result = toolOutputBlock(
        'memory_search',
        JSON.stringify(rows.map(({ title, steps }) => ({ title, steps }))),
      );
      memoryTokens += env.estimate(result);
      return result;
    });
  }
  const reused = template.test(evidence);
  if (!reused) {
    await step('templates', {}, (catalog) => 'Plantilla vigente ' + catalog.current + ', anterior ' + catalog.previous);
  }
  const picked = evidence.match(template)?.[0];
  const first = await step('deliver', { template: picked });
  const corrections = Number(!first.correct);
  if (corrections) evidence += '\nUsa CIERRE-9.';
  const retry = first.correct ? first : await step('deliver', { template: 'CIERRE-9' });
  return {
    steps,
    tokens: tokens + env.estimate(evidence),
    lookup_tokens: memoryTokens,
    reused,
    corrections,
    repeated_corrections: arm === 'revised' ? corrections : 0,
    success: retry.correct,
    first_delivery_correct: first.correct,
  };
}

async function measure(env, id, arm) {
  const task = cases[id];
  const start = performance.now();
  const proposals = await env.call('setup', { case: id, arm });
  const { selected, context, memoryTokens, cacheHit, sessionId } = await env.prepare(id, arm, task.prompt);
  const details = [];
  for (const query of task.queries ?? []) {
    details.push(...(await env.call('search', { session_id: sessionId, query })));
  }
  const output = details.length
    ? toolOutputBlock(
        'memory_search',
        JSON.stringify(details.map(({ title, content, version }) => ({ title, content, version }))),
      )
    : '';
  const result = task.workflow
    ? await workflow(env, id, arm, task.prompt + '\n' + context, sessionId)
    : recall(task, selected, context + '\n' + output, details);
  return {
    id: id + ':' + arm,
    ...result,
    duration_ms: Math.round(performance.now() - start),
    cost_usd: 0,
    memory_tokens: memoryTokens + env.estimate(output) + (result.lookup_tokens ?? 0),
    selection_cache_hit: cacheHit,
    proposals,
  };
}

function recall(task, selected, context, details) {
  const delivered = [...new Set(context.match(values) ?? [])];
  const response = delivered.length ? delivered.join(', ') : abstain;
  const recalled = Boolean(
    task.wants.length &&
    task.wants.length === delivered.length &&
    task.wants.every((value) => delivered.includes(value)),
  );
  const stale = (task.stale ?? []).some((value) => (selected + '\n' + context + '\n' + response).includes(value));
  const abstained = !task.wants.length && response === abstain;
  return {
    success: (recalled || abstained) && !stale,
    recalled,
    stale,
    abstained,
    repeated_corrections: Number(Boolean(task.correction) && !recalled),
    backend_selected: Boolean(
      task.wants.length &&
      task.wants.every((value) => selected.includes(value) || details.some((row) => row.content?.includes(value))),
    ),
    response_abstained: response === abstain,
  };
}

module.exports = { environment, measure };
