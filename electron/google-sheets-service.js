const { AsyncLocalStorage } = require('node:async_hooks');
const store = require('./autoimg-user-store');
const { fetchWithRetry } = require('./autoimg-google-fetch');
const { neutralizeCells } = require('./sheets-formula-guard');
const { AUTOIMG_SHEET_TABS, listMissingAutoImgTabs } = require('./autoimg-sheet-rows');
const {
  getOAuthConfigStatus,
  saveOAuthConfig,
  requireOAuthConfig: _requireConfig,
  assertAuthSessionCurrent,
  captureAuthSession: _captureAuthSession,
  isAuthSessionCurrent: _isAuthSessionCurrent,
  sessionStoreKey: _sessionStoreKey,
  getValidTokens,
  isInvalidGrantResponse,
  REAUTH_REQUIRED_MESSAGE,
} = require('./google-session');
const { googleApiFetch } = require('./google-api-fetch');
const {
  findAvailablePort,
} = require('./autoimg-oauth-flow');
const { exchangeBrowserOAuthCode } = require('./cloud-connector-common');
const { beginBrowserOAuthFlow: startBrowserOAuthFlow, createPendingFlow } = require('./oauth-session');
const {
  setActiveUser,
  clearActiveUser,
  getActiveEmail,
  normalizeEmail,
  maskEmail,
  onActiveUserChange,
} = require('./autoimg-user-scope');

const SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

const _oauthFlow = createPendingFlow();

let _sheetId = null;
let _sheetMeta = null;

onActiveUserChange(() => {
  _sheetId = null;
  _sheetMeta = null;
});

const pinnedSessions = new AsyncLocalStorage();

function _currentAuthSession() {
  return pinnedSessions.getStore() || _captureAuthSession();
}

async function _withPinnedSession(fn) {
  return pinnedSessions.run(_currentAuthSession(), fn);
}

function _buildAuthUrl(redirectUri, codeChallenge, state) {
  const cfg = _requireConfig();
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',
    prompt: 'select_account consent',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

function cancelBrowserOAuthFlow() {
  _oauthFlow.cancel();
}

async function beginBrowserOAuthFlow(onComplete, onError) {
  return startBrowserOAuthFlow(_oauthFlow, {
    label: 'Google',
    resolveTarget: async () => {
      const port = await findAvailablePort();
      return { port, redirectUri: `http://127.0.0.1:${port}` };
    },
    buildAuthUrl: _buildAuthUrl,
    connect: async (code, { redirectUri }) => {
      await exchangeCode(code, redirectUri);
      return getAuthStatus();
    },
    onComplete,
    onError,
  });
}

async function exchangeCode(code, redirectUri) {
  const cfg = _requireConfig();
  const uri = redirectUri || _oauthFlow.slots.redirectUri;
  const codeVerifier = _oauthFlow.slots.codeVerifier;
  if (!uri || !codeVerifier) throw new Error('Flujo OAuth no iniciado');
  const data = await exchangeBrowserOAuthCode({
    fetch: fetchWithRetry,
    tokenUrl: 'https://oauth2.googleapis.com/token',
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      redirect_uri: uri,
      grant_type: 'authorization_code',
      code_verifier: codeVerifier,
    }),
    fetchOpts: { retries: 0 },
    invalidGrant: isInvalidGrantResponse,
    reauthMessage: REAUTH_REQUIRED_MESSAGE,
    oauthError: (errBody) => `Error OAuth: ${errBody}`,
    noRefreshTokenMessage:
      'Google no devolvió un refresh token. Revoca el acceso de la app en myaccount.google.com/permissions y vuelve a conectar.',
  });
  const tokens = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expiry_date: Date.now() + (data.expires_in || 3600) * 1000,
    ...(typeof data.scope === 'string' ? { scope: data.scope } : {}),
  };
  const email = await _resolveGoogleEmail(tokens.access_token);
  if (!email) {
    throw new Error('No se pudo identificar la cuenta de Google. Verifica tu conexión e intenta conectar de nuevo.');
  }
  const userKey = setActiveUser(email);
  if (!userKey) {
    throw new Error('No se pudo establecer el scope de la cuenta de Google.');
  }
  store.saveTokensForUserKey(userKey, tokens);
  store.clearTokensLegacyPaths();
  return tokens;
}

async function _resolveGoogleEmail(accessToken) {
  if (!accessToken) return null;
  try {
    const res = await fetchWithRetry('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    const info = await res.json();
    const email = info && info.email;
    return typeof email === 'string' && email ? email : null;
  } catch {
    console.warn('No se pudo consultar el correo de la cuenta de Google.');
    return null;
  }
}

async function getAuthStatus() {
  const session = _currentAuthSession();
  const tokens = await getValidTokens(session);
  if (!tokens) return { authenticated: false };
  let res;
  try {
    res = await googleApiFetch('https://www.googleapis.com/oauth2/v2/userinfo', {}, { session });
    if (res.status === 401 || res.status === 403) return { authenticated: false };
    if (!res.ok) throw new Error('Google no pudo verificar la cuenta.');
  } catch (err) {
    assertAuthSessionCurrent(session);
    if (err.message === REAUTH_REQUIRED_MESSAGE || !store.loadTokens()) return { authenticated: false };
    if (tokens.access_token) {
      const email = getActiveEmail() || undefined;
      return {
        authenticated: true,
        unreachable: true,
        email,
        email_masked: email ? maskEmail(email) : undefined,
      };
    }
    return { authenticated: false };
  }
  const info = await res.json().catch(() => {
    throw new Error('Google devolvió información de cuenta ilegible.');
  });
  assertAuthSessionCurrent(session);
  const email = info?.email;
  if (typeof email !== 'string' || !email.trim()) throw new Error('Google no identificó la cuenta.');
  const currentTokens = store.loadTokens();
  if (!currentTokens) return { authenticated: false };
  if (getActiveEmail() !== normalizeEmail(email)) {
    setActiveUser(email);
    store.saveTokens(currentTokens);
  }
  return { authenticated: true, email, email_masked: maskEmail(email) };
}

async function revokeGoogleToken(token) {
  try {
    const response = await fetchWithRetry(
      'https://oauth2.googleapis.com/revoke',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `token=${encodeURIComponent(token)}`,
      },
      { retries: 0 },
    );
    if (response.ok) return;
    throw new Error(`Google rechazó la revocación (HTTP ${response.status}).`);
  } catch (cause) {
    throw new Error('No se pudo confirmar la revocación de acceso en Google.', { cause });
  }
}

async function revokeAuth() {
  cancelBrowserOAuthFlow();
  const session = _captureAuthSession();
  const tokens = store.loadTokens();
  try {
    if (tokens?.access_token) await revokeGoogleToken(tokens.access_token);
  } finally {
    store.clearTokensForUserKey(_sessionStoreKey(session));
    if (_isAuthSessionCurrent(session)) clearActiveUser();
    _sheetId = null;
    _sheetMeta = null;
  }
  return { success: true };
}

async function _apiFetch(url, options = {}) {
  const session = _currentAuthSession();
  const res = await googleApiFetch(url, options, {
    session,
    authErrorMessage: 'No autenticado con Google. Conecta tu cuenta en AutoIMG.',
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Google API error (${res.status}): ${err}`);
  }
  return res;
}

function parseSheetId(input) {
  const trimmed = String(input || '').trim();
  if (!trimmed) return '';
  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,128})/);
  if (urlMatch) return urlMatch[1];
  if (/^[a-zA-Z0-9_-]{10,128}$/.test(trimmed)) return trimmed;
  throw new Error('ID de hoja de cálculo inválido');
}

function _getTabNames() {
  return (_sheetMeta?.sheets || []).map((s) => s.properties?.title).filter(Boolean);
}

async function _refreshSheetMeta() {
  if (!_sheetId) return;
  const res = await _apiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(_sheetId)}?fields=properties.title,sheets.properties`,
  );
  _sheetMeta = await res.json();
}

async function _createSheetTabs(tabNames) {
  if (!_sheetId || !tabNames.length) return;
  await _apiFetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(_sheetId)}:batchUpdate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requests: tabNames.map((title) => ({ addSheet: { properties: { title } } })),
    }),
  });
}

async function ensureAutoImgTabs() {
  if (!_sheetId) return { created_tabs: [] };
  const missing = listMissingAutoImgTabs(_getTabNames());
  if (!missing.length) return { created_tabs: [] };

  await _createSheetTabs(missing);
  await _refreshSheetMeta();

  for (const tabName of missing) {
    const header = AUTOIMG_SHEET_TABS[tabName];
    if (header?.length) {
      await writeRange(`${tabName}!A1`, [header]);
    }
  }

  return { created_tabs: missing };
}

async function openSpreadsheet(rawId) {
  return _withPinnedSession(async () => _openSpreadsheetPinned(rawId));
}

async function _openSpreadsheetPinned(rawId) {
  const sheetId = parseSheetId(rawId);
  if (!sheetId) throw new Error('ID de Sheet inválido');
  const res = await _apiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}?fields=properties.title,sheets.properties`,
  );
  const data = await res.json();
  const name = data.properties?.title || '';
  assertAuthSessionCurrent(_currentAuthSession());
  _sheetId = sheetId;
  _sheetMeta = data;
  try {
    const { created_tabs } = await ensureAutoImgTabs();
    assertAuthSessionCurrent(_currentAuthSession());
    store.saveSheetConfig(sheetId, name);
    return {
      success: true,
      sheet_id: sheetId,
      name,
      sheets: _getTabNames(),
      created_tabs,
    };
  } catch (err) {
    _sheetId = null;
    _sheetMeta = null;
    throw err;
  }
}

function getStoredSheetConfig() {
  const stored = store.loadSheetConfig();
  return {
    sheet_id: _sheetId || stored.sheet_id || '',
    name: _sheetMeta?.properties?.title || stored.name || '',
    linked: Boolean(_sheetId),
  };
}

async function restorePersistedSheet() {
  if (_sheetId) {
    await ensureAutoImgTabs();
    return getStoredSheetConfig();
  }
  const stored = store.loadSheetConfig();
  if (!stored.sheet_id) return getStoredSheetConfig();
  const tokens = await getValidTokens();
  if (!tokens) return getStoredSheetConfig();
  await openSpreadsheet(stored.sheet_id);
  return getStoredSheetConfig();
}

function getSheetId() {
  return _sheetId;
}

function _mapBatchGetResult(ranges, valueRanges) {
  const byRange = Object.fromEntries(ranges.map((range) => [range, []]));
  (valueRanges || []).forEach((entry, i) => {
    const key = ranges[i];
    if (key) byRange[key] = entry.values || [];
  });
  return byRange;
}

async function readRange(range) {
  if (!_sheetId) throw new Error('No hay Sheet abierto. Usa autoimg_sheets_open primero.');
  const encoded = encodeURIComponent(range);
  const res = await _apiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(_sheetId)}/values/${encoded}`,
  );
  const data = await res.json();
  return { values: data.values || [] };
}

async function readRanges(ranges) {
  if (!_sheetId) throw new Error('No hay Sheet abierto. Usa autoimg_sheets_open primero.');
  if (!ranges.length) return {};
  const qs = new URLSearchParams();
  for (const range of ranges) qs.append('ranges', range);
  const res = await _apiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(_sheetId)}/values:batchGet?${qs.toString()}`,
  );
  const data = await res.json();
  return _mapBatchGetResult(ranges, data.valueRanges);
}

async function writeRange(range, values) {
  return _withPinnedSession(async () => _writeRangePinned(range, values));
}

async function _writeRangePinned(range, values) {
  if (!_sheetId) throw new Error('No hay Sheet abierto.');
  const encoded = encodeURIComponent(range);
  const res = await _apiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(_sheetId)}/values/${encoded}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: neutralizeCells(values) }),
    },
  );
  const data = await res.json();
  return { updated: data.updatedCells || 0 };
}

async function appendRow(range, values) {
  return _withPinnedSession(async () => _appendRowPinned(range, values));
}

async function _appendRowPinned(range, values) {
  if (!_sheetId) throw new Error('No hay Sheet abierto.');
  const encoded = encodeURIComponent(range);
  const res = await _apiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(_sheetId)}/values/${encoded}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: neutralizeCells([values]) }),
    },
  );
  const data = await res.json();
  const updatedRange = data.updates?.updatedRange || '';
  const rowMatch = updatedRange.match(/!A(\d+)/);
  return { row: rowMatch ? Number(rowMatch[1]) : 0 };
}

async function batchWriteRanges(updates) {
  return _withPinnedSession(async () => _batchWriteRangesPinned(updates));
}

async function _batchWriteRangesPinned(updates) {
  if (!updates.length) return { updated: 0 };
  if (!_sheetId) throw new Error('No hay Sheet abierto.');
  const data = updates.map((u) => ({
    range: u.range,
    values: neutralizeCells(u.values),
  }));
  const res = await _apiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(_sheetId)}/values:batchUpdate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ valueInputOption: 'USER_ENTERED', data }),
    },
  );
  const result = await res.json();
  return { updated: result.totalUpdatedCells || 0 };
}

module.exports = {
  getOAuthConfigStatus,
  saveOAuthConfig,
  beginBrowserOAuthFlow,
  cancelBrowserOAuthFlow,
  exchangeCode,
  getAuthStatus,
  revokeAuth,
  openSpreadsheet,
  getStoredSheetConfig,
  restorePersistedSheet,
  getSheetId,
  readRange,
  readRanges,
  writeRange,
  appendRow,
  batchWriteRanges,
  withPinnedGoogleSession: _withPinnedSession,
  getValidTokens,
  isInvalidGrantResponse,
  REAUTH_REQUIRED_MESSAGE,
};
