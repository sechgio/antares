'use strict';

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { existsSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const load = (file) => require(path.join(root, 'electron', file));
const { shared } = load('agent-shared');
const profile = { id: 'bot-0', memory_scope: 'own' };
load('agent-tool-registry').sessionProfile = async () => profile;
const runtime = load('agent-runtime');
const { prepareTurnRequest } = load('agent-memory-context');
const venv = process.env.VIRTUAL_ENV || path.join(root, '.venv');
const localPython =
  process.platform === 'win32' ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python');
const python = process.env.ANTARES_BENCH_PYTHON || (existsSync(localPython) ? localPython : 'python');
const backend = spawn(
  python,
  [
    '-u',
    '-c',
    String.raw`
import json, os, sys, tempfile
from pathlib import Path
from time import perf_counter

with tempfile.TemporaryDirectory() as directory:
    folder = Path(directory)
    os.environ.update(LOCALAPPDATA=directory, XDG_DATA_HOME=directory, HOME=directory)
    from backend.core.agent.memory import MemoryStore
    from backend.handlers import agent_internal
    store = MemoryStore(folder)
    for project in range(24):
        session = f"project-{project}"
        store.context(session, "", {}, profile_id=f"bot-{project % 4}")
        for index in range(6):
            store.remember(session, {
                "kind": "fact", "title": f"Obra{project:02} Dato{index}",
                "content": f"Material ficticio X{project:02}-{index} para el informe mensual",
            })
    store.close()
    store = MemoryStore(folder)
    agent_internal._memory = lambda: store
    for line in sys.stdin:
        method, params = json.loads(line)
        reads = 0
        def trace(sql):
            global reads
            reads += sql.lstrip().upper().startswith("SELECT ")
        connect = store._index._connect
        def traced_connect():
            conn = connect()
            if conn is not None:
                conn.set_trace_callback(trace)
            return conn
        start = perf_counter()
        if method == "cold":
            store.close()
            store = MemoryStore(folder)
            result = {}
        else:
            store._index._connect = traced_connect
            result = agent_internal.HANDLERS[method](params)
            store._index._connect = connect
        print(json.dumps([result, (perf_counter() - start) * 1000, reads]))
    store.close()
`,
  ],
  { cwd: root, env: { ...process.env, ANTARES_MEMORY_EMBEDDINGS: '0' }, stdio: ['pipe', 'pipe', 'inherit'] },
);
const backendExit = new Promise((resolve) => backend.once('close', resolve));
const replies = createInterface({ input: backend.stdout })[Symbol.asyncIterator]();
let samples;

async function call(method, params) {
  backend.stdin.write(`${JSON.stringify([method, params])}\n`);
  const { value, done } = await replies.next();
  if (done) throw new Error('El backend de Python terminó sin responder al benchmark');
  const [result, ms, reads] = JSON.parse(value);
  if (samples) {
    samples.recovery += ms;
    samples.sqlReads += reads;
    if (method !== 'cold') samples.bridgeReads++;
  }
  return result;
}

shared.deps = { bridge: call };
shared.state = { profilesCache: {} };
runtime.memoryContext = (session, text, activeProfile) =>
  call('agent_internal_memory_context', {
    session_id: session.id,
    text,
    profile_id: activeProfile.id,
    memory_scope: activeProfile.memory_scope,
  });

function percentile(values, quantile) {
  return +values.sort((a, b) => a - b)[Math.ceil(values.length * quantile) - 1].toFixed(3);
}

async function main() {
  await once(backend, 'spawn');
  const { estimateTextTokens } = await import('@earendil-works/pi-ai/utils/estimate');
  const session = { id: 'bench', conversationId: 'bench', profile };
  const history = Array.from({ length: 12 }, (_, index) => ({
    role: 'assistant',
    content: [{ type: 'text', text: `Informe ${index}: ${'avance de obra en el sector norte '.repeat(80)} X01-1` }],
  }));
  for (const mode of ['cold', 'warm', 'round', 'broad', 'history', 'history-round', 'empty', 'no-candidates', 'none']) {
    const results = [];
    profile.memory_scope = mode === 'none' ? 'none' : 'own';
    profile.id = mode === 'no-candidates' ? 'bot-without-memories' : 'bot-0';
    for (let run = 0; run < 30; run++) {
      shared.turnRuns.set(session.conversationId, run + 1);
      const text = mode === 'empty' ? 'Zyzzyva' : mode === 'broad' ? 'informe mensual' : `Obra${String((run % 6) * 4).padStart(2, '0')} Dato1`;
      const messages = [...(mode.startsWith('history') ? history : []), { role: 'user', content: text }];
      if (mode.endsWith('round')) await prepareTurnRequest(messages, session, profile);
      samples = { recovery: 0, sqlReads: 0, bridgeReads: 0 };
      const start = performance.now();
      if (mode === 'cold') await call('cold', {});
      const prepared = await prepareTurnRequest(messages, session, profile);
      const preparation = performance.now() - start;
      if (mode.startsWith('history') && prepared.messages.slice(0, -1).some((m) => m.content[0].text.includes('X01-1')))
        throw new Error('Se filtró un código de otro perfil');
      const context = prepared.messages.at(-1).content;
      const note = Array.isArray(context)
        ? context
            .slice(1)
            .map(({ text }) => text)
            .join('\n')
        : '';
      results.push({ ...samples, preparation, tokens: note ? estimateTextTokens(note) : 0 });
      samples = undefined;
    }
    const summary = { mode };
    for (const key of ['recovery', 'preparation', 'tokens', 'sqlReads', 'bridgeReads']) {
      const values = results.map((sample) => sample[key]);
      summary[key] = [percentile(values, 0.5), percentile(values, 0.95)];
    }
    console.log(JSON.stringify(summary));
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    backend.stdin.end();
    const code = await backendExit;
    if (code !== 0) process.exitCode = 1;
  });
