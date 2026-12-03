'use strict';

// Autorización de servidores MCP remotos (especificación MCP de autorización):
// descubre el servidor de autorización desde el recurso protegido (RFC 9728 y RFC 8414)
// y registra a Antares como cliente público cuando el proveedor lo permite (RFC 7591).

const DISCOVERY_TIMEOUT_MS = 15000;
const MCP_PROTOCOL_VERSION = '2025-06-18';

let _fetchOverride = null;

function _fetch(url, options) {
  if (_fetchOverride) return _fetchOverride(url, options);
  return require('./autoimg-google-fetch').fetchWithRetry(url, options, {
    retries: 0,
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    provider: 'connections:mcp',
  });
}

function _httpsUrl(value, what) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch {
    throw new Error(`El servidor MCP anunció ${what} no válido`);
  }
  if (url.protocol !== 'https:') throw new Error(`El servidor MCP anunció ${what} sin https`);
  return url;
}

async function _json(url) {
  try {
    const res = await _fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const body = await res.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

function _challenge(header) {
  const text = String(header || '');
  const param = (name) => new RegExp(`${name}="([^"]+)"`, 'i').exec(text)?.[1] || '';
  return { metadata: param('resource_metadata'), scope: param('scope') };
}

async function _protectedResource(mcpUrl) {
  const res = await _fetch(mcpUrl.href, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'antares', version: '1.0' },
      },
    }),
  });
  const challenge = _challenge(res.headers && res.headers.get && res.headers.get('www-authenticate'));
  const path = mcpUrl.pathname === '/' ? '' : mcpUrl.pathname;
  const candidates = [
    challenge.metadata,
    `${mcpUrl.origin}/.well-known/oauth-protected-resource${path}`,
    `${mcpUrl.origin}/.well-known/oauth-protected-resource`,
  ].filter(Boolean);
  for (const candidate of candidates) {
    const metadata = await _json(_httpsUrl(candidate, 'metadatos de recurso').href);
    if (metadata) return { metadata, scope: challenge.scope };
  }
  return { metadata: null, scope: challenge.scope };
}

async function _authorizationServer(issuer) {
  const url = _httpsUrl(issuer, 'un servidor de autorización');
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
  const candidates = [
    `${url.origin}/.well-known/oauth-authorization-server${path}`,
    `${url.origin}/.well-known/openid-configuration${path}`,
    ...(path ? [`${url.origin}${path}/.well-known/openid-configuration`] : []),
  ];
  for (const candidate of candidates) {
    const metadata = await _json(candidate);
    if (metadata && metadata.authorization_endpoint && metadata.token_endpoint) return metadata;
  }
  throw new Error('El servidor MCP no publica sus endpoints de autorización');
}

async function discover(mcpUrlText) {
  const mcpUrl = _httpsUrl(mcpUrlText, 'una URL');
  const { metadata: resource, scope } = await _protectedResource(mcpUrl);
  const issuer = (Array.isArray(resource?.authorization_servers) && resource.authorization_servers[0]) || mcpUrl.origin;
  const server = await _authorizationServer(issuer);
  const methods = server.code_challenge_methods_supported;
  if (Array.isArray(methods) && !methods.includes('S256')) {
    throw new Error('El servidor MCP no admite PKCE S256');
  }
  const scopes = scope
    ? scope.split(/\s+/).filter(Boolean)
    : Array.isArray(resource?.scopes_supported)
      ? resource.scopes_supported.filter((item) => typeof item === 'string')
      : [];
  return {
    resource: typeof resource?.resource === 'string' ? _httpsUrl(resource.resource, 'un recurso').href : mcpUrl.href,
    authorization_endpoint: _httpsUrl(server.authorization_endpoint, 'un endpoint de autorización').href,
    token_endpoint: _httpsUrl(server.token_endpoint, 'un endpoint de token').href,
    registration_endpoint: server.registration_endpoint
      ? _httpsUrl(server.registration_endpoint, 'un endpoint de registro').href
      : '',
    scopes: scopes.slice(0, 16),
  };
}

async function register(discovered, redirectUri, label) {
  if (!discovered.registration_endpoint) {
    throw new Error(
      `${label} no permite registrar Antares automáticamente; guarda el Client ID de tu app en Complementos.`,
    );
  }
  const res = await _fetch(discovered.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'Antares',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {}
  if (!res.ok || !body || typeof body.client_id !== 'string' || !body.client_id) {
    throw new Error(`${label} rechazó el registro de Antares como cliente (${res.status}): ${text.slice(0, 160)}`);
  }
  return {
    client_id: body.client_id,
    ...(typeof body.client_secret === 'string' && body.client_secret ? { client_secret: body.client_secret } : {}),
    redirect_uri: redirectUri,
    registration_endpoint: discovered.registration_endpoint,
  };
}

function _setFetchForTests(fetchImpl) {
  _fetchOverride = fetchImpl;
}

const _clientFile = (provider) => `connections/${provider}-mcp-client.json`;
const _clientNs = (provider) => `connections:${provider}:mcp-client`;

function registeredClient(provider) {
  const saved = require('./autoimg-secure-storage').readSecureJson(_clientFile(provider), _clientNs(provider));
  return saved && typeof saved.client_id === 'string' && saved.client_id ? saved : null;
}

// Credenciales que ve Complementos para un proveedor con registro dinámico: las del cliente que registró Antares.
function registeredConfig(provider) {
  const client = registeredClient(provider);
  const clientId = client ? client.client_id : '';
  // Con registro dinámico Antares se registra solo al conectar: no hay credenciales que preparar.
  return { clientId, clientSecret: client?.client_secret || '', publicApp: true, status: { configured: true } };
}

// Campos que guarda un token MCP para renovarse contra el servidor de autorización que descubrió.
function savedTokenFields(tokens) {
  return tokens?.mcp ? { mcp: true, token_url: tokens.token_url, resource: tokens.resource } : {};
}

// Los tokens guardados antes de que el complemento pasara a MCP remoto no sirven para su servidor: se conservan,
// pero el estado los trata como vencidos y sin renovación, y explica que reconectar activa las herramientas.
function statusTokens(spec, tokens) {
  if (!spec.mcp || !tokens?.access_token || tokens.mcp) return { tokens, messages: {} };
  return {
    tokens: { ...tokens, expiry_date: 1, refresh_token: undefined },
    messages: { reauth_required: 'Vuelve a conectar la cuenta para que el agente pueda usar sus herramientas' },
  };
}

// Con registro dinámico reutiliza el cliente guardado si sigue valiendo para esta redirección; si no, se registra.
// Sin registro dinámico usa las credenciales que guardó el usuario (`manualConfig`).
async function clientFor(provider, spec, discovered, redirectUri, manualConfig) {
  if (spec.mcp?.registration !== 'dynamic') return manualConfig();
  const saved = registeredClient(provider);
  const reusable =
    saved && saved.redirect_uri === redirectUri && saved.registration_endpoint === discovered.registration_endpoint;
  const client = reusable ? saved : await register(discovered, redirectUri, spec.label);
  if (!reusable)
    require('./autoimg-secure-storage').writeSecureJson(_clientFile(provider), _clientNs(provider), client);
  return { clientId: client.client_id, clientSecret: client.client_secret || '' };
}

module.exports = {
  discover,
  register,
  registeredClient,
  registeredConfig,
  clientFor,
  savedTokenFields,
  statusTokens,
  _setFetchForTests,
};
