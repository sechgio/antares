'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { CONNECTOR_HEALTH } = require('../electron/connections-providers');
const { authorizationUrl } = require('../electron/oauth-session');
const mcpAuth = require('../electron/connections-mcp-auth');

function session(backend, extra = {}, overrides = {}) {
  const stored = new Map([
    ['connections/demo-tokens.json', { access_token: 'old', refresh_token: 'R1', expiry_date: 1 }],
    ['connections/demo-oauth-config.json', { client_id: 'client', client_secret: 'secret' }],
  ]);
  const calls = [];
  const module = { exports: {} };
  const deps = {
    './autoimg-secure-storage': {
      readSecureJson: (file) => stored.get(file) || null,
      writeSecureJson: (file, ns, value) => stored.set(file, value),
      clearSecureJson: (file) => stored.delete(file),
    },
    './autoimg-google-fetch': { fetchWithRetry: async (url, options) => {
      assert.equal(url, 'https://example.com/account');
      assert.equal(options.headers.Authorization, 'Bearer new');
      return { ok: true, json: async () => ({ name: 'Cuenta' }) };
    } },
    './autoimg-security': { maskClientId: (id) => id },
    './autoimg-oauth-flow': {},
    './connections-providers': { CONNECTOR_HEALTH, getProvider: () => ({ auth: { scopes: ['read'], callback_port: 42831, callback_path: '/callback' }, status: {
      url: 'https://example.com/account', account_field: 'name',
    } }) },
    './ipc-router': { _callBackend: async (method, params) => {
      calls.push(method);
      return backend(method, params);
    } },
    './app-log': { appendLogEvent: () => {} },
    './bundled-oauth': require('../electron/bundled-oauth'),
    './connections-mcp-auth': mcpAuth,
    ...overrides,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../electron/connections-session.js'), 'utf8'), {
    module, require: (name) => deps[name] || require(name), Buffer, URLSearchParams, console, ...extra,
  });
  return { api: module.exports, stored, calls };
}

async function main() {
  const fresh = { access_token: 'new', refresh_token: 'R2', expiry_date: Date.now() + 3600000 };
  const current = session(async (method) => {
    assert.equal(method, 'connections_token_refresh');
    return { tokens: fresh };
  });
  const [first, second] = await Promise.all([current.api.getValidTokens('demo'), current.api.getValidTokens('demo')]);
  assert.equal(first.refresh_token, 'R2');
  assert.equal(second.access_token, 'new');
  assert.equal(current.calls.length, 1);
  await current.api.probeAccount('demo');
  assert.equal(current.stored.get('connections/demo-tokens.json').account, 'Cuenta');
  assert.ok(current.calls.every((method) => method === 'connections_token_refresh'));

  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const changed = session(async (method) => method === 'connections_token_refresh' ? pending : {});
  const refreshing = changed.api.getValidTokens('demo');
  await Promise.resolve();
  await changed.api.disconnect('demo');
  release({ tokens: fresh });
  assert.equal(await refreshing, null);
  assert.equal(changed.api.loadTokens('demo'), null);
  assert.ok(!changed.stored.has('connections/demo-tokens.json'));

  const unavailable = session(async () => { throw new Error('Backend no disponible'); });
  assert.equal(await unavailable.api.getValidTokens('demo'), null);
  assert.equal(unavailable.api.loadTokens('demo').refresh_token, 'R1');
  const blocked = await unavailable.api.getStatus('demo');
  assert.equal(blocked.connected, false);
  assert.equal(blocked.state, 'unavailable');
  const valid = session(async () => ({ tokens: fresh }));
  valid.stored.set('connections/demo-tokens.json', { ...fresh, scope: 'read', account: 'Cuenta' });
  assert.equal((await valid.api.getStatus('demo')).state, 'connected');
  const partial = session(async () => ({ tokens: fresh }));
  partial.stored.set('connections/demo-tokens.json', { ...fresh, scope: 'other' });
  const missing = await partial.api.getStatus('demo');
  assert.equal(missing.connected, false);
  assert.deepEqual(Array.from(missing.missing_scopes), ['read']);
  assert.equal(missing.state, 'missing_scopes');
  const expired = session(async () => ({}));
  expired.stored.set('connections/demo-tokens.json', { access_token: 'old', expiry_date: 1, scope: 'read' });
  assert.equal((await expired.api.getStatus('demo')).state, 'reauth_required');
  await valid.api.disconnect('demo');
  assert.equal((await valid.api.getStatus('demo')).state, 'disconnected');
  console.log('[PASS] OAuth usa el token rotado del backend, comparte el refresco y respeta la desconexión.');

  const callbacks = [];
  const outcomes = [];
  const responses = [];
  const reauth = session(async () => ({}), {}, {
    './autoimg-oauth-flow': { findAvailablePort: async (port) => port },
    './connections-providers': { CONNECTOR_HEALTH, getProvider: () => ({ label: 'Demo', auth: {
      type: 'oauth_secret', authorize_url: 'https://example.com/auth', token_url: 'https://example.com/token',
      scopes: ['read'], mail_scopes: ['Mail.ReadWrite', 'Mail.Send'], callback_port: 42831, callback_path: '/callback', extra_authorize: {},
    } }) },
    './autoimg-google-fetch': { fetchWithRetry: async () => responses.shift() },
    './oauth-session': { authorizationUrl, wireBrowserCallbackServer: (options) => callbacks.push(options) },
  });
  const begin = () => reauth.api.beginConnect('demo', () => outcomes.push('ok'), () => outcomes.push('error'));
  const reply = (data, ok = true) => ({ ok, text: async () => JSON.stringify(data) });
  assert.equal(new URL((await begin()).url).searchParams.get('scope'), 'read');
  let releaseExchange;
  responses.push(new Promise((resolve) => { releaseExchange = resolve; }));
  const stale = callbacks[0].connect('old-code').catch(callbacks[0].onError).finally(callbacks[0].cancel);
  reauth.api.cancelConnect('demo');
  assert.equal(callbacks[0].isCurrent(), false);
  await begin();
  releaseExchange(reply({ access_token: 'stale' }));
  await stale;
  assert.equal(reauth.api.loadTokens('demo').access_token, 'old');
  assert.equal(callbacks[1].isCurrent(), true);
  assert.deepEqual(outcomes, []);

  responses.push(reply({ error: 'invalid_grant' }, false));
  await assert.rejects(callbacks[1].connect('invalid-code'), /rechazó la nueva autorización/);
  assert.equal(reauth.api.loadTokens('demo').access_token, 'old');
  await begin();
  responses.push(reply({ access_token: 'new-auth', scope: 'read' }));
  await callbacks[2].connect('current-code');
  assert.equal(reauth.api.loadTokens('demo').access_token, 'new-auth');
  const mail = await reauth.api.beginConnect('demo', () => {}, () => {}, true);
  assert.equal(new URL(mail.url).searchParams.get('scope'), 'read Mail.ReadWrite Mail.Send');
  responses.push(reply({ access_token: 'mail-token', scope: 'read Mail.ReadWrite Mail.Send' }));
  await callbacks[3].connect('mail-code');
  assert.equal(reauth.api.loadTokens('demo').mail_enabled, true);
  reauth.api.disableMail('demo');
  assert.equal(reauth.stored.get('connections/demo-tokens.json').mail_enabled, undefined);
  assert.equal(reauth.api.loadTokens('demo').access_token, 'mail-token');
  assert.equal((await reauth.api.getStatus('demo')).connected, true);
  console.log('[PASS] Una reautorización obsoleta o rechazada conserva la cuenta anterior y el intento vigente puede sustituirla.');

  let token = fresh;
  const accountRequest = Promise.withResolvers();
  const accountResponse = Promise.withResolvers();
  const probing = session(async () => ({ tokens: token }), {}, {
    './autoimg-google-fetch': { fetchWithRetry: async () => {
      accountRequest.resolve();
      return accountResponse.promise;
    } },
  });
  const probe = probing.api.probeAccount('demo');
  await accountRequest.promise;
  token = { ...fresh, access_token: 'different', account: 'Nueva cuenta' };
  await probing.api.getValidTokens('demo');
  accountResponse.resolve({ ok: true, json: async () => ({ name: 'Cuenta anterior' }) });
  await probe;
  assert.equal(probing.api.loadTokens('demo').account, 'Nueva cuenta');

  const resources = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'oauth-public-'));
  fs.writeFileSync(path.join(resources, 'oauth-clients.json'), JSON.stringify({ demo: { client_id: 'antares-public', client_secret: 'pub' } }));
  const fakeProcess = { env: {}, resourcesPath: resources };
  const publicApp = session(async () => ({ tokens: fresh }), { process: fakeProcess });
  publicApp.stored.delete('connections/demo-oauth-config.json');
  publicApp.stored.delete('connections/demo-tokens.json');
  const status = await publicApp.api.getStatus('demo');
  assert.equal(status.configured, true);
  assert.equal(status.public_app, true);
  assert.equal(status.state, 'disconnected');
  assert.equal(publicApp.api.loadOAuthConfig('demo').clientId, 'antares-public');
  const env = session(async () => ({ tokens: fresh }), { process: { env: { ANTARES_DEMO_OAUTH_CLIENT_ID: 'desde-build' }, resourcesPath: resources } });
  env.stored.delete('connections/demo-oauth-config.json');
  assert.equal(env.api.loadOAuthConfig('demo').clientId, 'desde-build');
  const own = session(async () => ({ tokens: fresh }), { process: fakeProcess });
  assert.equal(own.api.loadOAuthConfig('demo').clientId, 'client');
  assert.equal((await own.api.getStatus('demo')).public_app, false);
  const none = session(async () => ({ tokens: fresh }), { process: { env: {}, resourcesPath: path.join(resources, 'falta') } });
  none.stored.delete('connections/demo-oauth-config.json');
  assert.equal((await none.api.getStatus('demo')).state, 'unconfigured');
  fs.writeFileSync(path.join(resources, 'oauth-clients.json'), '{');
  assert.throws(() => publicApp.api.loadOAuthConfig('demo'), /configuración OAuth/);
  fs.rmSync(resources, { recursive: true, force: true });
  console.log('[PASS] La app OAuth pública evita pedir Client ID sin reemplazar la configuración propia.');

  const google = ['openid', 'https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/userinfo.profile'];
  for (const scope of ['openid', 'email', 'profile']) assert.ok(own.api.scopeGranted(google, scope), `Google concede ${scope}`);
  const microsoft = ['https://graph.microsoft.com/User.Read', 'Files.ReadWrite', 'openid'];
  for (const scope of ['offline_access', 'User.Read', 'Files.ReadWrite']) assert.ok(own.api.scopeGranted(microsoft, scope), `Microsoft concede ${scope}`);
  assert.ok(!own.api.scopeGranted(microsoft, 'Tasks.ReadWrite'), 'un permiso ausente sigue faltando');
  assert.ok(!own.api.scopeGranted(['Files.ReadWrite.All'], 'Files.ReadWrite') , 'un scope parecido no cuenta como concedido');
  console.log('[PASS] Los scopes concedidos se reconocen con las formas que devuelve cada proveedor.');

  const specOverride = { auth: { type: 'oauth_pkce', scopes: ['read'], callback_port: 42831, callback_path: '/callback' } };
  const origRequire = require;
  const custom = (() => {
    const stored = new Map();
    const module = { exports: {} };
    const deps = {
      './autoimg-secure-storage': {
        readSecureJson: (file) => stored.get(file) || null,
        writeSecureJson: (file, ns, value) => stored.set(file, value),
        clearSecureJson: (file) => stored.delete(file),
      },
      './autoimg-google-fetch': { fetchWithRetry: async () => ({ ok: true, json: async () => ({}) }) },
      './autoimg-security': { maskClientId: (id) => id },
      './autoimg-oauth-flow': {},
      './connections-providers': { CONNECTOR_HEALTH, getProvider: () => specOverride },
      './ipc-router': { _callBackend: async () => ({}) },
      './app-log': { appendLogEvent: () => {} },
      './connections-mcp-auth': mcpAuth,
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../electron/connections-session.js'), 'utf8'), {
      module, require: (name) => deps[name] || origRequire(name), Buffer, URLSearchParams, console,
      process: { env: {}, resourcesPath: '' },
    });
    return { api: module.exports, stored };
  })();
  custom.api.saveOAuthConfig('demo', 'client-pkce', 'secreto-que-no-debe-guardarse');
  const savedCfg = custom.stored.get('connections/demo-oauth-config.json');
  assert.ok(savedCfg && savedCfg.client_id === 'client-pkce', 'PKCE guarda el client id');
  assert.ok(!('client_secret' in savedCfg) && !('clientSecret' in savedCfg), 'PKCE nunca persiste el secret');
  const confidential = session(async () => ({ tokens: fresh }), {});
  assert.equal(confidential.api.loadOAuthConfig('demo').clientSecret, 'secret', 'un proveedor confidencial conserva su secret');
  custom.stored.set('connections/demo-oauth-config.json', { client_id: 'client-pkce', client_secret: 'legado' });
  const purged = custom.api.loadOAuthConfig('demo');
  assert.equal(purged.clientId, 'client-pkce', 'PKCE legado conserva el client id');
  assert.equal(purged.clientSecret, '', 'PKCE legado no expone secret');
  const rewritten = custom.stored.get('connections/demo-oauth-config.json');
  assert.ok(!('client_secret' in rewritten) && !('clientSecret' in rewritten), 'la carga legada purga el secret del almacen');
  console.log('[PASS] Los flujos PKCE de conexiones no piden ni persisten client_secret; el legado se purga.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
