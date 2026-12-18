const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const realpathAsync = require('util').promisify(fs.realpath);
const os = require('os');
const path = require('path');
const { assertAllowedReadPath, assertPathNotSymlink, assertPathNotSymlinkAsync } = require('./path-allowlist');

const TOKEN_TTL_MS = 30 * 60 * 1000;
const MAX_CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_STAGED_FILE_BYTES = 1024 * 1024 * 1024;
const MAX_STAGED_SESSIONS_PER_WINDOW = 4;
const MAX_STAGED_SESSIONS_TOTAL = 12;
const MAX_STAGED_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_STAGED_AGE_MS = 6 * 60 * 60 * 1000;
const STAGED_DIR_PREFIX = 'antares-staged-';
const PATH_CONTAINER_KEYS = new Set(['files', 'image_paths', 'localimagepaths']);
const SUSPICIOUS_PATH_KEYS = new Set([
  'path',
  'file_path',
  'filepath',
  'output_path',
  'outputpath',
  'output_dir',
  'outputdir',
  'output_folder',
  'outputfolder',
  'excelpath',
  'pdf_path',
  'stamp_path',
  'file_token',
  'filetoken',
  'excel_file_token',
  'spreadsheet_token',
  'result_file_token',
  'cache_token',
]);
const GENERIC_OUTPUT_PATH_KEYS = [
  'output_path',
  'outputPath',
  'output_dir',
  'outputDir',
  'output_folder',
  'outputFolder',
];
const WRITE_PATH_KEYS = new Set(GENERIC_OUTPUT_PATH_KEYS.map((k) => k.toLowerCase()));
const EMPTY_PATH_KEY_SET = new Set();

const _capabilities = new Map();
const _stagedSessions = new Map();
const _retainedSessions = new Map();
const _allStagedSessions = [_stagedSessions, _retainedSessions];
let _stagedRoot = null;
let _sweepTimer = null;
let _retiringStagedBytes = 0;

function _logCapabilityDenial(reason) {
  try {
    require('./app-log').appendLogEvent('WARN', 'security.rejected', {
      component: 'electron',
      outcome: 'rejected',
      reason,
    });
  } catch { console.warn('No se pudo registrar el rechazo del archivo.'); }
}

function _now() {
  return Date.now();
}

function _getStagedRoot() {
  if (_stagedRoot) return _stagedRoot;
  _stagedRoot = path.join(os.tmpdir(), `${STAGED_DIR_PREFIX}${process.pid}`);
  return _stagedRoot;
}

function _ensureSweep() {
  if (_sweepTimer) return;
  _sweepTimer = setInterval(() => sweepExpired(), 5 * 60 * 1000);
  if (_sweepTimer.unref) _sweepTimer.unref();
}

function _cleanupSweep() {
  if (_sweepTimer) {
    clearInterval(_sweepTimer);
    _sweepTimer = null;
  }
}

function _newToken(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

function _isExpired(entry) {
  return entry.expiresAt <= _now();
}

function createFileCapability({ filePath, mode, webContentsId, name, size }) {
  if (!filePath || typeof filePath !== 'string') throw new Error('filePath required');
  const resolved = path.resolve(filePath);
  assertPathNotSymlink(resolved);
  const stat = fs.lstatSync(resolved);
  if (mode === 'read' && !stat.isFile()) throw new Error('not a file');
  if (mode === 'write' && stat.isSymbolicLink()) throw new Error('symbolic links not allowed');
  const token = _newToken(mode === 'read' ? 'antares-read' : 'antares-write');
  const entry = {
    token,
    mode,
    path: resolved,
    realPath: fs.realpathSync(resolved),
    name: name || path.basename(resolved),
    size: typeof size === 'number' ? size : stat.size,
    webContentsId: webContentsId ?? null,
    createdAt: _now(),
    expiresAt: _now() + TOKEN_TTL_MS,
  };
  _capabilities.set(token, entry);
  _ensureSweep();
  return entry;
}

async function createFileCapabilityAsync({ filePath, mode, webContentsId, name, size }) {
  if (!filePath || typeof filePath !== 'string') throw new Error('filePath required');
  const resolved = path.resolve(filePath);
  const stat = await assertPathNotSymlinkAsync(resolved);
  if (mode === 'read' && !stat.isFile()) throw new Error('not a file');
  if (mode === 'write' && stat.isSymbolicLink()) throw new Error('symbolic links not allowed');
  const token = _newToken(mode === 'read' ? 'antares-read' : 'antares-write');
  const entry = {
    token,
    mode,
    path: resolved,
    realPath: await realpathAsync(resolved),
    name: name || path.basename(resolved),
    size: typeof size === 'number' ? size : stat.size,
    webContentsId: webContentsId ?? null,
    createdAt: _now(),
    expiresAt: _now() + TOKEN_TTL_MS,
  };
  _capabilities.set(token, entry);
  _ensureSweep();
  return entry;
}

let _dirRealpathMemo = null;

function _realpathForCheck(filePath) {
  if (fs.lstatSync(filePath).isSymbolicLink()) return fs.realpathSync(filePath);
  if (!_dirRealpathMemo) {
    _dirRealpathMemo = new Map();
    queueMicrotask(() => {
      _dirRealpathMemo = null;
    });
  }
  const dir = path.dirname(filePath);
  let realDir = _dirRealpathMemo.get(dir);
  if (realDir === undefined) {
    realDir = fs.realpathSync(dir);
    _dirRealpathMemo.set(dir, realDir);
  }
  return path.join(realDir, path.basename(filePath));
}

function resolveCapability(token, expectedMode, webContentsId) {
  if (typeof token !== 'string' || !token) throw new Error('invalid token');
  const entry = _capabilities.get(token);
  if (!entry) throw new Error('capability not found or expired');
  if (_isExpired(entry)) {
    _capabilities.delete(token);
    throw new Error('capability expired');
  }
  if (expectedMode && entry.mode !== expectedMode) {
    _logCapabilityDenial('capability_mode_mismatch');
    throw new Error('capability mode mismatch');
  }
  if (entry.webContentsId !== null && webContentsId !== null && entry.webContentsId !== webContentsId) {
    _logCapabilityDenial('capability_window_mismatch');
    throw new Error('capability not bound to this window');
  }
  const real = _realpathForCheck(entry.path);
  const matches = entry.realPath
    ? real === entry.realPath
    : process.platform === 'win32'
      ? real.toLowerCase() === entry.path.toLowerCase()
      : real === entry.path;
  if (!matches) {
    _logCapabilityDenial('capability_symlink_escape');
    throw new Error('path symlink escape detected');
  }
  return entry;
}

function revokeCapability(token) {
  _capabilities.delete(token);
}

async function cleanupStagedCapability(token, webContentsId = null) {
  const cap = _capabilities.get(token);
  if (!cap || !cap.staged || !cap.stagedSessionToken) return false;
  if (cap.webContentsId !== null && cap.webContentsId !== (webContentsId ?? null)) return false;
  await abortStagedSession(cap.stagedSessionToken);

  _capabilities.delete(token);
  return true;
}

function sweepExpired() {
  const now = _now();
  for (const [k, v] of _capabilities) {
    if (v.expiresAt <= now) _capabilities.delete(k);
  }
  for (const sessions of _allStagedSessions) {
    for (const [k, v] of sessions) {
      if (v.expiresAt <= now || now - v.createdAt >= MAX_STAGED_AGE_MS) {
        void abortStagedSession(k);
      }
    }
  }
  try {
    const { sweepIpcTempDirs } = require('./ipc-temp-cleanup');
    void sweepIpcTempDirs(now).catch(() => console.warn('Falló la limpieza de temporales IPC.'));
  } catch { console.warn('No se pudo iniciar la limpieza de temporales IPC.'); }
}

async function _ensureStagedRoot() {
  const root = _getStagedRoot();
  await fsp.mkdir(root, { recursive: true });
  return root;
}

function _findStaged(token) {
  return _stagedSessions.get(token) || _retainedSessions.get(token);
}

function _deleteStaged(token) {
  for (const sessions of _allStagedSessions) sessions.delete(token);
}

function _sumStagedBytes() {
  let sum = _retiringStagedBytes;
  for (const sessions of _allStagedSessions) {
    for (const session of sessions.values()) sum += session.bytesWritten + session.queuedBytes;
  }
  return sum;
}

function createStagedSession({ name, size, webContentsId }) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('name required');
  const safeName =
    path
      .basename(name)
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
      .slice(0, 120) || 'upload';
  if (typeof size === 'number' && size > MAX_STAGED_FILE_BYTES) throw new Error('staged file too large');
  const perWindow =
    webContentsId == null ? 0 : [..._stagedSessions.values()].filter((s) => s.webContentsId === webContentsId).length;
  if (perWindow >= MAX_STAGED_SESSIONS_PER_WINDOW) throw new Error('staged session limit reached for this window');
  if (_stagedSessions.size >= MAX_STAGED_SESSIONS_TOTAL) throw new Error('staged session limit reached');
  const stagedBytes = _sumStagedBytes();
  if (stagedBytes >= MAX_STAGED_TOTAL_BYTES)
    throw new Error('staged upload budget exhausted; wait for pending uploads');
  const token = _newToken('antares-staged');
  const root = _getStagedRoot();
  const tmpPath = path.join(root, `${token}_${safeName}`);
  const session = {
    token,
    name: safeName,
    size: typeof size === 'number' ? size : null,
    tmpPath,
    bytesWritten: 0,
    queuedBytes: 0,
    webContentsId: webContentsId ?? null,
    createdAt: _now(),
    expiresAt: _now() + TOKEN_TTL_MS,
    completing: false,
    pendingWrite: Promise.resolve(),
  };
  _stagedSessions.set(token, session);
  _ensureSweep();
  return session;
}

function _chunkToBuffer(chunk) {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof ArrayBuffer) return Buffer.from(chunk);
  if (ArrayBuffer.isView(chunk)) {
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  if (typeof chunk === 'string') {
    return Buffer.from(chunk, 'base64');
  }
  throw new Error('invalid chunk');
}

async function appendStagedChunk(token, chunk, webContentsId) {
  const session = _findStaged(token);
  if (!session) throw new Error('staged session not found');
  if (session.webContentsId !== null && webContentsId !== null && session.webContentsId !== webContentsId)
    throw new Error('staged session window mismatch');
  const expired = _isExpired(session);
  if (expired || _now() - session.createdAt >= MAX_STAGED_AGE_MS) {
    await abortStagedSession(token, webContentsId);
    throw new Error(expired ? 'staged session expired' : 'staged session lifetime exceeded');
  }
  if (_retainedSessions.has(token) || session.completing) throw new Error('staged session already completed');
  const buf = _chunkToBuffer(chunk);
  if (buf.length === 0) throw new Error('empty chunk');
  if (buf.length > MAX_CHUNK_BYTES) throw new Error('chunk too large');
  const stagedBytes = _sumStagedBytes();
  if (stagedBytes + buf.length > MAX_STAGED_TOTAL_BYTES) throw new Error('staged uploads exceed global budget');
  if (session.bytesWritten + session.queuedBytes + buf.length > MAX_STAGED_FILE_BYTES)
    throw new Error('staged file exceeds 1 GiB');
  session.queuedBytes += buf.length;
  const write = session.pendingWrite
    .then(async () => {
      if (_findStaged(token) !== session) throw new Error('staged session cancelled');
      await _ensureStagedRoot();
      await fsp.appendFile(session.tmpPath, buf);
      session.bytesWritten += buf.length;
      session.expiresAt = _now() + TOKEN_TTL_MS;
      return { bytesWritten: session.bytesWritten };
    })
    .finally(() => { session.queuedBytes -= buf.length; });
  session.pendingWrite = write;
  return write;
}

async function completeStagedSession(token, webContentsId) {
  const session = _findStaged(token);
  if (!session) throw new Error('staged session not found');
  if (session.webContentsId !== null && webContentsId !== null && session.webContentsId !== webContentsId)
    throw new Error('staged session window mismatch');
  if (_isExpired(session)) {
    await abortStagedSession(token, webContentsId);
    throw new Error('staged session expired');
  }
  if (_retainedSessions.has(token) || session.completing) throw new Error('already completed');
  session.completing = true;
  try {
    await session.pendingWrite;
    let stat;
    try {
      stat = await fsp.stat(session.tmpPath);
    } catch {
      throw new Error('staged file missing');
    }
    if (_findStaged(token) !== session) throw new Error('staged session cancelled');
    if (!stat.isFile()) throw new Error('not a file');
    if (stat.size > MAX_STAGED_FILE_BYTES) throw new Error('staged file too large');
    const cap = createFileCapability({
      filePath: session.tmpPath,
      mode: 'read',
      webContentsId: session.webContentsId,
      name: session.name,
      size: stat.size,
    });
    cap.staged = true;
    cap.stagedSessionToken = token;
    session.readToken = cap.token;
    session.expiresAt = cap.expiresAt;
    _stagedSessions.delete(token);
    _retainedSessions.set(token, session);
    return cap;
  } finally {
    session.completing = false;
  }
}

async function abortStagedSession(token, webContentsId = null) {
  const session = _findStaged(token);
  if (!session) return;
  if (session.webContentsId !== null && webContentsId !== null && session.webContentsId !== webContentsId)
    throw new Error('staged session window mismatch');
  _deleteStaged(token);
  if (session.readToken) _capabilities.delete(session.readToken);
  const retiringBytes = session.bytesWritten + session.queuedBytes;
  _retiringStagedBytes += retiringBytes;
  try {
    await session.pendingWrite.catch(() => console.warn('La escritura temporal terminó con error antes de cancelarse.'));
    if (session.tmpPath) await fsp.rm(session.tmpPath, { force: true });
  } finally {
    _retiringStagedBytes -= retiringBytes;
  }
}

async function cleanupAllStaged() {
  _cleanupSweep();
  for (const sessions of _allStagedSessions) {
    await Promise.all([...sessions.keys()].map((token) => abortStagedSession(token)));
  }
  if (_stagedRoot) await fsp.rm(_stagedRoot, { recursive: true, force: true });
  for (const [k, v] of _capabilities) {
    if (v.staged && v.path && v.path.includes(STAGED_DIR_PREFIX)) {
      await fsp.rm(v.path, { force: true });
      _capabilities.delete(k);
    }
  }
}

function _assertNoRawAbsolutePaths(params, options = {}) {
  const allowRegisteredReadPaths = options.allowRegisteredReadPaths === true;
  const allowRawAbsolutePathKeys =
    options.allowRawAbsolutePathKeys instanceof Set ? options.allowRawAbsolutePathKeys : EMPTY_PATH_KEY_SET;
  const writePathKeys =
    options.writePathKeys instanceof Set
      ? new Set([...options.writePathKeys].map((k) => String(k).toLowerCase()))
      : EMPTY_PATH_KEY_SET;

  const visit = (value, keyPath, inheritedKey = '') => {
    if (typeof value === 'string') {
      if (
        value.startsWith('data:') ||
        value.startsWith('blob:') ||
        value.startsWith('http://') ||
        value.startsWith('https://') ||
        value.startsWith('canvas-asset:') ||
        value.startsWith('antares-read_') ||
        value.startsWith('antares-local-image:')
      ) {
        return;
      }
      const last = keyPath[keyPath.length - 1];
      const inheritedLower = String(inheritedKey).toLowerCase();
      const key =
        PATH_CONTAINER_KEYS.has(inheritedLower) || /^\d+$/.test(String(last || ''))
          ? inheritedKey
          : last || inheritedKey;
      const normalizedKey = String(key).toLowerCase();
      const isWriteKey = WRITE_PATH_KEYS.has(normalizedKey) || writePathKeys.has(normalizedKey);
      const isPathKey =
        SUSPICIOUS_PATH_KEYS.has(normalizedKey) ||
        normalizedKey.includes('path') ||
        normalizedKey.includes('folder') ||
        PATH_CONTAINER_KEYS.has(normalizedKey) ||
        isWriteKey;
      if (!isPathKey) return;
      if (value.includes('\0')) throw new Error(`invalid path param: ${keyPath.join('.')}`);

      if (!isWriteKey && path.isAbsolute(value)) {
        const isExplicitlyAllowed = allowRawAbsolutePathKeys.has(normalizedKey);
        if (!isExplicitlyAllowed) {
          const denied = new Error(`raw absolute paths not allowed for ${keyPath.join('.')}; use file token`);
          if (!allowRegisteredReadPaths) throw denied;
          try {
            assertAllowedReadPath(value);
          } catch {
            throw denied;
          }
        }
      }
      if (/^[a-zA-Z]:/.test(value) && !/^[a-zA-Z]:[\\/]/.test(value)) {
        throw new Error(`drive-relative paths not allowed for ${keyPath.join('.')}; use a file token`);
      }
      if (value.includes('..') && (value.includes('/') || value.includes('\\'))) {
        const norm = path.normalize(value);
        if (norm.includes('..')) throw new Error(`path traversal not allowed: ${keyPath.join('.')}`);
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((child, index) => {
        const childInherited =
          PATH_CONTAINER_KEYS.has(String(inheritedKey).toLowerCase()) &&
          (typeof child === 'string' || Array.isArray(child))
            ? inheritedKey
            : '';
        visit(child, [...keyPath, String(index)], childInherited);
      });
      return;
    }
    if (!value || typeof value !== 'object' || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return;
    for (const [key, child] of Object.entries(value)) {
      const nextInherited =
        PATH_CONTAINER_KEYS.has(String(inheritedKey).toLowerCase()) &&
        (typeof child === 'string' || Array.isArray(child))
          ? inheritedKey
          : key;
      visit(child, [...keyPath, key], nextInherited);
    }
  };

  if (!params || typeof params !== 'object') return;
  visit(params, []);
}

module.exports = {
  createFileCapability,
  createFileCapabilityAsync,
  resolveCapability,
  revokeCapability,
  createStagedSession,
  appendStagedChunk,
  completeStagedSession,
  abortStagedSession,
  cleanupStagedCapability,
  cleanupAllStaged,
  _assertNoRawAbsolutePaths,
  GENERIC_OUTPUT_PATH_KEYS,
};
