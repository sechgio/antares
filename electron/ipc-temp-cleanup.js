const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SWEEP_MIN_INTERVAL_MS = 5 * 60 * 1000;
const TEMP_DIR_NAMES = ['antares-pdf-out', 'antares-spreadsheet-results'];

function reportSweepReadError(error) {
  if (error.code !== 'ENOENT') console.warn('No se pudo leer el directorio temporal IPC.');
}

function ipcTempDirs() {
  return TEMP_DIR_NAMES.map((name) => path.join(os.tmpdir(), name));
}

async function cleanupSpreadsheetSpillFile(filePath) {
  if (typeof filePath !== 'string' || !filePath) return;
  const spillRoot = path.join(os.tmpdir(), 'antares-spreadsheet-results');
  if (path.dirname(path.resolve(filePath)) !== path.resolve(spillRoot)) return;
  try {
    if ((await fsp.lstat(spillRoot)).isDirectory()) await fsp.rm(filePath, { force: true });
  } catch { console.warn('No se pudo retirar el archivo temporal de Canvas.'); }
}

async function _sweepIpcTempDirsOnce(nowMs) {
  let removed = 0;
  for (const dir of ipcTempDirs()) {
    let entries;
    try {
      if (!(await fsp.lstat(dir)).isDirectory()) continue;
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (error) {
      reportSweepReadError(error);
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const full = path.join(dir, ent.name);
      try {
        const st = await fsp.stat(full);
        if (nowMs - st.mtimeMs >= MAX_AGE_MS) {
          await fsp.rm(full, { force: true });
          removed += 1;
        }
      } catch {
        console.warn('No se pudo retirar un temporal IPC.');
      }
    }
  }
  try {
    const { gcOrphanCanvasAssets } = require('./canvas-assets');
    await gcOrphanCanvasAssets({ nowMs });
  } catch {
    console.warn('No se pudo completar la limpieza de recursos de Canvas.');
  }
  return removed;
}

let _sweepInFlight = null;
let _lastSweepStartedAt = 0;

async function sweepIpcTempDirs(nowMs = Date.now()) {
  if (_sweepInFlight) return _sweepInFlight;
  const startedAt = Date.now();
  if (startedAt - _lastSweepStartedAt < SWEEP_MIN_INTERVAL_MS) return 0;
  _lastSweepStartedAt = startedAt;
  const sweep = _sweepIpcTempDirsOnce(nowMs).finally(() => {
    if (_sweepInFlight === sweep) _sweepInFlight = null;
  });
  _sweepInFlight = sweep;
  return sweep;
}

function resetIpcTempSweepThrottle() {
  _sweepInFlight = null;
  _lastSweepStartedAt = 0;
}

module.exports = {
  MAX_AGE_MS,
  ipcTempDirs,
  cleanupSpreadsheetSpillFile,
  sweepIpcTempDirs,
  resetIpcTempSweepThrottle,
};
