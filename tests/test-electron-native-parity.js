const fs = require('fs');
const path = require('path');

const { assert, finish } = require('./helpers/harness');

const ROOT = path.join(__dirname, '..');
const catalog = require('../shared/ipc-method-catalog.json').methods;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const SWITCH_HANDLERS = {
  autoimg: 'electron/autoimg-handlers.js',
  ubicaciones: 'electron/ubicaciones-handlers.js',
  spotify: 'electron/spotify-handlers.js',
  connections: 'electron/connections-handlers.js',
  session: 'electron/supabase-session-handlers.js',
};

function unserviced(methods, source, extra = []) {
  const branches = new Set([
    ...[...source.matchAll(/case '([^']+)':/g)].map((m) => m[1]),
    ...[...source.matchAll(/method === '([^']+)'/g)].map((m) => m[1]),
    ...extra,
  ]);
  return methods.filter((method) => !branches.has(method));
}

function main() {
  console.log('Testing native-method dispatch coverage...\n');
  const byBucket = new Map();
  for (const [method, entry] of Object.entries(catalog)) {
    if (!entry.handler.startsWith('native:')) continue;
    const bucket = entry.handler.slice('native:'.length);
    byBucket.set(bucket, [...(byBucket.get(bucket) || []), method]);
  }

  const router = read('electron/ipc-router.js');
  const routerBlock = router.slice(router.indexOf('const _NATIVE_CALLS = {'), router.indexOf('\n};', router.indexOf('const _NATIVE_CALLS = {')));
  for (const bucket of byBucket.keys()) {
    assert(new RegExp(`^  ${bucket}: `, 'm').test(routerBlock), `ipc-router despacha el bucket native:${bucket}`);
  }

  for (const [bucket, file] of Object.entries(SWITCH_HANDLERS)) {
    const missing = unserviced(byBucket.get(bucket) || [], read(file));
    assert(missing.length === 0, `${file} atiende cada native:${bucket}${missing.length ? ` (faltan: ${missing.join(', ')})` : ''}`);
  }
  const dialogMissing = unserviced(byBucket.get('dialog'), read('electron/dialog-handlers.js'));
  assert(dialogMissing.length === 0, `dialog-handlers atiende cada native:dialog${dialogMissing.length ? ` (faltan: ${dialogMissing.join(', ')})` : ''}`);

  assert(unserviced(['autoimg_sheets_open'], 'case \'otro\':').length === 1, 'la comprobación detecta un método sin rama');
  finish();
}

main();
