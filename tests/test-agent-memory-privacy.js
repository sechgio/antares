'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { memoryRedactor, redactMemoryMessages } = require('../electron/agent-memory-context');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const runtime = read('electron/agent-runtime.js');
const tasks = [
  'agent-tasks',
  'agent-events-fire',
  'agent-plan',
  'agent-task-utils',
  'agent-memory-jobs',
  'agent-delegation',
  'agent-delegation-tools',
  'agent-delegation-lookup',
  'agent-delegation-delivery',
  'agent-schedule-tools',
  'agent-schedule-runner',
].map((name) => read(`electron/${name}.js`)).join('\n');
const rooms = read('electron/agent-rooms.js');
const compaction = read('electron/agent-compaction.js');
const catalog = JSON.parse(read('shared/ipc-method-catalog.json'));

assert.match(runtime, /private_memory: !session\.delegation/);
assert.match(runtime, /incognito: session\.incognito === true/);
assert.match(runtime, /if \(profile\?\.memory_scope !== 'none' && !session\.incognito && !session\.delegation\)/);
assert.match(runtime, /if \(session\.incognito === true \|\| session\.delegation\) return;/);
assert.doesNotMatch(tasks, /memoryContext\(child, child\.delegation\.content\)/);
assert.match(tasks, /!tool\.name\.startsWith\('memory_'\)/);
assert.doesNotMatch(rooms, /memoryContext/);
assert.match(compaction, /session\.incognito === true/);
assert.match(compaction, /session\.delegation/);

assert.equal(typeof catalog.methods.agent_session_incognito_set, 'object');
assert.equal(typeof catalog.methods.agent_memory_explain, 'object');
const consulted = catalog.methods.agent_memory_consulted;
assert.equal(consulted.handler, 'native:agent');
assert.equal(consulted.validateNativeInput, true);
assert.equal(consulted.inputSchema.additionalProperties, false);
assert.deepEqual(Object.keys(consulted.inputSchema.properties).sort(), ['edit', 'message_id', 'session_id']);
assert.equal(catalog.methods.agent_internal_memory_consulted.internal, true);
assert.match(JSON.stringify(catalog.methods.agent_internal_memory_context.inputSchema.properties), /private_memory/);
assert.match(JSON.stringify(catalog.methods.agent_internal_memory_context.inputSchema.properties), /incognito/);

const fingerprint = (key) => `${key.split(' ').length}:${createHash('sha256').update(key).digest('hex')}`;
const redact = memoryRedactor(['obra', 'obra norte', 'x01 1'].map(fingerprint));
const hidden = '[recuerdo no disponible]';
const text = '🧱 Óbra—NORTE, obra sur X01-1. Obra norte';
const expected = `🧱 ${hidden}, ${hidden} sur ${hidden}. ${hidden}`;
assert.equal(redact(text), expected);
assert.equal(redact('X01-2'), 'X01-2');
assert.equal(redact('X01-1 '.repeat(2000)), `${hidden} `.repeat(2000));
assert.equal(memoryRedactor([])(text), text);
const past = { role: 'assistant', content: [{ type: 'toolCall', arguments: { nested: [text] } }] };
const current = { role: 'user', content: text };
const cleaned = redactMemoryMessages([past, current], redact, 1);
assert.equal(cleaned[0].content[0].arguments.nested[0], expected);
assert.equal(cleaned[1], current);
assert.equal(past.content[0].arguments.nested[0], text);

const { shared } = require('../electron/agent-shared');
const dataDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'antares-versions-'));
const data = require('./helpers/harness').redirectUserData(dataDir);
const { memoryContext } = require('../electron/agent-runtime');
const crypto = require('node:crypto');
const originalHash = crypto.hash;
const originalDeps = shared.deps;
const originalTools = shared.toolSpecs;
let hashes = 0;
try {
  const tool = { name: 'probe', description: 'Leer', inputSchema: { type: 'object' } };
  shared.toolSpecs = new Map([[tool.name, tool]]);
  shared.deps = { bridge: (_, params) => params.tools };
  crypto.hash = (...args) => {
    hashes++;
    return originalHash(...args);
  };
  const versions = () => memoryContext({ id: 'probe' }, 'prueba');
  const [first] = versions();
  const expectedVersion = originalHash('sha256', JSON.stringify({
    description: 'Leer', inputSchema: { type: 'object' }, gated: false,
  })).slice(0, 16);
  assert.equal(first.version, expectedVersion);
  assert.deepEqual(versions(), [first]);
  assert.equal(hashes, 1);
  tool.inputSchema.type = 'string';
  const [changed] = versions();
  assert.notEqual(changed.version, first.version);
  tool.gated = true;
  assert.notEqual(versions()[0].version, changed.version);
  shared.toolSpecs.clear();
  assert.deepEqual(versions(), []);
  shared.toolSpecs.set(tool.name, { ...tool, gated: false, inputSchema: { type: 'object' } });
  assert.deepEqual(versions(), [first]);
  assert.equal(hashes, 4);
} finally {
  crypto.hash = originalHash;
  shared.deps = originalDeps;
  shared.toolSpecs = originalTools;
  data.restore();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
console.log('agent memory privacy contracts ok');
