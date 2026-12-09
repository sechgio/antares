const fs = require('node:fs');
const path = require('node:path');

const { assert, finish } = require('./helpers/harness');
const catalog = require('../shared/ipc-method-catalog');
const runtime = require('../electron/agent-runtime');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'electron', file), 'utf8');
const SWITCHES = {
  autoimg: ['autoimg-handlers.js', 'handleAutoimgCall'],
  ubicaciones: ['ubicaciones-handlers.js', 'handleUbicacionesCall'],
  spotify: ['spotify-handlers.js', 'handleSpotifyCall'],
  connections: ['connections-handlers.js', 'handleConnectionsCall'],
  session: ['supabase-session-handlers.js', 'handleSupabaseSessionCall'],
  dialog: ['dialog-handlers.js', 'handleDialogCall'],
};

function body(file, start, end = '\n}') {
  const source = read(file);
  const index = source.indexOf(start);
  const finish = index === -1 ? -1 : source.indexOf(end, index);
  if (finish === -1) throw new Error(`No se encontró ${start} en ${file}`);
  return source.slice(index, finish);
}

function matched(source, pattern) {
  return [...source.matchAll(pattern)].map((match) => match[1]);
}

function findRoutes() {
  const routes = new Map();
  for (const [bucket, [file, fn]] of Object.entries(SWITCHES)) {
    const handler = body(file, `function ${fn}(`);
    const branches = matched(handler, /\b(?:case |method === )'([^']+)'/g);
    const extra = handler.match(/if \(\[([^\]]+)\]\.includes\(method\)\)/)?.[1] ?? '';
    routes.set(bucket, new Set([...branches, ...matched(extra, /'([^']+)'/g)]));
  }
  const agent = 'agent-handlers.js';
  const agentSpecialCases = matched(body(agent, 'function handleAgentCall('), /if \(method === '([^']+)'\) \{/g);
  const windowActions = matched(body(agent, 'const windowActions = {'), /^  (agent_\w+):/gm);
  routes.set('agent', new Set([...Object.keys(runtime.handlers), ...agentSpecialCases, ...windowActions]));
  routes.set(
    'supabase_admin',
    new Set(
      matched(body('supabase-admin-handlers.js', 'function handleSupabaseAdminCall('), /if \(method !== '([^']+)'\)/g),
    ),
  );
  return routes;
}

function findDifferences(expected, actual) {
  return {
    missing: [...expected].filter((method) => !actual.has(method)),
    extra: [...actual].filter((method) => !expected.has(method)),
  };
}

function main() {
  const routes = findRoutes();
  const byBucket = new Map();
  for (const method of Object.keys(catalog.METHODS)) {
    const bucket = catalog.nativeDispatchFor(method);
    if (!bucket) continue;
    if (!byBucket.has(bucket)) byBucket.set(bucket, new Set());
    byBucket.get(bucket).add(method);
  }
  const registered = new Set(matched(body('ipc-router.js', 'const _NATIVE_CALLS = {'), /^  (\w+):/gm));
  const buckets = findDifferences(new Set(byBucket.keys()), registered);
  assert(!buckets.missing.length && !buckets.extra.length, 'El router registra exactamente los buckets nativos');
  assert(
    catalog.PUBLIC_METHOD_NAMES.has('connections_mail_enable'),
    'El método público de activación de correo se conserva',
  );

  for (const bucket of new Set([...byBucket.keys(), ...routes.keys()])) {
    assert(routes.has(bucket), `El grupo ${bucket} tiene una comprobación de implementación`);
    const expected = byBucket.get(bucket) ?? new Set();
    const actual = routes.get(bucket) ?? new Set();
    const { missing, extra } = findDifferences(expected, actual);
    assert(!missing.length && !extra.length, `${bucket}: faltan [${missing}], sobran [${extra}]`);
  }

  for (const bucket of ['agent', 'supabase_admin']) {
    const fixture = new Set([...byBucket.get(bucket), 'fixture_missing_native_method']);
    const { missing } = findDifferences(fixture, routes.get(bucket));
    assert(missing.join() === 'fixture_missing_native_method', `La prueba detecta un método sin handler en ${bucket}`);
  }
  const obsolete = findDifferences(new Set(['present']), new Set(['present', 'obsolete']));
  assert(obsolete.extra.join() === 'obsolete', 'La prueba detecta branches no registradas');
  finish();
}

main();
