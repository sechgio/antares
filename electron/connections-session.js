'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { readSecureJson, writeSecureJson, clearSecureJson } = require('./autoimg-secure-storage');
const { fetchWithRetry } = require('./autoimg-google-fetch');
const { maskClientId } = require('./autoimg-security');
const {
  findAvailablePort,
  generateCodeVerifier: _generateCodeVerifier,
  generateCodeChallenge: _generateCodeChallenge,
} = require('./autoimg-oauth-flow');
const { getProvider } = require('./connections-providers');

const _pending = new Map();
const _tokenCache = new Map();
const _refreshPromises = new Map();
const _mirrorPromises = new Map();
const _tokenGenerations = new Map();

function _oauthConfigFile(providerId) {
  return `connections/${providerId}-oauth-config.json`;
}
function _oauthConfigNs(providerId) {
  return `connections:${providerId}:oauth`;
}
function _tokensFile(providerId) {
  return `connections/${providerId}-tokens.json`;
}
function _tokensNs(providerId) {
  return `connections:${providerId}:tokens`;
}
function _mcpClientFile(providerId) {
  return `connections/${providerId}-mcp-client.json`;
}
function _mcpClientNs(providerId) {
  return `connections:${providerId}:mcp-client`;
}

function _dynamicMcp(spec) {
  return Boolean(spec.mcp && spec.mcp.registration === 'dynamic');
}

function _registeredClient(provider) {
  const saved = readSecureJson(_mcpClientFile(provider), _mcpClientNs(provider));
  return saved && typeof saved.client_id === 'string' && saved.client_id ? saved : null;
}

function _enqueueMirror(provider, task, onError) {
  const pending = (_mirrorPromises.get(provider) || Promise.resolve()).then(task).catch(onError);
  _mirrorPromises.set(provider, pending);
  pending.finally(() => {
    if (_mirrorPromises.get(provider) === pending) _mirrorPromises.delete(provider);
  });
}

function _mirrorToBackend(provider, tokens, cfg) {
  if (!tokens || !tokens.access_token) return;
  _enqueueMirror(
    provider,
    () =>
      require('./ipc-router')._callBackend('connections_token_put', {
        provider,
        tokens: {
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token,
          expiry_date: tokens.expiry_date,
          scope: tokens.scope,
          account: tokens.account,
          client_id: cfg ? cfg.clientId : undefined,
          client_secret: cfg ? cfg.clientSecret : undefined,
          ...(tokens.token_url ? { token_url: tokens.token_url } : {}),
          ...(tokens.resource ? { resource: tokens.resource } : {}),
        },
      }),
    (err) => {
      require('./app-log').appendLogEvent('WARN', 'connections.mirror_failed', {
        provider,
        reason: String((err && err.message) || err).slice(0, 200),
      });
    },
  );
}

function _mirrorDelete(provider) {
  _enqueueMirror(
    provider,
    () => require('./ipc-router')._callBackend('connections_token_delete', { provider }),
    () => {},
  );
}

function publicOAuthConfig(provider) {
  const key = String(provider)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '_');
  let data = {
    client_id: process.env[`ANTARES_${key}_OAUTH_CLIENT_ID`],
    client_secret: process.env[`ANTARES_${key}_OAUTH_CLIENT_SECRET`],
  };
  if (!data.client_id && process.resourcesPath) {
    try {
      const all = JSON.parse(fs.readFileSync(path.join(process.resourcesPath, 'oauth-clients.json'), 'utf8'));
      data = (all && typeof all[provider] === 'object' && all[provider]) || {};
    } catch {}
  }
  return {
    clientId: String(data.client_id || '').trim(),
    clientSecret: String(data.client_secret || '').trim(),
  };
}

function loadOAuthConfig(provider) {
  const spec = getProvider(provider);
  if (_dynamicMcp(spec)) {
    const client = _registeredClient(provider);
    return { clientId: client ? client.client_id : '', clientSecret: client?.client_secret || '', publicApp: true };
  }
  const isPkce = spec && spec.auth && spec.auth.type === 'oauth_pkce';
  let cfg = readSecureJson(_oauthConfigFile(provider), _oauthConfigNs(provider));
  if (isPkce && cfg && (cfg.client_secret !== undefined || cfg.clientSecret !== undefined)) {
    const cleanId = String(cfg.client_id || cfg.clientId || '').trim();
    if (cleanId) {
      writeSecureJson(_oauthConfigFile(provider), _oauthConfigNs(provider), { client_id: cleanId });
      cfg = { client_id: cleanId };
    } else {
      cfg = null;
    }
  }
  const clientId = String((cfg && cfg.client_id) || '').trim();
  if (!clientId) {
    const shared = publicOAuthConfig(provider);
    if (shared.clientId) return { ...shared, publicApp: true };
  }
  return {
    clientId,
    clientSecret: String((cfg && cfg.client_secret) || '').trim(),
  };
}

function oauthConfigStatus(provider) {
  const cfg = loadOAuthConfig(provider);
  return {
    // Con registro dinámico Antares se registra solo al conectar: no hay credenciales que preparar.
    configured: Boolean(cfg.clientId) || _dynamicMcp(getProvider(provider)),
    client_id_masked: cfg.clientId ? maskClientId(cfg.clientId) : undefined,
    public_app: Boolean(cfg.publicApp),
  };
}

function saveOAuthConfig(provider, clientId, clientSecret) {
  const spec = getProvider(provider);
  const id = String(clientId || '').trim();
  if (!id) {
    throw new Error(`Client ID requerido. Consíguelo en ${spec.docs || 'el panel de desarrolladores del proveedor'}.`);
  }
  const secret = String(clientSecret || '').trim();
  if (spec.auth.requires_client_secret && !secret) {
    throw new Error(`${spec.label} necesita también el Client Secret de tu app.`);
  }
  const isPkce = spec.auth && spec.auth.type === 'oauth_pkce';
  const previous = loadOAuthConfig(provider);
  if (previous.clientId && previous.clientId !== id) {
    _clearTokens(provider);
    _mirrorDelete(provider);
  }
  writeSecureJson(_oauthConfigFile(provider), _oauthConfigNs(provider), {
    client_id: id,
    ...(!isPkce && secret ? { client_secret: secret } : {}),
  });
  return { success: true, configured: true };
}

function requireOAuthConfig(provider) {
  const spec = getProvider(provider);
  const cfg = loadOAuthConfig(provider);
  if (!cfg.clientId) {
    throw new Error(`Credenciales de ${spec.label} no configuradas. En Complementos guarda el Client ID de tu app.`);
  }
  return cfg;
}

function _safeTokens(tokens) {
  return {
    access_token: tokens && tokens.access_token,
    refresh_token: tokens && tokens.refresh_token,
    expiry_date: tokens && tokens.expiry_date,
    scope: tokens && tokens.scope,
    account: tokens && tokens.account,
    ...(tokens?.mail_enabled ? { mail_enabled: true } : {}),
    ...(tokens?.mcp ? { mcp: true, token_url: tokens.token_url, resource: tokens.resource } : {}),
  };
}

function loadTokens(provider) {
  if (!_tokenCache.has(provider)) {
    _tokenCache.set(provider, readSecureJson(_tokensFile(provider), _tokensNs(provider)));
  }
  const cached = _tokenCache.get(provider);
  return cached ? { ...cached } : cached;
}

function _saveTokens(provider, tokens, mirror = true) {
  const safe = _safeTokens(tokens);
  writeSecureJson(_tokensFile(provider), _tokensNs(provider), safe);
  _tokenCache.set(provider, { ...safe });
  if (mirror) {
    _tokenGenerations.set(provider, (_tokenGenerations.get(provider) || 0) + 1);
    _mirrorToBackend(provider, safe, loadOAuthConfig(provider));
  }
  return safe;
}

function _clearTokens(provider) {
  _tokenGenerations.set(provider, (_tokenGenerations.get(provider) || 0) + 1);
  clearSecureJson(_tokensFile(provider));
  _tokenCache.set(provider, null);
}

function _isInvalidGrant(body) {
  return /invalid_grant|invalid_client/i.test(String(body || ''));
}

async function _postToken(provider, fields, basic, tokenUrl) {
  const spec = getProvider(provider);
  const headers = { Accept: 'application/json' };
  if (basic) {
    headers.Authorization = `Basic ${Buffer.from(`${basic.clientId}:${basic.clientSecret}`).toString('base64')}`;
  }
  const res = await fetchWithRetry(
    tokenUrl || spec.auth.token_url,
    { method: 'POST', headers, body: new URLSearchParams(fields) },
    { retries: 0, provider: `connections:${provider}` },
  );
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`Respuesta no JSON del endpoint de token de ${spec.label}: ${text.slice(0, 160)}`);
  }
  if (!res.ok) {
    if (_isInvalidGrant(text)) {
      throw new Error(`${spec.label} rechazó la nueva autorización. Revisa la configuración e inténtalo de nuevo.`);
    }
    throw new Error(`Error OAuth de ${spec.label}: ${text.slice(0, 300)}`);
  }
  if (!data || !data.access_token) {
    throw new Error(`${spec.label} no devolvió un access_token utilizable.`);
  }
  return data;
}

async function _refreshTokens(provider, tokens) {
  if (!tokens) return null;
  const generation = _tokenGenerations.get(provider) || 0;
  await _mirrorPromises.get(provider);
  const result = await require('./ipc-router')._callBackend('connections_token_refresh', { provider });
  if ((_tokenGenerations.get(provider) || 0) !== generation) return null;
  if (!result || !result.tokens || !result.tokens.access_token) return null;
  return _saveTokens(provider, {
    ...tokens,
    ...result.tokens,
    account: tokens.account || result.tokens.account,
    mail_enabled: tokens.mail_enabled,
  }, false);
}

function refreshTokens(provider, tokens) {
  const pending = _refreshPromises.get(provider);
  if (pending) return pending;
  const p = _refreshTokens(provider, tokens || loadTokens(provider)).finally(() => {
    _refreshPromises.delete(provider);
  });
  _refreshPromises.set(provider, p);
  return p;
}

async function getValidTokens(provider) {
  const tokens = loadTokens(provider);
  if (!tokens || (!tokens.access_token && !tokens.refresh_token)) return null;
  try {
    return await refreshTokens(provider, tokens);
  } catch {
    return null;
  }
}

function cancelConnect(provider) {
  const pending = _pending.get(provider);
  pending?.stop?.();
  _pending.delete(provider);
}

async function _mcpClient(provider, spec, discovered, redirectUri) {
  if (!_dynamicMcp(spec)) return requireOAuthConfig(provider);
  const saved = _registeredClient(provider);
  if (saved && saved.redirect_uri === redirectUri && saved.registration_endpoint === discovered.registration_endpoint) {
    return { clientId: saved.client_id, clientSecret: saved.client_secret || '' };
  }
  const registered = await require('./connections-mcp-auth').register(discovered, redirectUri, spec.label);
  writeSecureJson(_mcpClientFile(provider), _mcpClientNs(provider), registered);
  return { clientId: registered.client_id, clientSecret: registered.client_secret || '' };
}

async function beginConnect(provider, onComplete, onError, mailEnabled = false) {
  cancelConnect(provider);
  const spec = getProvider(provider);
  if (spec.mcp) return _beginMcpConnect(provider, spec, onComplete, onError);
  const cfg = requireOAuthConfig(provider);

  const port = await findAvailablePort(spec.auth.callback_port);
  const redirectUri = `http://127.0.0.1:${port}${spec.auth.callback_path}`;
  const usePkce = spec.auth.type === 'oauth_pkce';
  const codeVerifier = usePkce ? _generateCodeVerifier() : null;
  const oauthState = crypto.randomBytes(24).toString('base64url');
  const scopes = mailEnabled ? [...spec.auth.scopes, ...spec.auth.mail_scopes] : spec.auth.scopes;
  const entry = { redirectUri, codeVerifier, scopes, mailEnabled, stop: null };
  _pending.set(provider, entry);
  const isCurrent = () => _pending.get(provider) === entry;

  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    state: oauthState,
  });
  if (scopes.length) params.set('scope', scopes.join(' '));
  for (const [k, v] of Object.entries(spec.auth.extra_authorize)) {
    params.set(k, String(v));
  }
  if (usePkce) {
    params.set('code_challenge', _generateCodeChallenge(codeVerifier));
    params.set('code_challenge_method', 'S256');
  }
  const url = `${spec.auth.authorize_url}?${params.toString()}`;

  const { wireBrowserCallbackServer } = require('./oauth-session');
  wireBrowserCallbackServer({
    port,
    expectedState: oauthState,
    callbackPath: spec.auth.callback_path,
    label: spec.label,
    connect: async (code) => {
      await _exchangeCode(provider, code, entry);
      await probeAccount(provider);
      return getStatus(provider);
    },
    onComplete: (status) => { if (isCurrent()) onComplete(status); },
    onError: (error) => { if (isCurrent()) onError(error); },
    cancel: () => { if (isCurrent()) cancelConnect(provider); },
    isCurrent,
    setStop: (stop) => {
      entry.stop = stop;
    },
  });

  return { url, redirect_uri: redirectUri };
}

async function _beginMcpConnect(provider, spec, onComplete, onError) {
  const entry = { mcp: true, stop: null };
  _pending.set(provider, entry);
  const isCurrent = () => _pending.get(provider) === entry;
  try {
    const discovered = await require('./connections-mcp-auth').discover(spec.mcp.url);
    const port = await findAvailablePort(spec.auth.callback_port);
    const redirectUri = `http://127.0.0.1:${port}${spec.auth.callback_path}`;
    const cfg = await _mcpClient(provider, spec, discovered, redirectUri);
    if (!isCurrent()) throw new Error('Flujo OAuth cancelado');
    Object.assign(entry, {
      redirectUri,
      codeVerifier: _generateCodeVerifier(),
      scopes: discovered.scopes,
      discovered,
      cfg,
      mailEnabled: false,
    });
    const oauthState = crypto.randomBytes(24).toString('base64url');
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      state: oauthState,
      code_challenge: _generateCodeChallenge(entry.codeVerifier),
      code_challenge_method: 'S256',
      resource: discovered.resource,
    });
    if (discovered.scopes.length) params.set('scope', discovered.scopes.join(' '));
    const { wireBrowserCallbackServer } = require('./oauth-session');
    wireBrowserCallbackServer({
      port,
      expectedState: oauthState,
      callbackPath: spec.auth.callback_path,
      label: spec.label,
      connect: async (code) => {
        await _exchangeCode(provider, code, entry);
        return getStatus(provider);
      },
      onComplete: (status) => { if (isCurrent()) onComplete(status); },
      onError: (error) => { if (isCurrent()) onError(error); },
      cancel: () => { if (isCurrent()) cancelConnect(provider); },
      isCurrent,
      setStop: (stop) => {
        entry.stop = stop;
      },
    });
    return { url: `${discovered.authorization_endpoint}?${params.toString()}`, redirect_uri: redirectUri };
  } catch (err) {
    if (isCurrent()) _pending.delete(provider);
    throw err;
  }
}

async function _exchangeCode(provider, code, pending) {
  if (_pending.get(provider) !== pending) throw new Error('Flujo OAuth cancelado');
  const spec = getProvider(provider);
  const cfg = pending.cfg || requireOAuthConfig(provider);
  const uri = pending.redirectUri;
  if (!uri) throw new Error('Flujo OAuth no iniciado');
  const basic =
    spec.auth.token_auth === 'basic' && cfg.clientSecret
      ? { clientId: cfg.clientId, clientSecret: cfg.clientSecret }
      : null;
  const fields = {
    code,
    client_id: cfg.clientId,
    redirect_uri: uri,
    grant_type: 'authorization_code',
    ...(!basic && cfg.clientSecret ? { client_secret: cfg.clientSecret } : {}),
    ...(pending.codeVerifier ? { code_verifier: pending.codeVerifier } : {}),
    ...(pending.discovered ? { resource: pending.discovered.resource } : {}),
    ...spec.auth.extra_token,
  };
  const data = await _postToken(provider, fields, basic, pending.discovered?.token_endpoint);
  if (_pending.get(provider) !== pending) throw new Error('Flujo OAuth cancelado');
  return _saveTokens(provider, {
    ...(pending.discovered
      ? { mcp: true, token_url: pending.discovered.token_endpoint, resource: pending.discovered.resource }
      : {}),
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expiry_date: data.expires_in ? Date.now() + data.expires_in * 1000 : null,
    scope: data.scope || pending.scopes.join(' '),
    mail_enabled: pending.mailEnabled,
  });
}

async function probeAccount(provider) {
  const spec = getProvider(provider);
  if (!spec.status) return null;
  const tokens = await getValidTokens(provider);
  if (!tokens || !tokens.access_token) return null;
  const headers = { Accept: 'application/json', ...spec.status.headers };
  headers.Authorization = `Bearer ${tokens.access_token}`;
  try {
    const res = await fetchWithRetry(spec.status.url, { headers }, { retries: 0, provider: `connections:${provider}` });
    if (!res.ok) return null;
    const body = await res.json();
    const account = spec.status.account_field ? body[spec.status.account_field] : undefined;
    if (account) {
      const tokensNow = loadTokens(provider);
      if (tokensNow?.access_token === tokens.access_token && tokensNow.account !== String(account)) {
        _saveTokens(provider, { ...tokensNow, account: String(account) }, false);
      }
    }
    return String(account || 'Cuenta conectada');
  } catch {
    return null;
  }
}

// Vocabulario de salud compartido con los servidores MCP (backend/core/integrations/connector_states.py).
const HEALTH = {
  connecting: 'connecting',
  unconfigured: 'disconnected',
  unavailable: 'degraded',
  disconnected: 'disconnected',
  reauth_required: 'needs_auth',
  missing_scopes: 'needs_auth',
  connected: 'healthy',
};

const SCOPE_ALIASES = {
  email: ['https://www.googleapis.com/auth/userinfo.email'],
  profile: ['https://www.googleapis.com/auth/userinfo.profile'],
};

function scopeGranted(granted, scope) {
  if (scope === 'offline_access') return true;
  return granted.some(
    (value) => value === scope || value.endsWith(`/${scope}`) || (SCOPE_ALIASES[scope] || []).includes(value),
  );
}

async function getStatus(provider) {
  const spec = getProvider(provider);
  const cfg = oauthConfigStatus(provider);
  let tokens = loadTokens(provider);
  const expired = !!tokens?.expiry_date && tokens.expiry_date <= Date.now();
  if (expired && tokens.refresh_token && !(spec.mcp && !tokens.mcp)) tokens = await getValidTokens(provider);
  const granted = String(tokens?.scope || '')
    .split(/[\s,]+/)
    .filter(Boolean);
  const missingScopes = (spec.auth.scopes || []).filter((scope) => !scopeGranted(granted, scope));
  // Los tokens guardados antes de que el complemento pasara a MCP remoto no sirven para su servidor MCP:
  // se conservan, pero piden volver a conectar para activar las herramientas del agente.
  const legacy = Boolean(spec.mcp && tokens?.access_token && !tokens.mcp);
  const current = !legacy && !!tokens?.access_token && (!tokens.expiry_date || tokens.expiry_date > Date.now());
  const state = _pending.has(provider)
    ? 'connecting'
    : !cfg.configured
      ? 'unconfigured'
      : expired && !tokens
        ? 'unavailable'
        : !tokens?.access_token
          ? 'disconnected'
          : !current
            ? 'reauth_required'
            : missingScopes.length
              ? 'missing_scopes'
              : 'connected';
  const connected = state === 'connected';
  const messages = {
    connecting: 'Completa la autorización en el navegador',
    unconfigured: 'Falta registrar y configurar una aplicación OAuth',
    unavailable: 'No se pudo renovar la autorización; comprueba la conexión y vuelve a conectar si continúa',
    disconnected: 'Cuenta desconectada',
    reauth_required: legacy
      ? 'Vuelve a conectar la cuenta para que el agente pueda usar sus herramientas'
      : 'La autorización venció; vuelve a conectar la cuenta',
    missing_scopes: 'Faltan permisos; vuelve a autorizar la cuenta',
    connected: 'Autorización vigente',
  };
  return {
    provider,
    configured: cfg.configured,
    client_id_masked: cfg.client_id_masked,
    public_app: cfg.public_app,
    connected,
    state,
    health: HEALTH[state],
    status_message: messages[state],
    missing_scopes: missingScopes,
    ...(spec.auth.mail_scopes?.length ? {
      mail_enabled: Boolean(current && tokens.mail_enabled && tokens.account &&
        spec.auth.mail_scopes.every((scope) => scopeGranted(granted, scope))),
    } : {}),
    account: tokens?.account || null,
    expiry_date: tokens ? tokens.expiry_date || null : null,
    scope: tokens ? tokens.scope || null : null,
    auth_type: spec.auth.type,
    redirect_hint: `http://127.0.0.1:${spec.auth.callback_port}${spec.auth.callback_path}`,
  };
}

function disableMail(provider) {
  cancelConnect(provider);
  const tokens = loadTokens(provider);
  if (tokens?.mail_enabled) _saveTokens(provider, { ...tokens, mail_enabled: false });
}

async function disconnect(provider) {
  cancelConnect(provider);
  _clearTokens(provider);
  _mirrorDelete(provider);
  return { success: true };
}

module.exports = {
  disableMail,
  scopeGranted,
  saveOAuthConfig,
  loadOAuthConfig,
  loadTokens,
  getValidTokens,
  beginConnect,
  cancelConnect,
  probeAccount,
  getStatus,
  disconnect,
};
