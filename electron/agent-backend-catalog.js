'use strict';

const { shared } = require('./agent-shared');

const catalogs = new WeakMap();

async function readCatalog(deps, catalog) {
  const revision = catalog.current?.revision;
  let reply = await deps.bridge('agent_internal_tools', revision ? { revision } : {});
  if (reply.unchanged && revision && reply.revision === revision)
    return { ...reply, tools: catalog.current.tools };
  if (reply.unchanged) {
    catalog.current = null;
    reply = await deps.bridge('agent_internal_tools', {});
    if (reply.unchanged) throw new Error('El backend no devolvió el catálogo de herramientas');
  }
  catalog.current = reply.revision ? reply : null;
  return reply;
}

async function backendToolSpecs() {
  const { deps } = shared;
  let catalog = catalogs.get(deps);
  if (!catalog) {
    catalog = {};
    catalogs.set(deps, catalog);
  }
  catalog.pending ??= readCatalog(deps, catalog).finally(() => { catalog.pending = null; });
  const reply = await catalog.pending;
  return { ...reply, tools: reply.tools.map((tool) => ({ ...tool })) };
}

module.exports = { backendToolSpecs };
