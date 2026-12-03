'use strict';

const catalog = require('../shared/connections-catalog.json');

const AUTH_TYPES = new Set(['oauth_secret', 'oauth_pkce', 'mcp_oauth']);

function _mcpSpec(raw) {
  const mcp = raw && raw.mcp;
  if (!mcp || typeof mcp.url !== 'string' || !mcp.url.startsWith('https://')) return null;
  return { url: mcp.url, registration: mcp.registration === 'manual' ? 'manual' : 'dynamic' };
}

// De dónde salen las herramientas del agente y qué credenciales pide; null si la entrada no es válida.
function _toolSource(raw, auth) {
  if (auth.type !== 'mcp_oauth') {
    if (typeof auth.authorize_url !== 'string' || typeof auth.token_url !== 'string') return null;
    const agentTools = raw.agent_tools === 'none' ? 'none' : 'native';
    return { mcp: null, agent_tools: agentTools, requires_client_secret: auth.requires_client_secret !== false };
  }
  const mcp = _mcpSpec(raw);
  const manual = mcp?.registration === 'manual' && auth.requires_client_secret !== false;
  return mcp && { mcp, agent_tools: 'mcp', requires_client_secret: manual };
}

function _normalizeSpec(id, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const auth = raw.auth || {};
  if (!AUTH_TYPES.has(auth.type)) return null;
  const source = _toolSource(raw, auth);
  if (!source) return null;
  const scopes = Array.isArray(auth.scopes) ? auth.scopes.filter((s) => typeof s === 'string') : [];
  return {
    id,
    label: String(raw.label || id),
    description: String(raw.description || ''),
    docs: typeof raw.docs === 'string' ? raw.docs : '',
    category: typeof raw.category === 'string' ? raw.category : '',
    mcp: source.mcp,
    agent_tools: source.agent_tools,
    auth: {
      type: auth.type,
      authorize_url: auth.authorize_url,
      token_url: auth.token_url,
      token_auth: auth.token_auth === 'basic' ? 'basic' : 'form',
      scopes,
      mail_scopes: auth.mail_scopes || [],
      callback_port: Number(auth.callback_port) > 0 ? Number(auth.callback_port) : 42831,
      callback_path: typeof auth.callback_path === 'string' && auth.callback_path.startsWith('/')
        ? auth.callback_path
        : '/callback',
      requires_client_secret: source.requires_client_secret,
      extra_authorize: auth.extra_authorize && typeof auth.extra_authorize === 'object' ? auth.extra_authorize : {},
      extra_token: auth.extra_token && typeof auth.extra_token === 'object' ? auth.extra_token : {},
    },
    status: raw.status && typeof raw.status === 'object' && typeof raw.status.url === 'string'
      ? {
          url: raw.status.url,
          account_field: typeof raw.status.account_field === 'string' ? raw.status.account_field : '',
          headers: raw.status.headers && typeof raw.status.headers === 'object' ? raw.status.headers : {},
        }
      : null,
  };
}

let _cache = null;

function listProviders() {
  if (_cache === null) {
    _cache = {};
    const providers = catalog && catalog.providers;
    if (providers && typeof providers === 'object') {
      for (const [id, raw] of Object.entries(providers)) {
        const spec = _normalizeSpec(id, raw);
        if (spec) _cache[id] = spec;
      }
    }
  }
  return Object.values(_cache);
}

function listCategories() {
  const raw = catalog && catalog.categories;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c) => c && typeof c.id === 'string')
    .map((c) => ({ id: c.id, label: String(c.label || c.id) }));
}

function getProvider(id) {
  const spec = listProviders().find((p) => p.id === id);
  if (!spec) {
    const err = new Error(`Proveedor de conexión desconocido: ${id}`);
    err.code = 'unknown_provider';
    throw err;
  }
  return spec;
}

// Estado de conexión → vocabulario de salud compartido con los servidores MCP
// (backend/core/integrations/connector_states.py).
const CONNECTOR_HEALTH = {
  connecting: 'connecting',
  unconfigured: 'disconnected',
  unavailable: 'degraded',
  disconnected: 'disconnected',
  reauth_required: 'needs_auth',
  missing_scopes: 'needs_auth',
  connected: 'healthy',
};

module.exports = { listProviders, listCategories, getProvider, CONNECTOR_HEALTH };
