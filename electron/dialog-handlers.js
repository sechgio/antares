const fs = require('fs');
const path = require('path');

const { createLocalThumbnail, createLocalImageDataUrl } = require('./local-thumbnail');
const {
  registerAllowedReadPath,
  assertPathNotSymlink,
  hasSymlinkAncestor,
} = require('./path-allowlist');
const {
  createFileCapabilityAsync,
  resolveCapability,
  revokeCapability,
  createStagedSession,
  appendStagedChunk,
  completeStagedSession,
  abortStagedSession,
  cleanupStagedCapability,
} = require('./file-capabilities');
const {
  putCanvasAsset,
  getCanvasAsset,
  getCanvasAssetInfo,
  parseAssetRef,
} = require('./canvas-assets');
const { cleanupSpreadsheetSpillFile, sweepIpcTempDirs } = require('./ipc-temp-cleanup');
const writeRoots = require('./write-roots');
const { renderHtmlToPdf, _resetPdfRenderPool } = require('./pdf-render');
const { exportDiagnostics } = require('./diagnostics');
const {
  _webContentsIdFromWindow,
  runSaveDialog,
  runFolderDialog,
  runOpenDialog,
} = require('./file-dialogs');

function _imagePathOrToken(params) {
  const token = params?.file_token;
  if (token && (typeof token !== 'string' || !token.startsWith('antares-read_'))) throw new Error('invalid token');
  return token || params?.path;
}

function registerFileInputPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0') || !path.isAbsolute(rawPath)) {
    return false;
  }
  try {
    const resolvedPath = path.resolve(rawPath);
    const stat = assertPathNotSymlink(resolvedPath);
    if (!stat.isFile()) return false;
    registerAllowedReadPath(resolvedPath);
    return true;
  } catch {
    return false;
  }
}

const otFullscreen = new WeakMap();

function setOtFullscreen(win, enabled) {
  if (!enabled) {
    otFullscreen.get(win)?.();
  } else if (!win.isFullScreen() && !otFullscreen.has(win)) {
    const restore = () => {
      if (!win.isDestroyed()) {
        win.setFullScreen(false);
        win.webContents.off('did-start-loading', restore);
        win.webContents.off('render-process-gone', restore);
      }
      otFullscreen.delete(win);
    };
    win.setFullScreen(true);
    otFullscreen.set(win, restore);
    win.webContents.once('did-start-loading', restore);
    win.webContents.once('render-process-gone', restore);
  }
  return { fullscreen: win.isFullScreen() };
}

async function defaultOtTemplate(webContentsId) {
  const root = process.env.LOCALAPPDATA;
  if (!root || !path.isAbsolute(root)) return { template: null };
  const filePath = path.join(root, 'Antares', 'informes_ot', 'Informe_Ejecucion_Mq_Balde_template.xlsx');
  try {
    const stat = await fs.promises.lstat(filePath);
    if (!webContentsId || !stat.isFile() || hasSymlinkAncestor(filePath)) {
      throw new Error('La plantilla local no es un archivo permitido.');
    }
    const { token, name, expiresAt } = await createFileCapabilityAsync({ filePath, mode: 'read', webContentsId });
    return { template: { token, name, expiresAt } };
  } catch (error) {
    if (error.code === 'ENOENT') return { template: null };
    throw new Error('No se pudo abrir la plantilla predeterminada. Selecciona un Excel manualmente.', { cause: error });
  }
}

async function handleDialogCall(method, params = {}, dialog, window, electronModules = {}) {
  const webContentsId = _webContentsIdFromWindow(window);

  if (method === 'informes_ot_fullscreen') {
    return setOtFullscreen(window, params.enabled);
  }

  if (method === 'informes_ot_default_template') return defaultOtTemplate(webContentsId);

  if (method === 'file_token_read_json') {
    const token = params?.token;
    const { path: filePath, spreadsheetSpill, stagedSessionToken } = resolveCapability(token, 'read', webContentsId);
    revokeCapability(token);
    const MAX_JSON_READ = 64 * 1024 * 1024;
    let parsed;
    try {
      const st = await fs.promises.stat(filePath);
      if (!st.isFile()) {
        throw new Error('El resultado JSON no es un archivo regular');
      }
      if (st.size > MAX_JSON_READ) {
        throw new Error('El resultado JSON es demasiado grande para cargarlo en memoria');
      }
      const raw = await fs.promises.readFile(filePath, 'utf8');
      parsed = JSON.parse(raw);
    } finally {
      if (spreadsheetSpill) await cleanupSpreadsheetSpillFile(filePath);
      if (stagedSessionToken) await abortStagedSession(stagedSessionToken, webContentsId);
    }
    void sweepIpcTempDirs();
    return parsed;
  }

  if (method === 'file_token_cleanup') {
    const token = params?.token;
    if (!token || typeof token !== 'string') {
      return { cleaned: false };
    }
    let cap;
    try {
      cap = resolveCapability(token, 'read', webContentsId);
    } catch {
      return { cleaned: false };
    }
    if (cap.staged) {
      await cleanupStagedCapability(token, webContentsId);
    } else {
      revokeCapability(token);
      if (cap.spreadsheetSpill) await cleanupSpreadsheetSpillFile(cap.path);
    }
    return { cleaned: true };
  }

  if (method === 'file_staged_create') {
    const session = createStagedSession({ name: params.name, size: params.size, webContentsId: webContentsId });
    return { token: session.token };
  }

  if (method === 'file_staged_append') {
    const chunk = params.chunk !== undefined ? params.chunk : params.chunk_b64;
    const res = await appendStagedChunk(params.token, chunk, webContentsId);
    return res;
  }

  if (method === 'file_staged_complete') {
    const cap = await completeStagedSession(params.token, webContentsId);
    return { file_token: cap.token, name: cap.name, size: cap.size };
  }

  if (method === 'file_staged_abort') {
    await abortStagedSession(params.token, webContentsId);
    return { aborted: true };
  }

  if (method === 'canvas_asset_put') {
    const chunk = params.chunk !== undefined ? params.chunk : params.chunk_b64;
    const buf = typeof chunk === 'string'
      ? Buffer.from(chunk, 'base64')
      : chunk;
    const res = await putCanvasAsset(buf);
    return res;
  }

  if (method === 'canvas_asset_get') {
    const ref = params.ref || params.asset_id;
    const assetId = parseAssetRef(ref) ?? ref;
    if (typeof assetId !== 'string' || !/^[a-f0-9]{32,128}$/i.test(assetId)) {
      throw new Error('canvas asset ref required');
    }
    const buf = await getCanvasAsset(ref);
    const chunk =
      buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength
        ? buf.buffer
        : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    return {
      ref: typeof ref === 'string' && ref.startsWith('canvas-asset:') ? ref : `canvas-asset:${ref}`,
      chunk,
      bytes: buf.length,
    };
  }

  if (method === 'canvas_asset_info') {
    const ref = params.ref || params.asset_id;
    const assetId = parseAssetRef(ref) ?? ref;
    if (typeof assetId !== 'string' || !/^[a-f0-9]{32,128}$/i.test(assetId)) {
      throw new Error('canvas asset ref required');
    }
    const res = await getCanvasAssetInfo(ref);
    return res;
  }

  if (method === 'local_thumbnail') {
    const { nativeImage } = electronModules;
    const result = await createLocalThumbnail(
      _imagePathOrToken(params),
      params && params.maxEdge,
      nativeImage,
      webContentsId,
    );
    return result;
  }

  if (method === 'local_image_data_url') {
    const result = await createLocalImageDataUrl(_imagePathOrToken(params), webContentsId);
    return result;
  }

  if (method === 'html_to_pdf') {
    return await renderHtmlToPdf(params, electronModules, webContentsId);
  }

  if (method === 'logs_open_folder') {
    const { getLogsDir } = require('./app-log');
    const dir = getLogsDir();
    fs.mkdirSync(dir, { recursive: true });
    const shell = electronModules.shell || (() => {
      try {
        return require('electron').shell;
      } catch {
        return null;
      }
    })();
    if (shell && typeof shell.openPath === 'function') {
      const err = await shell.openPath(dir);
      if (err) {
        throw new Error(`No se pudo abrir la carpeta de registros: ${err}`);
      }
    }
    return { opened: true, path: dir };
  }

  if (method === 'diagnostics_export') {
    return await exportDiagnostics(params, dialog, window);
  }

  if (method === 'dialog_save') {
    return await runSaveDialog(params, dialog, window);
  }

  if (method === 'dialog_folder') {
    return await runFolderDialog(params, dialog, window);
  }

  if (['dialog_files', 'dialog_dest'].includes(method)) return await runOpenDialog(method, params, dialog, window);
  throw new Error(`Método nativo no soportado: ${method}`);
}

writeRoots._clearAllowedWriteRoots();

module.exports = {
  handleDialogCall,
  isUnderAllowedWriteRoot: writeRoots._isUnderRegisteredWriteRoot,
  _clearAllowedWriteRoots: writeRoots._clearAllowedWriteRoots,
  _resetPdfRenderPool,
  registerFileInputPath,
};
