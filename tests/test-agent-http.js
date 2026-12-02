'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const http = require('node:http');
const { mock } = require('node:test');
const {
  check,
  credentialRequest,
  validate,
  MAX_RETRY_AFTER_MS,
  clampRetryAfterMs,
} = require('../electron/agent-http');

async function credentialTransport() {
  const value = 'hall-pass-synthetic-transport';
  const prepare = async ({ host, method, path }) => {
    assert.equal(method, 'GET');
    assert.equal(path, '/status');
    if (host !== 'api.ejemplo.com') throw new Error('Host fuera del pase');
    return { headers: { Authorization: 'Bearer ' + value } };
  };
  const lookup = mock.method(require('node:dns').promises, 'lookup', async (host) =>
    host === 'privado.ejemplo.com' ? [{ address: '::ffff:7f00:1', family: 6 }] : [{ address: '8.8.8.8', family: 4 }]);
  const request = mock.method(require('node:https'), 'request', (options, respond) => {
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.end = () => {
      const res = new EventEmitter();
      res.statusCode = 302;
      res.headers = { location: 'https://otro.ejemplo.com', 'x-echo': options.headers.Authorization };
      res.resume = () => queueMicrotask(() => {
        res.emit('data', Buffer.from(options.headers.Authorization));
        res.emit('end');
      });
      respond(res);
    };
    return req;
  });
  try {
    const result = await credentialRequest('https://api.ejemplo.com/status', 'GET', prepare);
    assert.deepEqual(result, { status: 302, redirect: true });
    assert.equal(request.mock.callCount(), 1);
    const [options] = request.mock.calls[0].arguments;
    assert.equal(options.headers.Authorization, 'Bearer ' + value);
    assert.equal(options.host, '8.8.8.8');
    assert.equal(options.servername, 'api.ejemplo.com');
    assert.equal(options.rejectUnauthorized, true);
    assert(!JSON.stringify(result).includes(value));
    await rejects(credentialRequest('https://evil-ejemplo.com/status', 'GET', prepare), /Host fuera/);
    await rejects(credentialRequest('http://localhost/status', 'GET', prepare), /HTTPS/);
    await rejects(credentialRequest('https://privado.ejemplo.com/status', 'GET', prepare), /privada/);
    assert.equal(request.mock.callCount(), 1);
  } finally {
    request.mock.restore();
    lookup.mock.restore();
  }
}

async function rejects(promise, pattern) {
  try {
    await promise;
  } catch (err) {
    assert.match(String(err && err.message || err), pattern);
    return;
  }
  throw new Error(`Se esperaba un rechazo ${pattern}`);
}

async function main() {
  assert.equal(MAX_RETRY_AFTER_MS, 30_000);
  assert.equal(clampRetryAfterMs(60_000), MAX_RETRY_AFTER_MS);
  assert.equal(clampRetryAfterMs(-1), 0);
  assert.equal(clampRetryAfterMs(undefined), 0);
  await credentialTransport();

  const server = http.createServer((req, res) => {
    if (req.url === '/ok') { res.writeHead(200); res.end('ok'); return; }
    if (req.url === '/created') { res.writeHead(204); res.end(); return; }
    if (req.url === '/down') { res.writeHead(503); res.end('no'); return; }
    if (req.url === '/redirect') { res.writeHead(302, { location: '/ok' }); res.end(); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const ok = await check(`${base}/ok`);
    assert.equal(ok.ready, true);
    assert.equal(ok.status, 200);
    assert.equal((await check(`${base}/created`, { expect_status: 204 })).ready, true);
    const down = await check(`${base}/down`);
    assert.equal(down.ready, false);
    assert.equal(down.status, 503);
    const redirect = await check(`${base}/redirect`);
    assert.equal(redirect.ready, false);
    assert.equal(redirect.redirect, true);
    assert.equal(await validate('http://localhost:8080/health'), 'http://localhost:8080/health');
    assert.equal(await validate('https://8.8.8.8/health'), 'https://8.8.8.8/health');
    await rejects(validate('http://example.com/health'), /https/);
    await rejects(validate('https://10.0.0.1/health'), /privada/);
    await rejects(validate('https://192.168.1.10/health'), /privada/);
    const lookup = mock.method(require('node:dns').promises, 'lookup', async () => [{ address: 'fe80::1', family: 6 }]);
    try {
      await rejects(validate('https://[fe80::1]/health'), /privada/);
    } finally {
      lookup.mock.restore();
    }
    await rejects(validate('https://user:pass@example.com/health'), /credenciales/);
    await rejects(validate('ftp://127.0.0.1/health'), /https/);
    await rejects(validate('https://example.invalid/health'), /resolver/);
    console.log('[PASS] Espera HTTP: estado, sin redirecciones, solo HTTPS público o loopback y sin credenciales.');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
