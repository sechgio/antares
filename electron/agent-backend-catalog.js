'use strict';

const { bridge } = require('./agent-shared');

let backendCatalog = null;

async function backendToolSpecs() {
  const reply = await bridge('agent_internal_tools', backendCatalog ? { revision: backendCatalog.revision } : {});
  if (reply.unchanged && backendCatalog && reply.revision === backendCatalog.revision) {
    return { ...reply, tools: backendCatalog.tools.map((tool) => ({ ...tool })) };
  }
  if (reply.unchanged) {
    backendCatalog = null;
    return backendToolSpecs();
  }
  backendCatalog = reply.revision
    ? { revision: reply.revision, tools: reply.tools.map((tool) => ({ ...tool })) }
    : null;
  return reply;
}

module.exports = { backendToolSpecs };
