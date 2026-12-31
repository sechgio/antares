'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtime = require('../electron/agent-runtime');

async function main() {
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const { shared } = require('../electron/agent-shared');
  const agentLoop = require('../electron/agent-loop');
  const tasks = require('../electron/agent-tasks');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-tool-revision-'));
  const previousHome = process.env.AGENTS_HOME;
  process.env.AGENTS_HOME = dir;
  const requests = [];
  let catalog = { revision: 'rev-1', tools: [{ name: 'flows_list', kind: 'backend', gated: false }] };
  const bridge = async (method, params) => {
    if (method === 'agent_internal_tools') {
      requests.push(params);
      if (params.revision === catalog.revision)
        return { unchanged: true, revision: catalog.revision, credential_redaction: true };
      return {
        tools: catalog.tools.map((tool) => ({ ...tool, inputSchema: { type: 'object', properties: {} } })),
        revision: catalog.revision,
        credential_redaction: true,
      };
    }
    if (method === 'agent_internal_approvals_pending') return { approvals: [] };
    if (method === 'agent_internal_activity') return { attention: {} };
    return {};
  };
  await runtime.open({
    dir,
    storage: await openNodeSqliteStorage(path.join(dir, 'agent.sqlite')),
    bridge,
    skipImport: true,
  });
  try {
    await tasks.stop();
    requests.length = 0;
    await agentLoop.refreshTools();
    await agentLoop.refreshTools();
    assert.deepEqual(
      requests.map((params) => params.revision),
      ['rev-1', 'rev-1'],
      'Electron envía la revisión que ya tiene',
    );
    assert.ok(shared.toolSpecs.has('flows_list'), 'una respuesta sin cambios conserva el catálogo anterior');
    shared.toolSpecs.get('flows_list').description = 'mutada';
    await agentLoop.refreshTools();
    assert.notEqual(
      shared.toolSpecs.get('flows_list').description,
      'mutada',
      'la caché no comparte objetos con el registro',
    );

    requests.length = 0;
    await Promise.all([agentLoop.refreshTools(), agentLoop.refreshTools()]);
    assert.deepEqual(requests, [{ revision: 'rev-1' }], 'las consultas concurrentes comparten una validación');

    catalog = { revision: 'rev-2', tools: [{ name: 'db_export', kind: 'backend', gated: true }] };
    await agentLoop.refreshTools();
    assert.ok(
      shared.toolSpecs.has('db_export') && !shared.toolSpecs.has('flows_list'),
      'una revisión nueva reemplaza el catálogo',
    );

    console.log(
      '[PASS] catálogo de herramientas: reutiliza la lista sin cambios y la reemplaza al cambiar de revisión.',
    );
  } finally {
    await tasks.stop();
    await runtime.shutdown();
    if (previousHome === undefined) delete process.env.AGENTS_HOME;
    else process.env.AGENTS_HOME = previousHome;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
