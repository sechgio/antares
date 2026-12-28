'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const vault = require('../electron/autoimg-secure-storage');
const { createWebhookServer, registerWebhook, postWebhook } = require('../electron/agent-webhook');

function request(port, { path = '/pedidos', method = 'POST', headers, chunks = [] } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

test('cliente y receptor respetan el puerto configurado y rechazan valores inválidos', async (t) => {
  const original = process.env.ANTARES_WEBHOOK_PORT;
  t.after(() => {
    if (original === undefined) delete process.env.ANTARES_WEBHOOK_PORT;
    else process.env.ANTARES_WEBHOOK_PORT = original;
  });
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  process.env.ANTARES_WEBHOOK_PORT = String(port);
  t.mock.method(vault, 'readSecureJson', () => ({ id: 't1', token: 'a'.repeat(64) }));
  const { server, ready } = createWebhookServer(async () => ({ fired: 1 }));
  t.after(() => server.close());
  await ready;
  assert.equal(server.address().port, port);
  const conflict = createWebhookServer(() => {});
  await assert.rejects(conflict.ready, /ocupado.*ANTARES_WEBHOOK_PORT/);
  assert.equal(await postWebhook('/pedidos', Buffer.from('ok')), 202);
  for (const bad of ['0', '65536', '80x', '-1', '']) {
    process.env.ANTARES_WEBHOOK_PORT = bad;
    assert.throws(() => createWebhookServer(() => {}), /ANTARES_WEBHOOK_PORT/);
    assert.throws(() => postWebhook('/pedidos', Buffer.alloc(0)), /ANTARES_WEBHOOK_PORT/);
  }
});

test('loopback exige autenticación, acepta hasta 64 KiB y aísla cada credencial', async (t) => {
  const credentials = new Map();
  t.mock.method(vault, 'writeSecureJson', (file, ns, data) => credentials.set(`${ns}:${file}`, data));
  t.mock.method(vault, 'readSecureJson', (file, ns) => credentials.get(`${ns}:${file}`));
  const accepted = [];
  let limited = false;
  let cancelled = false;
  const { server, ready } = createWebhookServer(
    async (id, event) => {
      if (cancelled) return { fired: 0 };
      if (limited) return { limited: true, fired: 0 };
      accepted.push({ ...event, taskId: id });
      return { fired: 1 };
    },
    { port: 0 },
  );
  await ready;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { address, port } = server.address();
  assert.equal(address, '127.0.0.1');
  registerWebhook('/pedidos', 't1');
  registerWebhook('/otra', 't2');
  const [first, second] = credentials.values();
  assert.match(first.token, /^[a-f0-9]{64}$/);
  assert.notEqual(first.token, second.token);
  assert.equal(await request(port), 401);
  assert.equal(await request(port, { method: 'GET' }), 405);
  assert.equal(await request(port, { headers: { Host: 'otro.example' } }), 404);
  const auth = `Antares ${Date.now()}:${'1'.repeat(32)}:${'2'.repeat(64)}`;
  assert.equal(await request(port, { headers: { Authorization: auth } }), 401);
  assert.equal(await request(port, { headers: { Authorization: auth, 'Content-Length': 65_537 } }), 413);
  assert.equal(
    await request(port, { headers: { Authorization: auth }, chunks: [Buffer.alloc(32_768), Buffer.alloc(32_769)] }),
    413,
  );
  assert.equal(accepted.length, 0);
  const payload = Buffer.alloc(65_536, 'x');
  assert.equal(await postWebhook('/pedidos', payload, port), 202);
  assert.equal(accepted[0].taskId, 't1');
  assert.equal(accepted[0].payload, payload.toString());
  assert.equal(await postWebhook('/otra', Buffer.from('prueba'), port), 202);
  assert.equal(accepted[1].taskId, 't2');
  limited = true;
  assert.equal(await postWebhook('/pedidos', Buffer.alloc(0), port), 429);
  cancelled = true;
  assert.equal(await postWebhook('/pedidos', Buffer.alloc(0), port), 404);
  assert.equal(accepted.length, 2);
});
