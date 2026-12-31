'use strict';

const runtime = require('../../electron/agent-runtime');
const makeBridge = require('./agent-broker-bridge');

async function open(responses) {
  const { MemoryStorage } = await import('@earendil-works/pi-durable');
  const { fauxProvider } = await import('@earendil-works/pi-ai');
  const { bridge, state } = makeBridge();
  await runtime.open({ storage: new MemoryStorage(), bridge, skipImport: true });
  const faux = fauxProvider();
  runtime._internal._providerOverrides.set('faux', faux.provider);
  faux.setResponses(responses);
  return { faux, state };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await sleep(60);
  }
  return false;
}

async function waitIdle(sessionId) {
  return waitFor(async () => !(await runtime.handlers.agent_turn_status({ session_id: sessionId })).running);
}

async function createSession() {
  const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
  return session;
}

module.exports = { open, createSession, waitFor, waitIdle };
