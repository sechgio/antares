const { requireMissingFile } = require('./fs-errors');
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { withCanvasAssetPublicationLock } = require('./canvas-asset-publication-lock');

const ASSET_REF_PREFIX = 'canvas-asset:';
const MAX_ASSET_BYTES = 64 * 1024 * 1024;
const MAX_CANVAS_ASSET_TOTAL_BYTES = 512 * 1024 * 1024;
const MAX_PENDING_ASSET_WRITE_BYTES = MAX_ASSET_BYTES * 2;

function _antaresUserData(...parts) {
  let base;
  if (process.platform === 'win32') {
    base = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Antares');
  } else if (process.platform === 'darwin') {
    base = path.join(os.homedir(), 'Library', 'Application Support', 'Antares');
  } else {
    base = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'Antares');
  }
  return path.join(base, ...parts);
}

function assetsDir() {
  return _antaresUserData('canvas', 'assets');
}

function collectedAssetPath(id = '') {
  return _antaresUserData('canvas', '.collected-assets', id);
}

function assetPath(assetId) {
  if (typeof assetId !== 'string' || !/^[a-f0-9]{64}$/i.test(assetId)) {
    throw new Error('invalid canvas asset id');
  }
  return path.join(assetsDir(), assetId);
}

function parseAssetRef(value) {
  if (typeof value !== 'string' || !value.startsWith(ASSET_REF_PREFIX)) return null;
  return value.slice(ASSET_REF_PREFIX.length);
}

function toAssetRef(assetId) {
  return `${ASSET_REF_PREFIX}${assetId}`;
}

const PENDING_ASSET_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PENDING_ASSET_MARKERS = 512;

function pendingAssetsPath() {
  return _antaresUserData('canvas', 'spill', 'pending-assets.json');
}

function pendingAssetsRecoveryPath() {
  return `${pendingAssetsPath()}.recovered`;
}

async function readPendingAssets() {
  const file = pendingAssetsPath();
  const text = await fsp.readFile(file, 'utf8').catch((err) => {
    if (err.code !== 'ENOENT') throw err;
    return '[]';
  });
  try {
    return parsePendingAssets(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    await fsp.writeFile(pendingAssetsRecoveryPath(), '', { flush: true });
    await fsp.rename(file, `${file}.invalid-${crypto.randomUUID()}`);
    console.warn('Se conservó el registro de imágenes dañado y se aplazó la limpieza de Canvas.');
    return [];
  }
}

function parsePendingAssets(text) {
  const entries = JSON.parse(text);
  if (
    !Array.isArray(entries) || !entries.every(
      (entry) => entry &&
        typeof entry.id === 'string' &&
        /^[a-f0-9]{32,128}$/i.test(entry.id) &&
        typeof entry.at === 'number' &&
        Number.isFinite(entry.at),
    )
  ) {
    throw new SyntaxError('Invalid Canvas pending asset registry');
  }
  return entries;
}

async function writePendingAssets(entries) {
  const p = pendingAssetsPath();
  if (entries.length === 0) {
    await fsp.rm(p, { force: true });
    return;
  }
  await fsp.mkdir(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(entries), { encoding: 'utf8', flag: 'wx' });
  await fsp.rename(tmp, p);
}

async function _markAssetPendingUnlocked(assetId) {
  const entries = (await readPendingAssets()).filter((e) => e.id !== assetId);
  entries.push({ id: assetId, at: Date.now() });
  await writePendingAssets(entries.slice(-MAX_PENDING_ASSET_MARKERS));
  await fsp.rm(collectedAssetPath(assetId), { force: true });
}

let assetWriteChain = Promise.resolve();
let pendingAssetWriteBytes = 0;

function withAssetWriteLock(work, queuedBytes) {
  if (pendingAssetWriteBytes + queuedBytes > MAX_PENDING_ASSET_WRITE_BYTES) {
    throw new Error(
      `canvas asset write backpressure limit exceeded (${pendingAssetWriteBytes + queuedBytes} > ${MAX_PENDING_ASSET_WRITE_BYTES})`,
    );
  }
  pendingAssetWriteBytes += queuedBytes;
  const next = assetWriteChain.then(work, work);
  assetWriteChain = next;
  return next.finally(() => {
    pendingAssetWriteBytes = Math.max(0, pendingAssetWriteBytes - queuedBytes);
  });
}

async function canvasAssetUsageBytes() {
  let entries;
  try {
    entries = await fsp.readdir(assetsDir(), { withFileTypes: true });
  } catch (error) {
    requireMissingFile(error);
    return 0;
  }

  let total = 0;
  for (const ent of entries) {
    if (!ent.isFile() || !/^[a-f0-9]{32,128}$/i.test(ent.name)) continue;
    try {
      total += (await fsp.stat(path.join(assetsDir(), ent.name))).size;
    } catch (error) {
      requireMissingFile(error);
    }
  }
  return total;
}

let cachedAssetUsageBytes = null;
const MAX_VERIFIED_ASSET_CACHE_ENTRIES = 512;
const verifiedAssetStatKeys = new Map();

function assetStatKey(stat) {
  return `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

function rememberVerifiedAsset(assetId, stat) {
  verifiedAssetStatKeys.delete(assetId);
  verifiedAssetStatKeys.set(assetId, assetStatKey(stat));
  while (verifiedAssetStatKeys.size > MAX_VERIFIED_ASSET_CACHE_ENTRIES) {
    verifiedAssetStatKeys.delete(verifiedAssetStatKeys.keys().next().value);
  }
}

function invalidateVerifiedAsset(assetId) {
  verifiedAssetStatKeys.delete(assetId);
}

async function readAssetUsageBytes() {
  if (cachedAssetUsageBytes === null) {
    cachedAssetUsageBytes = await canvasAssetUsageBytes();
  }
  return cachedAssetUsageBytes;
}

function adjustAssetUsageBytes(delta) {
  if (cachedAssetUsageBytes === null) return;
  cachedAssetUsageBytes = Math.max(0, cachedAssetUsageBytes + delta);
}

async function reconcileAssetUsageBytes() {
  cachedAssetUsageBytes = await canvasAssetUsageBytes();
  return cachedAssetUsageBytes;
}

function cachedCanvasAssetUsageBytes() {
  return cachedAssetUsageBytes;
}

async function putCanvasAsset(bytes) {
  const buf = Buffer.isBuffer(bytes)
    ? bytes
    : bytes instanceof ArrayBuffer
      ? Buffer.from(bytes)
      : ArrayBuffer.isView(bytes)
        ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : null;
  if (!buf || buf.length === 0) throw new Error('empty asset');
  if (buf.length > MAX_ASSET_BYTES) throw new Error('canvas asset too large');

  const assetId = crypto.createHash('sha256').update(buf).digest('hex');
  const dest = assetPath(assetId);
  return withAssetWriteLock(async () => {
    await fsp.mkdir(assetsDir(), { recursive: true });
    let replacedBytes = 0;
    try {
      const existingStat = await fsp.stat(dest);
      if (existingStat.isFile() && existingStat.size === buf.length) {
        const existing = await fsp.readFile(dest);
        const existingHash = crypto.createHash('sha256').update(existing).digest('hex');
        if (existingHash === assetId) {
          await _markAssetPendingUnlocked(assetId);
          return { asset_id: assetId, ref: toAssetRef(assetId), bytes: buf.length };
        }
      }
      if (existingStat.isFile()) replacedBytes = existingStat.size;
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err;
    }

    const currentBytes = await readAssetUsageBytes();
    const projectedBytes = currentBytes - replacedBytes + buf.length;
    if (projectedBytes > MAX_CANVAS_ASSET_TOTAL_BYTES) {
      throw new Error(`canvas asset storage limit exceeded (${projectedBytes} > ${MAX_CANVAS_ASSET_TOTAL_BYTES})`);
    }

    if (replacedBytes > 0) {
      await fsp.rm(dest, { force: true });
      invalidateVerifiedAsset(assetId);
      await reconcileAssetUsageBytes();
    }
    invalidateVerifiedAsset(assetId);

    const temp = path.join(
      assetsDir(),
      `.${assetId}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
    );
    let handle;
    try {
      handle = await fsp.open(temp, 'wx');
      await handle.writeFile(buf);
      await handle.sync();
      await handle.close();
      handle = null;

      try {
        await fsp.access(dest, fs.constants.F_OK);
        await fsp.rm(temp, { force: true });
      } catch {
        await fsp.rename(temp, dest);
        adjustAssetUsageBytes(buf.length);
      }
    } catch (e) {
      if (handle) {
        await handle.close().catch(() => console.warn('No se pudo cerrar el archivo temporal de Canvas.'));
      }
      await fsp.rm(temp, { force: true }).catch(() => console.warn('No se pudo eliminar la copia temporal de Canvas.'));
      throw e;
    }
    await _markAssetPendingUnlocked(assetId);
    return { asset_id: assetId, ref: toAssetRef(assetId), bytes: buf.length };
  }, buf.length);
}

async function getCanvasAsset(assetIdOrRef) {
  const id = parseAssetRef(assetIdOrRef) || assetIdOrRef;
  const dest = assetPath(id);
  const isContentAddressed = /^[a-f0-9]{64}$/i.test(id);
  const beforeStat = isContentAddressed ? await fsp.stat(dest) : null;
  if (beforeStat && beforeStat.size > MAX_ASSET_BYTES) throw new Error('canvas asset too large');
  const buf = await fsp.readFile(dest);
  if (buf.length > MAX_ASSET_BYTES) throw new Error('canvas asset too large');
  if (isContentAddressed) {
    const afterStat = await fsp.stat(dest);
    const stable = beforeStat && assetStatKey(beforeStat) === assetStatKey(afterStat);
    const cacheKey = assetStatKey(afterStat);
    const cachedKey = verifiedAssetStatKeys.get(id.toLowerCase());
    if (stable && buf.length === afterStat.size && cachedKey === cacheKey) return buf;

    const actual = crypto.createHash('sha256').update(buf).digest('hex');
    if (actual !== id.toLowerCase()) {
      invalidateVerifiedAsset(id.toLowerCase());
      throw new Error('canvas asset checksum mismatch');
    }
    if (stable && buf.length === afterStat.size) rememberVerifiedAsset(id.toLowerCase(), afterStat);
  }
  return buf;
}

async function getCanvasAssetInfo(assetIdOrRef) {
  const id = parseAssetRef(assetIdOrRef) || assetIdOrRef;
  const dest = assetPath(id);
  const stat = await fsp.stat(dest);
  if (!stat.isFile()) throw new Error('canvas asset not found');
  if (stat.size > MAX_ASSET_BYTES) throw new Error('canvas asset too large');
  if (verifiedAssetStatKeys.get(id.toLowerCase()) !== assetStatKey(stat)) {
    await getCanvasAsset(id);
  }
  await _markAssetPendingUnlocked(id.toLowerCase());
  return { asset_id: id, ref: toAssetRef(id), bytes: stat.size };
}

const ASSET_REF_SCAN_RE = /canvas-asset:([a-f0-9]{32,128})/gi;
const GC_GRACE_MS = 60 * 60 * 1000;

function canvasDocsAndHistoryDirs() {
  const base = _antaresUserData('canvas');
  return [path.join(base, 'documents'), path.join(base, 'history'), path.join(base, 'spill')];
}

const MAX_CACHED_REFERENCE_FILES = 1024;
const MAX_CACHED_REFS_PER_FILE = 64;
const REFERENCE_STAT_BATCH_SIZE = 16;
const CANVAS_REFERENCE_FILE_RE = /\.json(?:\.[a-f0-9]{32}\.tmp)?$/i;
let cachedReferences = new Map();

function referenceStatKey(info) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

async function listReferenceFiles(directory) {
  let info;
  try {
    info = await fsp.lstat(directory, { bigint: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { key: null, files: new Set() };
  }
  if (!info.isDirectory()) throw new Error('Invalid Canvas reference directory');
  const files = new Set();
  for (const entry of await fsp.readdir(directory, { withFileTypes: true })) {
    if (!CANVAS_REFERENCE_FILE_RE.test(entry.name)) continue;
    if (!entry.isFile()) throw new Error('Invalid Canvas reference file');
    files.add(path.join(directory, entry.name));
  }
  return { key: referenceStatKey(info), files };
}

async function referenceFileKey(file) {
  const info = await fsp.lstat(file, { bigint: true });
  if (!info.isFile()) throw new Error('Invalid Canvas reference file');
  return referenceStatKey(info);
}

async function collectReferencedAssetIds() {
  const folders = new Map();
  const files = [];
  for (const directory of canvasDocsAndHistoryDirs()) {
    const snapshot = await listReferenceFiles(directory);
    folders.set(directory, snapshot);
    for (const file of snapshot.files) files.push(file);
  }

  const referenced = new Set();
  const next = new Map();
  const signatures = new Map();
  for (let offset = 0; offset < files.length; offset += REFERENCE_STAT_BATCH_SIZE) {
    const batch = files.slice(offset, offset + REFERENCE_STAT_BATCH_SIZE);
    const keys = await Promise.all(batch.map(referenceFileKey));
    for (let index = 0; index < batch.length; index++) {
      const file = batch[index];
      const key = keys[index];
      signatures.set(file, key);
      const cached = cachedReferences.get(file);
      const ids = cached?.key === key ? cached.ids : await readReferenceIds(file);
      for (const id of ids) referenced.add(id);
      if (next.size < MAX_CACHED_REFERENCE_FILES && ids.size <= MAX_CACHED_REFS_PER_FILE) {
        next.set(file, { key, ids });
      }
    }
  }

  await assertStableReferenceScan(folders, files, signatures);
  cachedReferences = next;
  return referenced;
}

async function assertStableReferenceScan(folders, files, signatures) {
  for (const [directory, before] of folders) {
    const after = await listReferenceFiles(directory);
    if (after.key !== before.key || after.files.size !== before.files.size ||
        [...after.files].some((file) => !before.files.has(file))) {
      throw new Error('Canvas references changed during scan');
    }
  }
  for (let offset = 0; offset < files.length; offset += REFERENCE_STAT_BATCH_SIZE) {
    const batch = files.slice(offset, offset + REFERENCE_STAT_BATCH_SIZE);
    const keys = await Promise.all(batch.map(referenceFileKey));
    if (batch.some((file, index) => signatures.get(file) !== keys[index])) {
      throw new Error('Canvas reference file changed during scan');
    }
  }
}

async function readReferenceIds(file) {
  const text = await fsp.readFile(file, 'utf8');
  const ids = new Set();
  const decoded = text.includes('\\')
    ? text.replace(/\\u00([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    : text;
  for (const [, id] of decoded.matchAll(ASSET_REF_SCAN_RE)) ids.add(id.toLowerCase());
  return ids;
}

async function findProtectedAssetIds(nowMs) {
  let referenced;
  let pending;
  try {
    referenced = await collectReferencedAssetIds();
    pending = await readPendingAssets();
    const recovery = await fsp.stat(pendingAssetsRecoveryPath()).catch((err) => {
      if (err.code !== 'ENOENT') throw err;
    });
    if (recovery && nowMs - recovery.mtimeMs <= PENDING_ASSET_TTL_MS) return null;
  } catch {
    console.warn('Se suspendió la limpieza de Canvas porque no se pudieron verificar las referencias.');
    return null;
  }
  const livePending = [];
  for (const entry of pending) {
    const id = entry.id.toLowerCase();
    if (nowMs - entry.at > PENDING_ASSET_TTL_MS) continue;
    referenced.add(id);
    livePending.push(entry);
  }
  await writePendingAssets(livePending);
  return referenced;
}

async function gcOrphanCanvasAssets({ nowMs = Date.now(), graceMs = GC_GRACE_MS } = {}) {
  const referenced = await findProtectedAssetIds(nowMs);
  if (!referenced) return { removed: 0, kept: 0, skippedGrace: 0 };
  const dir = assetsDir();
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (err) {
    requireMissingFile(err);
    cachedAssetUsageBytes = 0;
    return { removed: 0, kept: referenced.size, skippedGrace: 0 };
  }

  let removed = 0;
  let skippedGrace = 0;
  await fsp.mkdir(collectedAssetPath(), { recursive: true });
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const id = ent.name.toLowerCase();
    const full = path.join(dir, ent.name);
    const isTemp = /^\.[a-f0-9]{64}\..+\.tmp$/i.test(ent.name);
    if (!/^[a-f0-9]{32,128}$/.test(id) && !isTemp) continue;
    if (!isTemp && referenced.has(id)) continue;
    try {
      const st = await fsp.stat(full);
      if (nowMs - st.mtimeMs < graceMs) {
        skippedGrace += 1;
        continue;
      }
      if (!isTemp) await fsp.writeFile(collectedAssetPath(id), '', { flush: true });
      await fsp.rm(full, { force: true });
      if (!isTemp) invalidateVerifiedAsset(id);
      removed += 1;
    } catch { console.warn('No se pudo retirar un recurso huérfano de Canvas.'); }
  }

  await reconcileAssetUsageBytes();
  return { removed, kept: referenced.size, skippedGrace };
}

module.exports = {
  GC_GRACE_MS,
  antaresUserData: _antaresUserData,
  assetsDir,
  parseAssetRef,
  toAssetRef,
  putCanvasAsset,
  getCanvasAsset,
  getCanvasAssetInfo: (ref) => withAssetWriteLock(() => getCanvasAssetInfo(ref), 0),
  canvasAssetUsageBytes,
  cachedCanvasAssetUsageBytes,
  gcOrphanCanvasAssets: (options) => withAssetWriteLock(() => withCanvasAssetPublicationLock(
    _antaresUserData('canvas', '.asset-gc.sqlite'), () => gcOrphanCanvasAssets(options),
  ), 0),
};
