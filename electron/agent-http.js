'use strict';

const dns = require('node:dns').promises;
const net = require('node:net');
const { isPrivateHostname } = require('./agent-browser-url');

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const MAX_TIMEOUT_MS = 10_000;
const MAX_RETRY_AFTER_MS = 30_000;
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const TOOLS = [
  {
    name: 'lease_issue',
    description: 'Emite un pase para un secreto guardado desde el chat. Scope es método y ruta exactos (GET /v1/me). Devuelve un handle para http_request.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        secret_name: { type: 'string', maxLength: 80 },
        scope: { type: 'string', maxLength: 1032 },
        ttl_minutes: { type: 'integer', minimum: 1, maximum: 60 },
        host: { type: 'string', maxLength: 253 },
      },
      required: ['secret_name', 'scope', 'ttl_minutes', 'host'],
    },
  },
  {
    name: 'http_request',
    description: 'Envía una petición HTTPS con un pase Bearer. Usa el host, método y ruta exactos del pase, sin consulta ni fragmento. Devuelve estado y longitud de la clave.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string', maxLength: 2048 },
        method: { type: 'string', enum: METHODS },
        handle: { type: 'string', maxLength: 43 },
        json_body: { type: 'string', maxLength: 20000 },
      },
      required: ['url', 'method', 'handle'],
    },
  },
].map((spec) => ({ ...spec, kind: 'native', module: 'connections', gated: true, delegable: false }));

function httpParams({ url, method, handle, json_body: body, ...extra }) {
  if (typeof url !== 'string' || url.length > 2048 || !METHODS.includes(method)
    || typeof handle !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(handle) || Object.keys(extra).length) {
    throw new Error('Usa url, method y handle de un pase; json_body es opcional');
  }
  const destination = _parse(url).url;
  if (destination.protocol !== 'https:' || destination.port || /[?#]/.test(destination.href)) {
    throw new Error('Usa HTTPS en el puerto predeterminado, sin consulta ni fragmento');
  }
  if (body !== undefined) {
    if (typeof body !== 'string' || body.length > 20000 || ['GET', 'HEAD'].includes(method))
      throw new Error('json_body admite hasta 20 000 caracteres en métodos con cuerpo');
    try { JSON.parse(body); } catch { throw new Error('json_body debe contener JSON válido'); }
  }
  const detailLength = JSON.stringify(method + ' ' + url).length + (body === undefined ? 0 : JSON.stringify(body).length + 1);
  if (detailLength > 1800) throw new Error('Acorta la URL o el cuerpo para que la petición se pueda revisar completa');
  return { destination, method, handle, body };
}

function _ipv4Private(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 0 && parts[2] === 2) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && parts[2] === 100) ||
    (a === 203 && b === 0 && parts[2] === 113) ||
    a >= 224
  );
}

function _ipv6Private(address) {
  const value = address.toLowerCase();
  if (value === '::' || value === '::1') return true;
  if (
    value.startsWith('fc') ||
    value.startsWith('fd') ||
    value.startsWith('fe8') ||
    value.startsWith('fe9') ||
    value.startsWith('fea') ||
    value.startsWith('feb') ||
    value.startsWith('ff')
  )
    return true;
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  return mapped ? _ipv4Private(mapped[1]) : false;
}

function _private(address) {
  if (net.isIPv4(address)) return _ipv4Private(address);
  if (net.isIPv6(address)) return _ipv6Private(address);
  return true;
}

function _parse(raw) {
  let url;
  try {
    url = new URL(String(raw || '').trim());
  } catch {
    throw new Error('La URL de espera no es válida');
  }
  if (url.username || url.password) throw new Error('La URL de espera no admite credenciales');
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('La espera HTTP solo admite https (o http local)');
  const host = url.hostname.toLowerCase();
  const loopback = LOOPBACK.has(host);
  if (url.protocol === 'http:' && !loopback)
    throw new Error('La espera HTTP solo usa http en localhost; fuera de local usa https');
  return { url, host, loopback };
}

function clampRetryAfterMs(value, maxDelayMs = MAX_RETRY_AFTER_MS) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, 0), maxDelayMs);
}

async function target(raw) {
  const { url, host, loopback } = _parse(raw);
  if (loopback) return { url, host, loopback, addresses: [] };
  const addresses = net.isIP(host)
    ? [{ address: host.replace(/^\[|\]$/g, '') }]
    : await dns.lookup(host, { all: true, verbatim: true }).catch(() => []);
  if (!addresses.length) throw new Error('No se pudo resolver el host de la URL de espera');
  if (addresses.some((item) => _private(item.address))) {
    throw new Error('La URL de espera apunta a una dirección privada o no permitida');
  }
  return { url, host, loopback, addresses };
}

async function validate(raw) {
  const { url } = await target(raw);
  return url.toString();
}

function pinnedRequest({ url, host, addresses }, method, timeoutMs, { headers, body, signal, rejectUnauthorized }) {
  return new Promise((resolve) => {
    const isHttps = url.protocol === 'https:';
    const transport = require(isHttps ? 'node:https' : 'node:http');
    const candidate = addresses.find((item) => net.isIPv4(item.address)) || addresses[0];
    const request = transport.request(
      {
        host: candidate.address,
        port: url.port || (isHttps ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        servername: isHttps ? host : undefined,
        setHost: false,
        headers: { ...headers, host: url.host, Accept: '*/*', 'User-Agent': 'Antares-Agent', Connection: 'close' },
        signal,
        rejectUnauthorized,
      },
      (response) => {
        response.resume();
        response.on('error', () => resolve({ status: response.statusCode ?? null }));
        response.on('end', () => resolve({ status: response.statusCode }));
        response.on('close', () => resolve({ status: response.statusCode ?? null }));
      },
    );
    request.setTimeout(timeoutMs, () => request.destroy(new Error('timeout')));
    request.on('error', () => resolve({ status: null }));
    request.end(body);
  });
}

async function credentialRequest(raw, method, prepare, signal) {
  const parsed = _parse(raw);
  if (parsed.url.protocol !== 'https:' || parsed.loopback) {
    throw new Error('Los pases solo se pueden usar en un host público con HTTPS');
  }
  const destination = await target(parsed.url.href);
  if (destination.addresses.some(({ address }) => isPrivateHostname(address))) {
    throw new Error('La URL del pase apunta a una dirección privada');
  }
  signal?.throwIfAborted();
  const { headers, body } = await prepare({ host: destination.host, method, path: destination.url.pathname });
  signal?.throwIfAborted();
  try {
    const response = await pinnedRequest(destination, method, MAX_TIMEOUT_MS, {
      headers,
      body,
      rejectUnauthorized: true,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(MAX_TIMEOUT_MS)]) : AbortSignal.timeout(MAX_TIMEOUT_MS),
    });
    return { status: response.status ?? null, redirect: response.status >= 300 && response.status < 400 };
  } catch {
    throw new Error('No se pudo enviar la petición con el pase');
  }
}

const pendingRuns = new Map();

function isLeaseTool(name) {
  return TOOLS.some((spec) => spec.name === name);
}

function toolContext(name, params) {
  if (name === 'lease_issue') return { domain: String(params.host || '').trim().toLowerCase() };
  if (name === 'http_request') return { domain: httpParams(params).destination.hostname };
  return {};
}

function dispatchOptions(name, runId, callId, opId, context) {
  return isLeaseTool(name) ? { leaseRun: { runId, callId, opId }, signal: context?.abortSignal } : {};
}

async function redactToolResult(spec, session_id, result) {
  const { shared, bridge } = require('./agent-shared');
  if (!shared.credentialRedaction || (spec.kind !== 'meta' && spec.name !== 'script_run')) return result;
  const { text } = await bridge('agent_internal_lease', {
    action: 'redact', session_id, text: result.text,
  });
  return { ...result, text };
}

async function activePasses(session_id) {
  if (!pendingRuns.has(session_id)) return undefined;
  const { passes } = await require('./agent-shared').bridge('agent_internal_lease', { action: 'list', session_id });
  return passes;
}

async function runTool(name, params, { sessionId, runId, callId, opId, signal }) {
  const { bridge } = require('./agent-shared');
  if (!runId) throw new Error('El pase requiere un encargo activo');
  const session_id = sessionId;
  const run_id = String(runId);
  const runs = pendingRuns.get(sessionId) || new Set();
  signal?.throwIfAborted();
  if (name === 'lease_issue') {
    runs.add(run_id);
    pendingRuns.set(sessionId, runs);
    const result = await bridge('agent_internal_lease', { action: 'issue', session_id, run_id, call_id: callId, op_id: opId });
    if (signal?.aborted || !runs.has(run_id)) {
      await bridge('agent_internal_lease', { action: 'revoke', session_id, run_id });
      throw new Error('El encargo terminó antes de emitir el pase');
    }
    return result;
  }
  if (!runs.has(run_id)) throw new Error('El pase no pertenece a este encargo');
  const { destination, method, handle, body } = httpParams(params);
  let audit;
  let length;
  const result = await credentialRequest(destination.href, method, async ({ host, path }) => {
    const credential = await bridge('agent_internal_lease', {
      action: 'redeem', session_id, run_id, handle, host, scope: method + ' ' + path,
    });
    if (!runs.has(run_id)) throw new Error('El encargo ya terminó');
    if (!/^[A-Za-z0-9._~+/\-]+=*$/.test(credential.value)) {
      throw new Error('El secreto guardado no tiene formato de token Bearer');
    }
    audit = credential.audit;
    length = Buffer.byteLength(credential.value);
    return {
      headers: { Authorization: 'Bearer ' + credential.value, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body,
    };
  }, signal);
  if (audit) require('./app-log').appendLogLine('INFO', audit);
  if (result.status === null) {
    throw Object.assign(new Error('No se recibió confirmación de la petición con pase'), { uncertain: true });
  }
  return { ...result, credential_length: length };
}

async function revokeRuns(session_id, inputs) {
  const runs = pendingRuns.get(session_id);
  if (!runs) return false;
  const ended = inputs.map(String).filter((id) => runs.delete(id));
  if (!runs.size) pendingRuns.delete(session_id);
  await Promise.all(ended.map((run_id) =>
    require('./agent-shared').bridge('agent_internal_lease', { action: 'revoke', session_id, run_id })));
  return ended.length > 0;
}

async function probe(raw, options = {}) {
  const method = options.method === 'GET' ? 'GET' : 'HEAD';
  let destination;
  try {
    destination = await target(raw);
  } catch {
    return { status: null, latency_ms: 0, error: 'Sin respuesta del destino' };
  }
  const started = Date.now();
  try {
    const response = destination.loopback
      ? await fetch(destination.url.toString(), {
          method,
          redirect: 'manual',
          headers: { Accept: '*/*', 'User-Agent': 'Antares-Agent' },
          signal: AbortSignal.timeout(Math.min(MAX_TIMEOUT_MS, Number(options.timeout_ms) || MAX_TIMEOUT_MS)),
        })
      : await pinnedRequest(
          destination,
          method,
          Math.min(MAX_TIMEOUT_MS, Number(options.timeout_ms) || MAX_TIMEOUT_MS),
          {},
        );
    if (response.body) response.body.cancel?.().catch?.(() => console.warn('No se pudo cerrar el cuerpo de la respuesta HTTP.'));
    return {
      status: response.status,
      latency_ms: Date.now() - started,
      redirect: response.status >= 300 && response.status < 400,
    };
  } catch {
    return { status: null, latency_ms: Date.now() - started, error: 'Sin respuesta del destino' };
  }
}

async function check(raw, options = {}) {
  const max = Number(options.timeout_ms) || MAX_TIMEOUT_MS;
  const result = await probe(raw, { ...options, timeout_ms: max });
  const expected = Number(options.expect_status) || 200;
  return { ...result, expected, ready: result.status === expected };
}

module.exports = {
  check,
  credentialRequest,
  TOOLS,
  isLeaseTool,
  toolContext,
  dispatchOptions,
  runTool,
  revokeRuns,
  redactToolResult,
  activePasses,
  probe,
  validate,
  _private,
  MAX_RETRY_AFTER_MS,
  clampRetryAfterMs,
};
