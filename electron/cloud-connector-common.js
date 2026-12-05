'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 50 * 1024 * 1024;
let _overrides = null;

function _deps() {
  return (
    _overrides || {
      session: require('./connections-session'),
      fetch: require('./autoimg-google-fetch').fetchWithRetry,
    }
  );
}

class ConnectionError extends Error {
  constructor(provider, code, message) {
    super(message);
    this.name = 'ConnectionError';
    this.provider = provider;
    this.code = code;
  }
}

function connectionErrorResult(err) {
  return err instanceof ConnectionError
    ? JSON.stringify({ error: err.message, code: err.code, provider: err.provider })
    : null;
}

function connectorStatus(status) {
  if (status === 403 || status === 423) return 'connector_blocked';
  if (status === 405 || status === 501) return 'connector_operation_unavailable';
  if (status === 429 || status >= 500) return 'connector_temporary_failure';
}

function _httpError(provider, label, res) {
  const retry = res.headers?.get?.('retry-after');
  const message =
    {
      401: `${label} rechazó la autorización. Vuelve a conectar la cuenta en Complementos.`,
      403: `${label} rechazó la operación: la cuenta no tiene acceso a este recurso o faltan permisos`,
      404: `${label} no encontró el recurso o la cuenta no tiene acceso`,
      409: `El recurso ya existe o está en conflicto en ${label}`,
      412: `El recurso cambió en ${label} desde que se consultó; vuelve a leerlo`,
      423: `El recurso está bloqueado en ${label}; ciérralo en otras aplicaciones e inténtalo de nuevo`,
      429: `${label} limitó las solicitudes${retry ? `; espera ${retry} s` : ''} e inténtalo más tarde`,
    }[res.status] || `${label} respondió con el estado ${res.status}`;
  const err =
    res.status === 401 ? new ConnectionError(provider, 'connection_reauth_required', message) : new Error(message);
  err.status = res.status;
  return Object.assign(err, { code: err.code ?? connectorStatus(res.status) });
}

async function bearerRequest({
  fetch: fetchImpl,
  url,
  options = {},
  fetchOpts,
  getTokens,
  hasAuthToken = (tokens) => Boolean(tokens && tokens.access_token),
  missingTokenError,
  onFetchError,
  assertSessionCurrent,
  canRefresh,
  refresh,
}) {
  const tokens = await getTokens();
  if (!hasAuthToken(tokens)) throw missingTokenError();
  if (assertSessionCurrent) assertSessionCurrent();
  const headers = { ...(options.headers || {}), Authorization: `Bearer ${tokens.access_token}` };
  let res;
  try {
    res = await fetchImpl(url, { ...options, headers }, fetchOpts);
  } catch (err) {
    throw onFetchError ? onFetchError(err) : err;
  }
  if (assertSessionCurrent) assertSessionCurrent();
  if (res.status === 401 && typeof refresh === 'function' && canRefresh(tokens)) {
    const refreshed = await refresh(tokens, res);
    if (refreshed) {
      headers.Authorization = `Bearer ${refreshed.access_token}`;
      res = await fetchImpl(url, { ...options, headers }, fetchOpts);
      if (assertSessionCurrent) assertSessionCurrent();
    }
  }
  return res;
}

function credentialId(tokens) {
  const value = tokens?.refresh_token || tokens?.access_token;
  return value ? crypto.createHash('sha256').update(value).digest('hex') : null;
}

function connectionCredentialId(provider) {
  return credentialId(_deps().session.loadTokens(provider));
}

function assertCredential(tokens, expected, label) {
  if (expected && credentialId(tokens) !== expected) {
    throw new Error(`La conexión de ${label} cambió. Solicita una nueva aprobación.`);
  }
}

function tokensForAccount(tokens, expected, provider, label, rejectAccountChange) {
  if (tokens && expected !== undefined && tokens.account !== expected) {
    if (rejectAccountChange) {
      throw new ConnectionError(provider, 'connection_account_mismatch',
        `La cuenta de ${label} cambió. Confirma la cuenta antes de continuar.`);
    }
    return null;
  }
  return tokens;
}

async function request(provider, label, url, options = {}, { raw = false, account, pinnedTokens, fetchOpts, expectedCredential, rejectAccountChange } = {}) {
  const { session, fetch } = _deps();
  const res = await bearerRequest({
    fetch,
    url,
    options: {
      ...options,
      ...(account === undefined ? {} : { redirect: 'error' }),
      headers: { Accept: 'application/json', ...(options.headers || {}) },
    },
    fetchOpts: { provider: `connections:${provider}`, timeoutMs: 120_000, ...fetchOpts },
    getTokens: async () => {
      const tokens = pinnedTokens || (await session.getValidTokens(provider));
      assertCredential(tokens, expectedCredential, label);
      return tokensForAccount(tokens, account, provider, label, rejectAccountChange);
    },
    assertSessionCurrent: pinnedTokens ? () => {
      const current = session.loadTokens(provider);
      if (!current?.mail_enabled || current.access_token !== pinnedTokens.access_token) {
        const err = new Error('La conexión de correo cambió. Vuelve a revisar el borrador');
        err.transport = options.method === 'POST';
        throw err;
      }
    } : undefined,
    missingTokenError: () => new ConnectionError(provider, 'connection_unavailable',
      `No se pudo obtener la autorización de ${label}. Revisa la conexión en Complementos.`),
    onFetchError: () => {
      const err = new Error(`Sin respuesta de ${label}`);
      err.transport = true;
      err.code = 'connector_temporary_failure';
      return err;
    },
  });
  if (!res.ok) throw _httpError(provider, label, res);
  if (raw) return res;
  return res.status === 204 ? {} : res.json().catch(() => {
    const err = new Error(`Respuesta incompleta de ${label}`);
    err.transport = true;
    err.code = 'connector_temporary_failure';
    throw err;
  });
}

function browserOAuthCallbackHandlers({ label, connect, onComplete, onError, cancel }) {
  return {
    onCode: async (code) => {
      try {
        const status = await connect(code);
        onComplete(status);
      } catch (err) {
        onError(err);
      } finally {
        cancel();
      }
    },
    onDenied: (reason) => {
      onError(new Error(reason === 'access_denied' ? `Autorización cancelada en ${label}` : String(reason)));
      cancel();
    },
    onTimeout: (err) => {
      onError(err);
      cancel();
    },
  };
}

function wireOAuthCallbackServer(serverPromise, { isCurrent, setStop, onError, cancel }) {
  serverPromise
    .then(({ stop }) => {
      if (isCurrent()) setStop(stop);
      else stop();
    })
    .catch((err) => {
      if (!isCurrent()) return;
      onError(err);
      cancel();
    });
}

async function exchangeBrowserOAuthCode({
  fetch: fetchImpl,
  tokenUrl,
  body,
  fetchOpts,
  invalidGrant,
  reauthMessage,
  oauthError,
  noRefreshTokenMessage,
}) {
  const res = await fetchImpl(tokenUrl, { method: 'POST', body }, fetchOpts);
  if (!res.ok) {
    const errBody = await res.text();
    if (invalidGrant(errBody)) throw new Error(reauthMessage);
    throw new Error(oauthError(errBody));
  }
  const data = await res.json();
  if (!data.access_token || typeof data.refresh_token !== 'string' || !data.refresh_token) {
    throw new Error(noRefreshTokenMessage);
  }
  return data;
}

function accountContext(provider, label, anyOf) {
  const tokens = _deps().session.loadTokens(provider);
  if (!tokens || (!tokens.access_token && !tokens.refresh_token)) {
    throw new ConnectionError(
      provider,
      'connection_required',
      `Conecta tu cuenta de ${label} en Complementos antes de usar esta herramienta.`,
    );
  }
  const scopes = [
    ...new Set(
      String(tokens.scope || '')
        .split(/[\s,]+/)
        .filter(Boolean),
    ),
  ].sort();
  if (!anyOf.some((need) => scopes.some((scope) => scope === need || scope.endsWith(`/${need}`)))) {
    throw new ConnectionError(
      provider,
      'connection_missing_scopes',
      `Falta el permiso ${anyOf[0]} en ${label}. Vuelve a conectar la cuenta en Complementos.`,
    );
  }
  return { account: tokens.account || `Cuenta de ${label}`, scopes };
}

function assertSize(bytes) {
  if (bytes > MAX_BYTES) throw new Error('El archivo excede 50 MiB; el agente no lo transfiere');
}

function _hashes(bytes) {
  const digest = (algorithm) => crypto.createHash(algorithm).update(bytes).digest('hex');
  return { sha256: digest('sha256'), md5: digest('md5'), sha1: digest('sha1') };
}

async function saveDraft(dir, name, bytes) {
  assertSize(bytes.length);
  const safe =
    String(name || 'archivo')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .trim()
      .slice(0, 150) || 'archivo';
  await fs.promises.mkdir(dir, { recursive: true });
  const target = path.join(dir, `${crypto.randomUUID().slice(0, 8)}-${safe}`);
  await fs.promises.writeFile(target, bytes, { flag: 'wx' });
  return { draft_name: path.basename(target), draft_path: target, size: bytes.length, sha256: _hashes(bytes).sha256 };
}

async function readDraft(dir, name, maxBytes = MAX_BYTES) {
  const value = String(name || '');
  if (!value || path.isAbsolute(value) || value.split(/[\\/]/).includes('..'))
    throw new Error(`Borrador no válido: ${value}`);
  const root = await fs.promises.realpath(dir).catch(() => null);
  const target = path.join(dir, value);
  const real = root && (await fs.promises.realpath(target).catch(() => null));
  if (
    !real ||
    path.normalize(real).toLowerCase() !== path.normalize(target).toLowerCase() ||
    !real.toLowerCase().startsWith(`${root.toLowerCase()}${path.sep}`)
  ) {
    throw new Error(`No existe el borrador ${value}`);
  }
  const stat = await fs.promises.stat(real);
  if (!stat.isFile()) throw new Error(`No existe el borrador ${value}`);
  if (stat.size > maxBytes && maxBytes !== MAX_BYTES) throw new Error('El adjunto excede el tamaño permitido');
  assertSize(stat.size);
  const bytes = await fs.promises.readFile(real);
  return { name: path.basename(real), path: real, bytes, size: bytes.length, ..._hashes(bytes) };
}

async function write(send, verify) {
  try {
    return await send();
  } catch (err) {
    if (!(err.transport || err.status >= 500)) throw err;
    if (verify) {
      try {
        const confirmed = await verify();
        if (confirmed) return { ...confirmed, reconciled: true };
      } catch {}
    }
    const uncertain = new Error(
      `${err.message}. No se pudo confirmar si el cambio se aplicó; consulta el recurso antes de repetirlo`,
    );
    uncertain.uncertain = true;
    throw uncertain;
  }
}

function matrix(values) {
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.some(
      (row) =>
        !Array.isArray(row) ||
        row.some((cell) => cell !== null && !['string', 'number', 'boolean'].includes(typeof cell)),
    )
  ) {
    throw new Error('values debe ser una lista de filas con textos, números o booleanos');
  }
  return values;
}

function sameValues(actual, expected) {
  const norm = (rows) => {
    const out = rows.map((row) => {
      const cells = row.map((cell) => (cell === null || cell === undefined ? '' : String(cell)));
      while (cells.length && cells[cells.length - 1] === '') cells.pop();
      return cells;
    });
    while (out.length && !out[out.length - 1].length) out.pop();
    return JSON.stringify(out);
  };
  return norm(actual || []) === norm(expected || []);
}

module.exports = {
  request,
  accountContext,
  connectionCredentialId,
  ConnectionError,
  connectionErrorResult,
  assertSize,
  saveDraft,
  readDraft,
  write,
  matrix,
  sameValues,
  bearerRequest,
  browserOAuthCallbackHandlers,
  wireOAuthCallbackServer,
  exchangeBrowserOAuthCode,
  connectionTokens: (provider) => _deps().session.loadTokens(provider),
  _setDeps: (deps) => {
    _overrides = deps;
  },
};
