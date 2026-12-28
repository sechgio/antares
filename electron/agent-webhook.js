'use strict';

const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const vault = require('./autoimg-secure-storage');
const { validWebhookPath } = require('./agent-triggers');

const HOST = '127.0.0.1';
const DEFAULT_PORT = 17767;
const MAX_BYTES = 64 * 1024;
const AUTH_WINDOW_MS = 60_000;
const NAMESPACE = 'agent-webhook';

function webhookPort() {
  const value = process.env.ANTARES_WEBHOOK_PORT;
  if (value === undefined) return DEFAULT_PORT;
  if (!/^[1-9][0-9]{0,4}$/.test(value) || Number(value) > 65535) {
    throw new Error('ANTARES_WEBHOOK_PORT debe ser un puerto entre 1 y 65535');
  }
  return Number(value);
}

function vaultFile(path) {
  return `agent-webhooks/${crypto.createHash('sha256').update(path).digest('hex')}.json`;
}

function registerWebhook(path, id) {
  vault.writeSecureJson(vaultFile(path), NAMESPACE, { id, token: crypto.randomBytes(32).toString('hex') });
}

function signature(token, path, timestamp, nonce, body) {
  return crypto.createHmac('sha256', token).update(`${path}\n${timestamp}\n${nonce}\n`).update(body).digest();
}

async function readBody(stream) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

function createWebhookServer(activate, { port = webhookPort() } = {}) {
  const server = http.createServer({ headersTimeout: 5000, requestTimeout: 10000 }, (req, res) => {
    const send = (status) => res.writeHead(status, { Connection: 'close' }).end();
    async function handle() {
      if (req.headers.host !== `${HOST}:${server.address()?.port}` || !validWebhookPath(req.url)) return send(404);
      if (req.method !== 'POST') return send(405);
      const auth = /^Antares (\d{13}):([\da-f]{32}):([\da-f]{64})$/.exec(req.headers.authorization || '');
      if (!auth || Math.abs(Date.now() - Number(auth[1])) > AUTH_WINDOW_MS) return send(401);
      if (Number(req.headers['content-length']) > MAX_BYTES) return send(413);
      const body = await readBody(req);
      if (!body) return send(413);
      const [, timestamp, nonce, mac] = auth;
      const secret = vault.readSecureJson(vaultFile(req.url), NAMESPACE);
      if (
        !secret?.token ||
        !crypto.timingSafeEqual(Buffer.from(mac, 'hex'), signature(secret.token, req.url, timestamp, nonce, body))
      )
        return send(401);
      if (Math.abs(Date.now() - Number(timestamp)) > AUTH_WINDOW_MS) return send(401);
      const result = await activate(secret.id, {
        type: 'webhook',
        path: req.url,
        id: nonce,
        payload: body.toString('utf8'),
      });
      return send(result.limited ? 429 : result.fired || result.duplicate ? 202 : 404);
    }
    handle().catch(() => send(503));
  });
  server.maxConnections = 32;
  server.setTimeout(10000, (socket) => socket.destroy());
  const ready = new Promise((resolve, reject) => {
    server.once('error', (cause) => {
      const hint = cause.code === 'EADDRINUSE' ? ' El puerto está ocupado. Configura ANTARES_WEBHOOK_PORT en la app y el cliente.' : '';
      reject(new Error(`No se pudo abrir el webhook en ${HOST}:${port}.${hint}`, { cause }));
    });
    server.listen(port, HOST, resolve);
  });
  return { server, ready };
}

function postWebhook(path, body, port = webhookPort()) {
  if (!validWebhookPath(path) || body.length > MAX_BYTES) throw new Error('Ruta o cuerpo de webhook no válido');
  const secret = vault.readSecureJson(vaultFile(path), NAMESPACE);
  if (!secret?.token) throw new Error('Webhook sin credencial local');
  const timestamp = Date.now();
  const nonce = crypto.randomBytes(16).toString('hex');
  const mac = signature(secret.token, path, timestamp, nonce, body).toString('hex');
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: HOST,
        port,
        path,
        method: 'POST',
        headers: { Authorization: `Antares ${timestamp}:${nonce}:${mac}`, 'Content-Length': body.length },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy());
    req.end(body);
  });
}

async function runClient(app, path, bodyFile) {
  try {
    await app.whenReady();
    if (!validWebhookPath(path) || !bodyFile) throw new Error('Indica la ruta y el archivo con el cuerpo');
    const input = fs.createReadStream(bodyFile);
    const body = await readBody(input).finally(() => input.destroy());
    if (!body) throw new Error('El cuerpo excede 64 KiB');
    const status = await postWebhook(path, body);
    process.stdout.write(`HTTP ${status}\n`, () => app.exit(status === 202 ? 0 : 1));
  } catch {
    process.stderr.write(
      'No se pudo enviar el webhook local. Comprueba la ruta, el archivo del cuerpo y que Antares esté abierto.\n',
      () => app.exit(1),
    );
  }
}

module.exports = { createWebhookServer, registerWebhook, postWebhook, runClient };
