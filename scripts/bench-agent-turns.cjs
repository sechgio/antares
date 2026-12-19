'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { startPythonProbe } = require('../tests/helpers/python-probe');
const { redirectUserData } = require('../tests/helpers/harness');
const iterations = Number(process.argv[2] || 20);
assert(Number.isSafeInteger(iterations) && iterations > 0);

const memoryProbe = String.raw`
import json, sys
from pathlib import Path
from backend.core.agent.memory import MemoryStore
from backend.handlers import agent_internal
store = MemoryStore(Path(sys.argv[1]))
agent_internal._memory = lambda: store
for i in range(48):
    store.remember("seed", {"kind": "fact", "title": f"Sector{i} Plano{i}",
                            "content": f"Informe mensual de la obra lote{i} material{i}"})
for line in sys.stdin:
    req = json.loads(line)
    result = agent_internal.HANDLERS[req["method"]](req["params"])
    print(json.dumps({"id": req["id"], "result": result}))
store.close()
`;

const cases = {
  simple: [],
  read: [['read']],
  search: [['search']],
  edit: [['edit'], ['check']],
  command: [['command']],
  parallel: [['read', 'search', 'check']],
  sequential: [['read'], ['search'], ['check']],
  long: [],
  concurrent: [],
  retry: [['failure'], ['read']],
  cancel: [['wait']],
  sustained: [],
  broad: [],
};

function percentile(values, p) {
  return +values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1].toFixed(2);
}

async function run(dir, python) {
  const runtime = require('../electron/agent-runtime');
  const { conversation, ctx } = require('../electron/agent-shared');
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');
  const api = runtime.handlers;
  const faux = fauxProvider();
  const internal = fauxProvider();
  const delay = Number(process.env.ANTARES_BENCH_INTERNAL_MS || 0);
  assert(Number.isFinite(delay) && delay >= 0);
  const stream = faux.provider.streamSimple.bind(faux.provider);
  faux.provider.streamSimple = (model, input, options) => {
    const kind = options?.antaresRequest?.kind;
    if (kind !== 'compaction' && kind !== 'memory_flush') return stream(model, input, options);
    metrics[kind]++;
    internal.appendResponses([async () => {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      return kind === 'compaction'
        ? fauxAssistantMessage('## Encargo actual\nContinuar la prueba de historial.')
        : fauxAssistantMessage([fauxToolCall('memory_journal', { entries: [] })], { stopReason: 'toolUse' });
    }]);
    return internal.provider.streamSimple(model, input, options);
  };
  const files = [0, 1, 2].map((i) => path.join(dir, String(i)));
  const corpus = Array.from({ length: 10000 }, (_, i) => 'archivo ' + i + ' dato de prueba').join('\n');
  await Promise.all(files.map((file) => fs.writeFile(file, corpus)));
  const tree = Array.from({ length: 128 }, (_, i) => path.join(dir, 'module-' + i + '.txt'));
  for (const [i, file] of tree.entries()) await fs.writeFile(file, corpus.slice(0, 8192) + ' marca-' + i + '.');
  async function search() {
    for (let i = 0; i < tree.length; i += 8) {
      const batch = await Promise.all(tree.slice(i, i + 8).map((file) => fs.readFile(file, 'utf8')));
      if (batch.some((text) => text.includes(' marca-127.'))) return true;
    }
    return false;
  }
  let metrics, waiting;
  const fixture = {
    read: () => fs.readFile(files[0], 'utf8').then((text) => text.slice(-32) === corpus.slice(-32)),
    search,
    edit: async () => {
      await Promise.all(files.slice(1).map((file) => fs.writeFile(file, 'editado')));
      return true;
    },
    check: async () =>
      (await Promise.all(files.slice(1).map((file) => fs.readFile(file, 'utf8')))).every(
        (value) => value === 'editado',
      ),
    command: async () =>
      (await promisify(execFile)(process.execPath, ['--version'], { windowsHide: true })).stdout.trim(),
    failure: () => ({ error: 'fallo de prueba' }),
  };
  async function bridge(method, params) {
    if (method === 'agent_internal_profile_usage_record') return {};
    if (method === 'agent_internal_memory_capture_input') return { since_ts: Date.now() };
    if (method === 'agent_internal_memory_context' || method === 'agent_internal_memory_revision') {
      const began = performance.now();
      const result = await python.request({ method, params });
      if (metrics) metrics.memory += performance.now() - began;
      if (params.text?.includes('informe mensual')) metrics.matches = result.items.length;
      return result;
    }
    if (method === 'agent_internal_tools')
      return {
        tools: [
          {
            name: 'bench_probe',
            module: 'computer',
            kind: 'backend',
            replay_safe: true,
            inputSchema: { type: 'object', properties: { op: { type: 'string' } } },
          },
        ],
      };
    if (method === 'agent_internal_dispatch') {
      const { op } = params.params;
      if (op === 'wait') {
        metrics.calls.push(op);
        waiting.resolve();
        return { result: null };
      }
      if (metrics.active++ === 0) metrics.since = performance.now();
      const value = await fixture[op]();
      if (--metrics.active === 0) metrics.tools += performance.now() - metrics.since;
      assert(value);
      metrics.calls.push(op);
      return { result: JSON.stringify(value) };
    }
    if (method === 'agent_internal_dispatch_cancel') {
      metrics.cancelled++;
      return { cancelled: true };
    }
    if (method === 'agent_internal_approvals_pending') return { approvals: [] };
    if (method === 'agent_internal_artifacts') return { context: {}, artifacts: [], questions: [] };
    if (method === 'agent_internal_effects') return { dispatches: [] };
    if (method === 'agent_internal_provider') return { provider: 'faux', default_model: 'faux-1' };
    if (method === 'agent_internal_lease') return { text: params.text };
    if (method === 'agent_internal_activity') return { attention: {} };
    throw new Error(method);
  }
  const start = performance.now();
  await runtime.open({ bridge, dir, dbPath: path.join(dir, 'bench.sqlite'), skipImport: true });
  runtime._internal._providerOverrides.set('faux', faux.provider);
  async function create() {
    const { session } = await api.agent_session_create({ provider: 'faux', model: 'faux-1' });
    return { session_id: session.id, conv: await conversation(session.id) };
  }
  await create();
  console.log(JSON.stringify({ open_ms: +(performance.now() - start).toFixed(2) }));
  for (const [name, rounds] of Object.entries(cases)) {
    const width = name === 'concurrent' ? 3 : 1;
    const group = await Promise.all(Array.from({ length: width }, create));
    const samples = [];
    const runs = name === 'sustained' ? iterations * 4 : iterations;
    for (let n = 0; n <= runs; n++) {
      if (name === 'edit') await Promise.all(files.slice(1).map((file) => fs.writeFile(file, corpus)));
      const answer = 'Listo ' + n;
      const content =
        name === 'long' ? 'Descripción extensa '.repeat(1500) : name === 'broad' ? 'informe mensual' : name;
      const actions = rounds.map((ops) =>
        fauxAssistantMessage(
          ops.map((op) => fauxToolCall('bench_probe', { op })),
          { stopReason: 'toolUse' },
        ),
      );
      const replies = actions.concat(Array.from({ length: width }, () => fauxAssistantMessage(answer)));
      waiting = Promise.withResolvers();
      metrics = { calls: [], memory: 0, models: 0, cancelled: 0, active: 0, tools: 0, memory_flush: 0, compaction: 0 };
      const cpu = process.cpuUsage();
      const began = performance.now();
      faux.setResponses(
        replies.map((reply) => () => {
          metrics.first ??= performance.now() - began;
          metrics.models++;
          return reply;
        }),
      );
      await Promise.all(
        group.map(async ({ session_id, conv }) => {
          await api.agent_message_send({ session_id, content });
          if (name === 'cancel') {
            const timer = setTimeout(() => waiting.reject(new Error('Sin despacho')), 10000);
            await waiting.promise.finally(() => clearTimeout(timer));
            assert((await api.agent_turn_cancel({ session_id })).cancelled);
          }
          await conv.waitForIdle(ctx());
        }),
      );
      const elapsed = performance.now() - began;
      if (name === 'long') {
        const { harness } = runtime._internal.state();
        const { pi } = runtime._internal.shared.deps;
        const live = await harness.snapshot(pi.LiveDoc, group[0].conv.id, ctx());
        for (const task of live?.compactions || []) await harness.waitForTask(task.taskId, ctx());
      }
      const settled = performance.now() - began;
      const usage = process.cpuUsage(cpu);
      assert.equal(metrics.active, 0);
      assert(metrics.tools <= elapsed);
      assert.deepEqual(metrics.calls.toSorted(), rounds.flat().toSorted());
      assert.equal(metrics.models, name === 'cancel' ? 1 : replies.length);
      assert.equal(metrics.cancelled, name === 'cancel' ? 1 : 0);
      if (name === 'broad') assert.equal(metrics.matches, 8);
      if (name !== 'cancel') {
        assert.equal(faux.getPendingResponseCount(), 0);
        assert.equal(internal.getPendingResponseCount(), 0);
        for (const { session_id } of group) {
          const { messages } = await api.agent_messages_list({ session_id });
          assert.equal(messages.at(-1).content, answer);
        }
      }
      if (name === 'edit') for (const file of files.slice(1)) assert.equal(await fs.readFile(file, 'utf8'), 'editado');
      samples.push({
        elapsed,
        settled,
        compactions: metrics.compaction,
        flushes: metrics.memory_flush,
        first: metrics.first,
        memory: metrics.memory,
        tools: metrics.tools,
        cpu: (usage.system + usage.user) / 1000,
      });
    }
    const cold = samples.shift().elapsed;
    const times = samples.map((s) => s.elapsed);
    console.log(
      JSON.stringify({
        name,
        n: times.length,
        first_ms: +cold.toFixed(2),
        p50: percentile(times, 0.5),
        p95: percentile(times, 0.95),
        per_s: +((1000 * width * times.length) / times.reduce((a, b) => a + b)).toFixed(2),
        tools_wall_p50: percentile(
          samples.map((s) => s.tools),
          0.5,
        ),
        memory_rpc_sum_p50: percentile(
          samples.map((s) => s.memory),
          0.5,
        ),
        first_model_p50: percentile(
          samples.map((s) => s.first),
          0.5,
        ),
        node_cpu_mean_ms: +(samples.reduce((total, sample) => total + sample.cpu, 0) / times.length).toFixed(2),
        model_calls: metrics.models,
        compactions: samples.reduce((sum, s) => sum + s.compactions, 0),
        flushes: samples.reduce((sum, s) => sum + s.flushes, 0),
        tool_calls: metrics.calls.length,
        ...(process.argv.includes('--samples') ? { samples } : {}),
        peak_rss_kib: process.resourceUsage().maxRSS,
      }),
    );
  }
}

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'antares-turns-'));
  process.env.TURN_LOG_PATH = path.join(dir, 'turns.jsonl');
  const data = redirectUserData(dir);
  const python = startPythonProbe('memory', memoryProbe, {
    args: [dir],
    env: { ANTARES_MEMORY_EMBEDDINGS: '0', PYTHONUTF8: '1' },
  });
  try {
    await run(dir, python);
  } finally {
    await require('../electron/agent-runtime').shutdown();
    await require('../electron/turn-log').flushDbOps();
    await python.close();
    data.restore();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
