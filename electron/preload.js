const { contextBridge, ipcRenderer, webUtils } = require('electron');

function parseAllowedMethods(raw) {
  const methods = JSON.parse(raw);
  if (!Array.isArray(methods) || methods.some((method) => typeof method !== 'string')) throw new TypeError('La lista de métodos IPC no es válida.');
  return new Set(methods);
}

function resolveAllowedMethods() {
  const prefix = '--allowed-ipc-methods=';
  const argv = Array.isArray(process.argv) ? process.argv : [];
  const arg = argv.find((a) => typeof a === 'string' && a.startsWith(prefix));
  if (arg) {
    try {
      return parseAllowedMethods(arg.slice(prefix.length));
    } catch {
      console.error('La lista de métodos IPC está dañada. Se bloqueó el acceso.');
      return new Set();
    }
  }
  try {
    const { PUBLIC_METHOD_NAMES } = require('../shared/ipc-method-catalog');
    return new Set(PUBLIC_METHOD_NAMES);
  } catch {
    console.error('No se pudo cargar el catálogo de métodos IPC.');
    return new Set();
  }
}

const ALLOWED_RENDERER_METHODS = resolveAllowedMethods();

function resolveFileInputNonce() {
  const prefix = '--file-input-nonce=';
  const argv = Array.isArray(process.argv) ? process.argv : [];
  const arg = argv.find((a) => typeof a === 'string' && a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : '';
}

const FILE_INPUT_NONCE = resolveFileInputNonce();

function reportRendererError(payload) {
  try {
    ipcRenderer.send('renderer-error', payload);
  } catch { console.warn('No se pudo enviar el error de la interfaz.'); }
}

function registerFileInputPath(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim() || !FILE_INPUT_NONCE) return false;
  try {
    ipcRenderer.send('register-file-input-path', { path: filePath, nonce: FILE_INPUT_NONCE });
    return true;
  } catch {
    return false;
  }
}

function reportRendererEvent(event, fields, level) {
  try {
    ipcRenderer.send('renderer-event', { event, fields, level });
  } catch { console.warn('No se pudo enviar el evento de la interfaz.'); }
}

function resolveIsPackaged() {
  const prefix = '--app-is-packaged=';
  const argv = Array.isArray(process.argv) ? process.argv : [];
  const arg = argv.find((a) => typeof a === 'string' && a.startsWith(prefix));
  if (arg) return arg.slice(prefix.length) === '1';
  try {
    if (typeof __dirname !== 'undefined' && /[\\/]app\.asar[\\/]/.test(__dirname)) return true;
  } catch {}
  return process.env?.NODE_ENV === 'production';
}

const isDev = !resolveIsPackaged();

try {
  contextBridge.exposeInMainWorld('electronAPI', {
    agentPolicyPreviewAvailable: ALLOWED_RENDERER_METHODS.has('agent_policy_preview'),
    agentFileApprovalCardAvailable: ALLOWED_RENDERER_METHODS.has('agent_file_approval_card'),
    invoke: (method, params = {}) => {
      if (typeof method !== 'string' || !method) {
        return Promise.reject(new Error('IPC method not allowed: invalid method name.'));
      }
      if (ALLOWED_RENDERER_METHODS.size === 0 || (!isDev && !ALLOWED_RENDERER_METHODS.has(method))) {
        return Promise.reject(new Error(`IPC method not allowed: ${method}`));
      }
      if (ALLOWED_RENDERER_METHODS.size > 0 && !ALLOWED_RENDERER_METHODS.has(method) && isDev) {
        console.warn(
          `[preload] method "${method}" not in window-create allowlist; forwarding to main (may require Electron restart if main is also stale)`,
        );
      }
      return ipcRenderer.invoke('ipc-call', method, params);
    },
    reportRendererError,
    reportRendererEvent,
    backendStatus: () => ipcRenderer.invoke('backend-status'),
    backendRestart: () => ipcRenderer.invoke('backend-restart'),
    onNotify: (callback) => {
      const listener = (event, method, params) => callback(method, params);
      ipcRenderer.on('ipc-notify', listener);
      return () => ipcRenderer.removeListener('ipc-notify', listener);
    },
    minimizeWindow: () => ipcRenderer.invoke('window-control', 'minimize'),
    maximizeWindow: () => ipcRenderer.invoke('window-control', 'maximize'),
    closeWindow: () => ipcRenderer.invoke('window-control', 'close'),
    setWindowBackground: (color) => ipcRenderer.invoke('window-background', color),
    autoUpdateCheck: () => ipcRenderer.invoke('auto-update-check'),
    autoUpdateInstall: () => ipcRenderer.invoke('auto-update-install'),
    onAutoUpdateStatus: (callback) => {
      const listener = (event, data) => callback(data);
      ipcRenderer.on('auto-update-status', listener);
      return () => ipcRenderer.removeListener('auto-update-status', listener);
    },
    getPathForFile: (file) => {
      try {
        const resolvedPath = webUtils.getPathForFile(file) || '';
        if (resolvedPath) {
          registerFileInputPath(resolvedPath);
        }
        return resolvedPath;
      } catch {
        console.warn('No se pudo registrar el archivo seleccionado.');
        return '';
      }
    },
    canvasFlushAck: (saved) => ipcRenderer.invoke('canvas-flush-ack', saved),
    fileStagedCreate: (name, size) => ipcRenderer.invoke('ipc-call', 'file_staged_create', { name, size }),
    fileStagedAppend: (token, chunk) => {
      if (typeof chunk === 'string') {
        return ipcRenderer.invoke('ipc-call', 'file_staged_append', { token, chunk_b64: chunk });
      }
      return ipcRenderer.invoke('ipc-call', 'file_staged_append', { token, chunk });
    },
    fileStagedComplete: (token) => ipcRenderer.invoke('ipc-call', 'file_staged_complete', { token }),
    fileStagedAbort: (token) => ipcRenderer.invoke('ipc-call', 'file_staged_abort', { token }),
    cleanupFileToken: (token) => ipcRenderer.invoke('ipc-call', 'file_token_cleanup', { token }),
    canvasAssetPut: (chunk) => ipcRenderer.invoke('ipc-call', 'canvas_asset_put', { chunk }),
    canvasAssetGet: (ref) => ipcRenderer.invoke('ipc-call', 'canvas_asset_get', { ref }),
    canvasAssetInfo: (ref) => ipcRenderer.invoke('ipc-call', 'canvas_asset_info', { ref }),
  });
} catch (err) {
  if (isDev) {
    console.error('[preload] Failed to expose electronAPI:', err);
  }
}

window.addEventListener('error', (e) => {
  reportRendererError({
    kind: 'global_error',
    name: e.error?.name,
    message: e.message || e.error?.message,
    stack: e.error?.stack,
  });
  if (isDev) {
    console.error('Renderer error:', e.error);
  }
});

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  reportRendererError({
    kind: 'unhandled_rejection',
    name: reason?.name,
    message: reason?.message || String(reason || 'unhandled rejection'),
    stack: reason?.stack,
  });
});
