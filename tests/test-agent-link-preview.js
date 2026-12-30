'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const dns = require('node:dns');
const https = require('node:https');
const { handleAgentCall } = require('../electron/agent-handlers');
const { assertNativeInput } = require('../electron/ipc-native-input');
const { agent_link_preview: method } = require('../shared/ipc-method-catalog').METHODS;

const originalGet = https.get;
const originalLookup = dns.lookup;
const preview = (url) => handleAgentCall('agent_link_preview', { url });
const requests = [];
const pages = new Map();

function respond(host, type, body, location) {
  pages.set(host, { type, body, location });
}

async function main() {
  assert.equal(method.validateNativeInput, true);
  assertNativeInput(method.inputSchema, { url: 'https://site.example/' });
  for (const input of [{}, { url: 'http://site.example/' }, { url: 'https://site.example/', headers: {} }]) {
    assert.throws(() => assertNativeInput(method.inputSchema, input), /esquema/);
  }
  dns.lookup = (host, options, callback) => {
    assert.deepEqual(options, { family: 4, all: true });
    const addresses = [{ address: '93.184.216.34' }];
    if (host === 'private.example') addresses.push({ address: '192.168.1.1' });
    callback(null, addresses);
  };
  https.get = (url, options, callback) => {
    const request = new EventEmitter();
    queueMicrotask(() =>
      options.lookup(url.hostname, {}, (error, address) => {
        if (error) return request.emit('error', error);
        assert.equal(address, '93.184.216.34');
        assert.equal(options.agent, false);
        assert.deepEqual(Object.keys(options.headers).sort(), ['Accept-Encoding', 'User-Agent']);
        requests.push(url.href);
        const { type, body, location } = pages.get(url.href);
        const response = Readable.from([Buffer.from(body)]);
        response.statusCode = location ? 302 : 200;
        response.headers = { 'content-type': type, location };
        callback(response);
      }),
    );
    return request;
  };

  const home = 'https://site.example/';
  for (const url of [
    'file:///C:/file',
    'http://site.example',
    'https://localhost',
    'https://127.1',
    'https://[::1]',
    'https://private.example',
    'https://user:pass@site.example',
    home + '?token=secret',
    'https://site.example:8080',
  ]) {
    await assert.rejects(preview(url), /No se pudo cargar/);
  }
  assert.equal(requests.length, 0);

  respond(home, 'text/html', '', '/docs/page');
  respond(
    home + 'docs/page',
    'text/html; charset=utf-8',
    '<title>Texto</title><meta content="Guía &amp; ayuda" property="og:title">' +
      '<meta name="description" content="Resumen"><meta property="og:image" content="cover.png">',
  );
  respond(home + 'docs/cover.png', 'image/png', 'png');
  assert.deepEqual(await preview(home), {
    title: 'Guía & ayuda',
    description: 'Resumen',
    image: 'data:image/png;base64,cG5n',
  });
  assert.deepEqual(requests.splice(0), [home, home + 'docs/page', home + 'docs/cover.png']);

  respond(home, 'text/html', '<title>Documento</title><meta property="og:image" content="/img">');
  for (const [type, body, location] of [
    ['image/svg+xml', '<svg/>'],
    ['image/png', Buffer.alloc(1024 * 1024 + 1)],
    ['image/png', '', 'https://private.example/'],
  ]) {
    respond(home + 'img', type, body, location);
    assert.deepEqual(await preview(home), { title: 'Documento', description: '', image: null });
    assert.deepEqual(requests.splice(0), [home, home + 'img']);
  }

  respond(home, 'text/html', '', 'https://169.254.169.254/');
  await assert.rejects(preview(home), /No se pudo cargar/);
  assert.deepEqual(requests.splice(0), [home]);
  respond(home, 'text/html', '', home);
  await assert.rejects(preview(home), /No se pudo cargar/);
  assert.equal(requests.length, 4);
  console.log('OK: metadatos, imágenes, direcciones privadas, redirecciones y límites de las vistas previas');
}

main().finally(() => {
  dns.lookup = originalLookup;
  https.get = originalGet;
});
