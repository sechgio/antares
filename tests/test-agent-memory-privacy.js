'use strict';

const assert = require('node:assert/strict');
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

console.log('agent memory privacy contracts ok');
