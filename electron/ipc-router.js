const { ipcMain, dialog } = require('electron');
const crypto = require('crypto');
const { handleDialogCall } = require('./dialog-handlers');
const {
  getProcess,
  isReady,
  waitForReady,
  getState,
  getHealthStatus,
  getReadyDegraded,
  getLastError,
  getStderrTail,
  manualRestart,
  incrementPendingRequests,
  decrementPendingRequests,
  noteJobActivity,
  clearJobActivity,
  STATE,
} = require('./backend-spawner');
const { getMainWindow } = require('./window-manager');
const { appendLogEvent, ipcTelemetryVerbose } = require('./app-log');
const { isTrustedRendererFrame } = require('./renderer-trust');
const { _maybeResolveFileTokens, _validateAndResolveWriteParams } = require('./ipc-file-policy');

const _pendingRequests = new Map();
const _backendAdmission = { count: 0, methods: new Map() };
const _rendererAdmission = { count: 0, methods: new Map(), bytes: 0 };
let _pendingRequestBytes = 0;
const _stdinBackpressure = new WeakSet();
const _transientBackendErrors = new WeakSet();
let _attachedProcess = null;

let _ipcMethodsCache = null;

function _loadIpcMethods() {
  if (_ipcMethodsCache) return _ipcMethodsCache;
  _ipcMethodsCache = require('../shared/ipc-method-catalog');
  return _ipcMethodsCache;
}

function reloadIpcMethods() {
  const modules = [
    '../shared/ipc-method-catalog',
    '../shared/ipc-method-catalog.json',
  ];
  for (const rel of modules) {
    try {
      delete require.cache[require.resolve(rel)];
    } catch { console.warn('No se pudo invalidar el módulo del catálogo IPC.'); }
  }
  _ipcMethodsCache = null;
  return _loadIpcMethods();
}

function _getAllowedMethods() {
  return _loadIpcMethods().METHOD_NAMES;
}

function _ipcCatalog() {
  return require('../shared/ipc-method-catalog');
}

const STARTUP_WAIT_MS = 60_000;
const MID_FLIGHT_RETRIES = 2;
const BACKEND_RESTART_MIN_INTERVAL_MS = 5_000;
const IPC_TELEMETRY_SLOW_MS = 5_000;
const IPC_TELEMETRY_LARGE_BYTES = 1 * 1024 * 1024;
const DEFAULT_MAX_PENDING_REQUESTS = 64;
const DEFAULT_MAX_PENDING_PER_METHOD = 8;
const MAX_PENDING_REQUEST_BYTES = 64 * 1024 * 1024;
const STDIN_QUEUE_WAIT_MS = 250;

function _positiveIntegerEnv(name, fallback) {
  const raw = Number(process.env[name]);
  if (!Number.isSafeInteger(raw) || raw <= 0) return fallback;
  return Math.min(raw, 256);
}

const MAX_PENDING_REQUESTS = _positiveIntegerEnv('ANTARES_IPC_MAX_PENDING_REQUESTS', DEFAULT_MAX_PENDING_REQUESTS);
const MAX_PENDING_PER_METHOD = _positiveIntegerEnv(
  'ANTARES_IPC_MAX_PENDING_PER_METHOD',
  DEFAULT_MAX_PENDING_PER_METHOD,
);

let _ipcBackpressureWaits = 0;
const ANTARES_IPC_ERROR_PREFIX = 'ANTARES_IPC_ERROR:';

const _WIN_ABS_PATH_RE = /(?:[A-Za-z]:[\\/]|\\\\)(?:[^\\/:*?"<>|\r\n]+[\\/])*[^\\/:*?"<>|\r\n]*/g;
const _POSIX_ABS_PATH_RE = /(?<![\w])\/(?:[\w.\-]+\/)+[\w.\-]*/g;

function _redactInternalPaths(message) {
  return String(message).replace(_WIN_ABS_PATH_RE, '[ruta interna]').replace(_POSIX_ABS_PATH_RE, '[ruta interna]');
}

function _toRendererIpcError(err) {
  const payload = {
    message: _redactInternalPaths(err && err.message ? String(err.message) : String(err)),
    code: err && err.code !== undefined ? err.code : -32000,
    category: err && err.category !== undefined ? err.category : 'INTERNAL_ERROR',
    details: err && err.details !== undefined ? err.details : undefined,
    request_id: err && typeof err.ipc_request_id === 'string' ? err.ipc_request_id : undefined,
  };
  return new Error(ANTARES_IPC_ERROR_PREFIX + JSON.stringify(payload, (_key, value) =>
    typeof value === 'string' ? _redactInternalPaths(value) : value,
  ));
}

function _isIdempotentMethod(method) {
  return _ipcCatalog().isIdempotent(method);
}

let _lastBackendRestartAt = 0;
let _backendRestartInFlight = false;

function _resolveIsDev() {
  try {
    return require('./window-manager').getIsDev();
  } catch { console.warn('No se pudo consultar el modo de la ventana.'); }
  try {
    return !require('electron').app.isPackaged;
  } catch { console.warn('No se pudo consultar el modo de ejecución.'); }
  return false;
}

function _isAllowedIpcSender(event) {
  return isTrustedRendererFrame(event, getMainWindow(), _resolveIsDev());
}

function _logSecurityRejection(reason, method, message) {
  appendLogEvent('WARN', 'security.rejected', {
    component: 'electron',
    outcome: 'rejected',
    reason,
    method: typeof method === 'string' && method ? method : undefined,
    message,
  });
}

function _handleBackendTermination(proc) {
  for (const [id, entry] of _pendingRequests) {
    if (entry.proc !== proc) continue;
    clearTimeout(entry.timeout);
    _pendingRequests.delete(id);
    entry.reject(_transientBackendError('Backend process exited while waiting for response'));
    entry.releasePending();
  }

  if (_attachedProcess !== proc) return;
  _attachedProcess = null;
  clearJobActivity();
}

function _consumeStdoutLines(pending, chunk, maxPendingBytes = Infinity) {
  const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  const lines = [];
  let dropped = false;
  let start = 0;
  for (let newline = piece.indexOf(0x0a); newline !== -1; newline = piece.indexOf(0x0a, start)) {
    const length = pending.len + newline - start;
    if (!pending.discarding && length > 0) {
      if (length > maxPendingBytes) {
        dropped = true;
      } else {
        const tail = piece.subarray(start, newline);
        lines.push(pending.len ? Buffer.concat([...pending.bufs, tail], length) : tail);
      }
    }
    pending = { bufs: [], len: 0 };
    start = newline + 1;
  }
  if (!pending.discarding && start < piece.length) {
    const length = pending.len + piece.length - start;
    if (length > maxPendingBytes) {
      pending = { bufs: [], len: 0, discarding: true };
      dropped = true;
    } else {
      pending.bufs.push(piece.subarray(start));
      pending.len = length;
    }
  }
  return { pending, lines, dropped };
}

function _handleBackendNotification(method, params) {
  if (method === 'agent.dispatch_finished') {
    require('./agent-tool-dispatch').notifyDispatchFinished(params);
    return;
  }
  if (method === 'agent.progress' && params?.source === 'shell_job') {
    require('./agent-events').notifyShellJobFinished(params);
  }
  if (
    method === 'process.progress' ||
    method === 'process.heartbeat' ||
    (typeof method === 'string' && /^job\..+\.(progress|heartbeat)$/.test(method))
  ) {
    noteJobActivity();
  } else if (method === 'process.complete' || (typeof method === 'string' && /^job\..+\.complete$/.test(method))) {
    clearJobActivity();
  }
  const win = getMainWindow();
  if (win && !win.isDestroyed()) win.webContents.send('ipc-notify', method, params);
}

function _ensureListeners() {
  const proc = getProcess();
  if (!proc) return false;
  if (_attachedProcess === proc) return true;

  _attachedProcess = proc;
  let pending = { bufs: [], len: 0 };

  const MAX_STDOUT_PENDING_BYTES = 64 * 1024 * 1024 + 4 * 1024 * 1024;

  proc.stdout.on('data', (data) => {
    const framed = _consumeStdoutLines(pending, data, MAX_STDOUT_PENDING_BYTES);
    pending = framed.pending;
    if (framed.dropped) {
      console.error('[ipc-router] dropped oversized stdout line (>68 MiB)');
      for (const [id, entry] of _pendingRequests) {
        if (entry.proc !== proc) continue;
        clearTimeout(entry.timeout);
        _pendingRequests.delete(id);
        const err = new Error('IPC framing corrupted: oversized line dropped');
        err.code = -32006;
        err.category = 'FRAMING_CORRUPTED';
        entry.reject(err);
        entry.releasePending();
      }
    }
    for (const lineBuf of framed.lines) {
      const line = lineBuf.toString('utf8');
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.method && msg.params !== undefined && msg.id === undefined) {
          if (getProcess() === proc) _handleBackendNotification(msg.method, msg.params);
          continue;
        }
        if (msg.id !== undefined && _pendingRequests.has(String(msg.id))) {
          const entry = _pendingRequests.get(String(msg.id));
          if (entry.proc !== proc) continue;
          clearTimeout(entry.timeout);
          _pendingRequests.delete(String(msg.id));
          entry.releasePending();
          if (typeof entry.responseBytes !== 'number' || entry.responseBytes === 0) {
            entry.responseBytes = lineBuf.byteLength;
          }
          if (msg.error) {
            const errMsg =
              typeof msg.error === 'object' ? msg.error.message || JSON.stringify(msg.error) : String(msg.error);
            const err = new Error(errMsg);
            if (typeof msg.error === 'object') {
              if (msg.error.code !== undefined) err.code = msg.error.code;
              if (msg.error.category !== undefined) err.category = msg.error.category;
              if (msg.error.details !== undefined) err.details = msg.error.details;
            }
            entry.reject(err);
          } else {
            if (entry.method === 'process_start' && msg.result && msg.result.started) {
              noteJobActivity();
            }
            entry.resolve(msg.result);
          }
        }
      } catch (err) {
        appendLogEvent('WARN', 'ipc.stdout_parse', {
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  });

  proc.once('exit', () => _handleBackendTermination(proc));
  proc.once('close', () => _handleBackendTermination(proc));

  return true;
}

function _getTimeoutForMethod(method) {
  return _ipcCatalog().timeoutMsFor(method);
}

function _getPendingRequestLimits() {
  return { maxPendingRequests: MAX_PENDING_REQUESTS, maxPendingPerMethod: MAX_PENDING_PER_METHOD };
}

function _capacityError(reason, pending, limit) {
  const err = new Error('IPC pending request capacity exceeded');
  err.code = -32005;
  err.category = 'CAPACITY_EXCEEDED';
  err.details = { retryable: true, reason, pending, limit };
  return err;
}

function _reservePendingRequest(method, admission = _backendAdmission) {
  if (admission.count >= MAX_PENDING_REQUESTS) {
    return { error: _capacityError('ipc_total_pending_limit', admission.count, MAX_PENDING_REQUESTS) };
  }
  const methodPending = admission.methods.get(method) || 0;
  if (methodPending >= MAX_PENDING_PER_METHOD) {
    return { error: _capacityError('ipc_method_pending_limit', methodPending, MAX_PENDING_PER_METHOD) };
  }

  admission.count += 1;
  admission.methods.set(method, methodPending + 1);
  return {
    release: () => {
      admission.count -= 1;
      const current = admission.methods.get(method) || 0;
      if (current <= 1) admission.methods.delete(method);
      else admission.methods.set(method, current - 1);
    },
  };
}

function _estimateStringJsonBytes(value) {
  let bytes = Buffer.byteLength(value, 'utf8') + 2;
  const escapes = /["\\\x00-\x1f]/g;
  while (escapes.test(value)) {
    let index = escapes.lastIndex - 1;
    for (; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code === 0x22 || code === 0x5c) bytes += 1;
      else if (code < 0x20)
        bytes += code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d ? 1 : 5;
      else break;
    }
    escapes.lastIndex = index;
  }
  return bytes;
}

const _ESTIMATE_NODE_BUDGET = 20000;

function _estimatePayloadBytes(value, ingress = false) {
  const ancestors = new Set();
  let nodesLeft = ingress ? 250_000 : _ESTIMATE_NODE_BUDGET;
  const limit = MAX_PENDING_REQUEST_BYTES - _rendererAdmission.bytes;
  const checkBytes = (bytes) => {
    if (ingress && bytes > limit) {
      throw _capacityError('ipc_pending_bytes_limit', _rendererAdmission.bytes, MAX_PENDING_REQUEST_BYTES);
    }
    return bytes;
  };
  const estimate = (entry, inArray = false, depth = 0) => {
    if (ingress && (depth > 64 || nodesLeft <= 0)) throw new TypeError('IPC payload is too complex');
    if (nodesLeft <= 0) return 64;
    nodesLeft -= 1;
    if (entry === null) return 4;
    if (typeof entry === 'string') return _estimateStringJsonBytes(entry);
    if (typeof entry === 'number') return Number.isFinite(entry) ? Buffer.byteLength(String(entry), 'utf8') : 4;
    if (typeof entry === 'boolean') return entry ? 4 : 5;
    if (typeof entry === 'undefined' || typeof entry === 'function' || typeof entry === 'symbol')
      return inArray ? 4 : 0;
    if (typeof entry === 'bigint') throw new TypeError('BigInt is not JSON serializable');
    if (Buffer.isBuffer(entry) || ArrayBuffer.isView(entry)) return entry.byteLength;
    if (entry instanceof ArrayBuffer) return entry.byteLength;
    if (typeof Blob !== 'undefined' && entry instanceof Blob) return entry.size;
    if (ancestors.has(entry)) throw new TypeError('Circular payload');

    ancestors.add(entry);
    try {
      if (Array.isArray(entry)) {
        let bytes = 2;
        for (let index = 0; index < entry.length; index += 1) {
          if (index > 0) bytes += 1;
          bytes = checkBytes(bytes + estimate(entry[index], true, depth + 1));
        }
        return bytes;
      }

      let bytes = 2;
      let first = true;
      for (const key in entry) {
        if (!Object.prototype.hasOwnProperty.call(entry, key)) continue;
        const child = entry[key];
        if (typeof child === 'undefined' || typeof child === 'function' || typeof child === 'symbol') continue;
        if (!first) bytes += 1;
        first = false;
        bytes = checkBytes(bytes + _estimateStringJsonBytes(key) + 1 + estimate(child, false, depth + 1));
      }
      return bytes;
    } finally {
      ancestors.delete(entry);
    }
  };

  try {
    return checkBytes(estimate(value));
  } catch (err) {
    if (ingress) throw err;
    return 0;
  }
}

function _ipcErrorCode(err) {
  if (!err || typeof err !== 'object') return undefined;
  if (typeof err.category === 'string' && err.category) return err.category;
  if (err.code !== undefined && err.code !== null) return String(err.code);
  const msg = typeof err.message === 'string' ? err.message : '';
  if (/timeout/i.test(msg)) return 'IPC_TIMEOUT';
  if (msg.includes('Backend process exited')) return 'BACKEND_EXITED';
  if (msg.includes('stdin write failed')) return 'BACKEND_STDIN_WRITE_FAILED';
  if (msg.includes('not available')) return 'BACKEND_UNAVAILABLE';
  return undefined;
}

function _logIpcTelemetry({
  method,
  requestId = null,
  elapsedMs,
  requestBytes = 0,
  responseBytes = 0,
  outcome = 'ok',
  waitedForDrain = false,
  errorCode,
  reason,
}) {
  const slow = elapsedMs >= IPC_TELEMETRY_SLOW_MS;
  const large = requestBytes >= IPC_TELEMETRY_LARGE_BYTES || responseBytes >= IPC_TELEMETRY_LARGE_BYTES;
  const normalizedOutcome = outcome === 'ok' ? 'success' : outcome === 'error' ? 'failed' : outcome;
  const baselineSample =
    normalizedOutcome === 'success' &&
    ((elapsedMs ^ Math.imul(requestBytes + responseBytes, 2654435761)) >>> 0) % 100 === 0;
  if (
    normalizedOutcome === 'success' &&
    !ipcTelemetryVerbose() &&
    !slow &&
    !large &&
    !waitedForDrain &&
    !baselineSample
  )
    return;

  const safeRequestId =
    requestId === null || requestId === undefined
      ? ''
      : String(requestId)
          .replace(/[^a-zA-Z0-9_.:@-]/g, '_')
          .slice(0, 160);
  const line =
    `[ipc-router] method=${method} elapsed_ms=${Math.round(elapsedMs)} ` +
    `request_id=${safeRequestId || '-'} request_bytes=${requestBytes} ` +
    `response_bytes=${responseBytes} outcome=${normalizedOutcome}` +
    (waitedForDrain ? ' backpressure=1' : '');
  appendLogEvent(
    normalizedOutcome === 'failed' || normalizedOutcome === 'timeout'
      ? 'ERROR'
      : normalizedOutcome === 'success' && !slow && !large && !waitedForDrain
        ? 'INFO'
        : 'WARN',
    'ipc.request',
    {
      request_id: safeRequestId || undefined,
      method,
      outcome: normalizedOutcome,
      duration_ms: elapsedMs,
      bytes: requestBytes + responseBytes,
      error_code: errorCode || undefined,
      reason: reason || (waitedForDrain ? 'backpressure' : undefined),
    },
  );
  if (slow || large || waitedForDrain || normalizedOutcome !== 'success') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

function getIpcBackpressureWaits() {
  return _ipcBackpressureWaits;
}

function resetIpcBackpressureWaits() {
  _ipcBackpressureWaits = 0;
}

function _usesAgentDeadline(method) {
  const catalog = _ipcCatalog();
  return catalog.INTERNAL_METHODS.has(method) && catalog.METHODS[method].handler === 'backend:agent_internal';
}

function _resumeStdin(proc, error) {
  if (!_stdinBackpressure.delete(proc)) return;
  for (const entry of _pendingRequests.values()) {
    if (_stdinBackpressure.has(proc)) break;
    if (entry.proc === proc) entry.resumeWrite?.(error);
  }
}

function _writeWhenReady(entry, payload) {
  const { proc } = entry;
  if (!_stdinBackpressure.has(proc)) return _writeStdinWithBackpressure(proc, payload);
  entry.waitedForDrain = true;
  return new Promise((resolve, reject) => {
    const deadline = _usesAgentDeadline(entry.method) ? Infinity : performance.now() + STDIN_QUEUE_WAIT_MS;
    const saturated = () => _capacityError('ipc_stdin_backpressure', 1, 1);
    const timer = Number.isFinite(deadline)
      ? setTimeout(() => entry.resumeWrite(saturated()), STDIN_QUEUE_WAIT_MS)
      : null;
    entry.resumeWrite = (error) => {
      clearTimeout(timer);
      entry.resumeWrite = null;
      if (entry.pendingReleased) return resolve();
      if (error) return reject(error);
      if (proc.killed || proc !== getProcess()) return reject(new Error('Backend process changed before write'));
      if (performance.now() >= deadline) return reject(saturated());
      resolve(_writeStdinWithBackpressure(proc, payload));
    };
  }).then(() => ({ waitedForDrain: true }));
}

function _writeStdinWithBackpressure(proc, payload) {
  return new Promise((resolve, reject) => {
    if (!proc || !proc.stdin || typeof proc.stdin.write !== 'function') {
      reject(new Error('Backend stdin is not writable'));
      return;
    }
    let settled = false;
    let onDrain = null;
    let onError = null;
    const settle = (err, waitedForDrain) => {
      if (settled) return;
      settled = true;
      if (onDrain) proc.stdin.removeListener('drain', onDrain);
      if (onError) proc.stdin.removeListener('error', onError);
      proc.stdin.removeListener?.('close', onClose);
      proc.removeListener?.('close', onClose);
      proc.removeListener?.('exit', onClose);
      _resumeStdin(proc, err);
      if (err) reject(err);
      else resolve({ waitedForDrain });
    };
    const onClose = () => settle(new Error('Backend stdin closed'));

    let ok;
    try {
      ok = proc.stdin.write(payload);
    } catch (err) {
      settle(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    if (ok !== false) {
      settle(null, false);
      return;
    }

    _ipcBackpressureWaits += 1;
    _stdinBackpressure.add(proc);
    onDrain = () => settle(null, true);
    onError = (err) => {
      settle(err instanceof Error ? err : new Error(String(err)));
    };
    proc.stdin.once('drain', onDrain);
    proc.stdin.once('error', onError);
    proc.stdin.once('close', onClose);
    proc.once?.('close', onClose);
    proc.once?.('exit', onClose);
  });
}

function _sendRequest(method, params) {
  const proc = getProcess();
  if (!proc || proc.killed) {
    return Promise.reject(_transientBackendError('Backend process not available'));
  }

  const id = crypto.randomUUID();
  const request = { jsonrpc: '2.0', id, method, params };
  const timeoutMs = _getTimeoutForMethod(method);
  const startedAt = Date.now();
  const reservation = _reservePendingRequest(method);
  let admissionError = reservation.error;
  let line;
  let requestBytes = 0;
  if (!admissionError) {
    const estimatedBytes = _estimatePayloadBytes(request) + 1;
    if (estimatedBytes > MAX_PENDING_REQUEST_BYTES - _pendingRequestBytes) {
      admissionError = _capacityError('ipc_pending_bytes_limit', _pendingRequestBytes, MAX_PENDING_REQUEST_BYTES);
    } else {
      try {
        line = `${JSON.stringify(request)}\n`;
        requestBytes = Buffer.byteLength(line, 'utf8');
        if (requestBytes > MAX_PENDING_REQUEST_BYTES - _pendingRequestBytes) {
          admissionError = _capacityError('ipc_pending_bytes_limit', _pendingRequestBytes, MAX_PENDING_REQUEST_BYTES);
        }
      } catch (err) {
        reservation.release();
        return Promise.reject(err);
      }
    }
  }
  if (admissionError) {
    if (reservation.release) reservation.release();
    try {
      admissionError.ipc_request_id = id;
    } catch {}
    _logIpcTelemetry({
      method,
      requestId: id,
      elapsedMs: Date.now() - startedAt,
      requestBytes,
      outcome: 'rejected',
      errorCode: _ipcErrorCode(admissionError),
      reason: admissionError.details && admissionError.details.reason,
    });
    return Promise.reject(admissionError);
  }

  _pendingRequestBytes += requestBytes;
  _ensureListeners();

  incrementPendingRequests();

  return new Promise((resolve, reject) => {
    let settled = false;
    let writeFinished = false;
    let bytesReleased = false;
    const releaseBytes = () => {
      if (!bytesReleased && writeFinished && entry.pendingReleased) {
        bytesReleased = true;
        _pendingRequestBytes -= requestBytes;
      }
    };

    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };

    const entry = {
      method,
      proc,
      responseBytes: 0,
      waitedForDrain: false,
      pendingReleased: false,
      timeout: null,
      releasePending: () => {
        if (entry.pendingReleased) return;
        entry.pendingReleased = true;
        entry.resumeWrite?.();
        reservation.release();
        releaseBytes();
        decrementPendingRequests();
      },
      resolve: (result) => {
        const outcome = result && typeof result === 'object' && result.started === false ? 'rejected' : 'success';
        _logIpcTelemetry({
          method,
          requestId: id,
          elapsedMs: Date.now() - startedAt,
          requestBytes,
          responseBytes: entry.responseBytes || 0,
          outcome,
          waitedForDrain: entry.waitedForDrain,
          reason: outcome === 'rejected' && result && typeof result === 'object' ? result.reason : undefined,
        });
        settle(resolve, result);
      },
      reject: (err, reason) => {
        if (settled) return;
        const outcome = reason ? 'rejected' : /timeout/i.test(err?.message) ? 'timeout' : 'error';
        if (err && typeof err === 'object') {
          try {
            err.ipc_request_id = id;
          } catch {}
        }
        _logIpcTelemetry({
          method,
          requestId: id,
          elapsedMs: Date.now() - startedAt,
          requestBytes,
          responseBytes: entry.responseBytes || 0,
          outcome,
          waitedForDrain: entry.waitedForDrain,
          errorCode: _ipcErrorCode(err),
          reason,
        });
        settle(reject, err);
      },
    };

    entry.timeout = setTimeout(() => {
      _pendingRequests.delete(id);
      entry.releasePending();
      entry.reject(new Error(`IPC timeout: ${method}`));
    }, timeoutMs);

    _pendingRequests.set(id, entry);

    _writeWhenReady(entry, line)
      .then((writeResult) => {
        entry.waitedForDrain = !!(writeResult && writeResult.waitedForDrain);
      })
      .catch((err) => {
        clearTimeout(entry.timeout);
        _pendingRequests.delete(id);
        entry.releasePending();
        if (err.details?.reason === 'ipc_stdin_backpressure') entry.reject(err, err.details.reason);
        else entry.reject(_transientBackendError(`Backend stdin write failed: ${err.message}`));
      })
      .finally(() => {
        writeFinished = true;
        releaseBytes();
      });
  });
}

function _buildUnavailableError() {
  const state = getState();
  const last = getLastError();
  const tail = _isPackaged() ? '' : getStderrTail();

  if (state === STATE.FATAL) {
    const base = last?.message || 'El backend no pudo iniciarse.';
    const suffix = tail ? `\n\nDetalle:\n${tail}` : '';
    const err = new Error(`${base}${suffix}`);
    err.code = 'BACKEND_FATAL';
    return err;
  }
  if (state === STATE.STARTING) {
    const err = new Error('El backend todavía se está iniciando. Intenta de nuevo en unos segundos.');
    err.code = 'BACKEND_STARTING';
    return err;
  }
  if (state === STATE.EXITED) {
    const suffix = tail ? `\n\nÚltima salida:\n${tail}` : '';
    const err = new Error(`El backend se cerró inesperadamente.${suffix}`);
    err.code = 'BACKEND_EXITED';
    return err;
  }
  const err = new Error('Backend no disponible (estado desconocido).');
  err.code = 'BACKEND_UNAVAILABLE';
  return err;
}

function _transientBackendError(message) {
  const err = new Error(message);
  _transientBackendErrors.add(err);
  return err;
}

const DB_CLEAR_MIN_INTERVAL_MS = 5000;
const MCP_STDIO_CONFIRM_MIN_INTERVAL_MS = 5000;
let _lastDbClearAttemptAt = 0;
let _lastMcpStdioConfirmAttemptAt = 0;

async function _maybeConfirmDbClear(method) {
  if (method !== 'db_clear') return;
  const now = Date.now();
  if (now - _lastDbClearAttemptAt < DB_CLEAR_MIN_INTERVAL_MS) {
    throw new Error('db_clear no puede repetirse con tanta rapidez; espera unos segundos');
  }
  _lastDbClearAttemptAt = now;
  const { getMainWindow } = require('./window-manager');
  const { response } = await require('./confirmation-bar').confirmInApp(getMainWindow(), {
    type: 'warning',
    buttons: ['Borrar todo', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    title: 'Borrar la base de datos local',
    message: '¿Borrar TODOS los datos locales de Antares?',
    detail: 'Se eliminarán los datos guardados en la base local. Esta acción no se puede deshacer.',
  });
  if (response !== 0) throw new Error('db_clear cancelado');
}

async function _maybeConfirmMcpStdio(method, params) {
  const registering = method === 'mcp_server_add' && params?.transport === 'stdio';
  const listing = method === 'mcp_server_tools' && typeof params?.server === 'string' && params.server.length > 0;
  if (!registering && !listing) return;
  _ensureListeners();
  const { approval, name } = await _sendRequest(
    'mcp_server_stdio_prepare',
    registering ? { command: params.command, args: params.args } : { server: params.server },
  );
  if (!approval && !registering) return;
  if (!approval) {
    throw new Error('No se pudo confirmar la ejecución del servidor MCP stdio');
  }
  const now = Date.now();
  if (now - _lastMcpStdioConfirmAttemptAt < MCP_STDIO_CONFIRM_MIN_INTERVAL_MS) {
    throw new Error('El registro de servidores MCP stdio no puede repetirse con tanta rapidez; espera unos segundos');
  }
  _lastMcpStdioConfirmAttemptAt = now;
  const { getMainWindow } = require('./window-manager');
  const serverName = String(name || params.name || 'servidor MCP').trim().slice(0, 120);
  const commandPreview = [approval.files[0].path, ...approval.args].map((arg) => JSON.stringify(arg)).join(' ');
  const files = approval.files.map(({ path, sha256 }) => `${path}\nSHA-256 ${sha256}`).join('\n\n');
  const { response } = await require('./confirmation-bar').confirmInApp(getMainWindow(), {
    type: 'warning',
    buttons: [approval.shell ? 'Autorizar intérprete de comandos' : 'Aprobar comando', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    title: 'Ejecución nativa en tu equipo',
    message: `¿Aprobar el comando de «${serverName}»?`,
    detail:
      'Antares ejecutará este comando como proceso nativo con tus permisos de usuario al verificar o usar el servidor:\n\n' +
      commandPreview +
      '\n\n' + files +
      (approval.shell ? '\n\nEl intérprete puede evaluar cadenas y ejecutar otros comandos. Autorízalo solo si confías en su contenido.' : ''),
  });
  if (response !== 0) throw new Error('Aprobación del servidor MCP cancelada');
  return approval.receipt;
}

function agentReadRetryDelay(method, err) {
  if (method !== 'agent_internal_approval_status' && method !== 'agent_internal_provider') return 0;
  if (err?.category !== 'MEMORY_PRESSURE' || err.details?.reason !== 'memory_pressure') return 0;
  const delay = err.details.retry_after_ms;
  return Number.isSafeInteger(delay) && delay > 0 && delay <= 5000 ? delay : 0;
}

async function ensureBackendReady() {
  if (isReady()) return;
  if (getState() === STATE.FATAL || !(await waitForReady(STARTUP_WAIT_MS))) throw _buildUnavailableError();
}

async function _callBackend(method, params) {
  await _maybeConfirmDbClear(method);
  await ensureBackendReady();

  if (method === 'mcp_server_add' || method === 'mcp_server_tools') {
    const approval = await _maybeConfirmMcpStdio(method, params);
    params = { ...params, stdio_approval: approval };
  }

  let lastErr = null;
  for (let attempt = 0; attempt <= MID_FLIGHT_RETRIES; attempt++) {
    try {
      _ensureListeners();
      return await _sendRequest(method, params);
    } catch (err) {
      lastErr = err;
      const delay = attempt === 0 && agentReadRetryDelay(method, err);
      if (delay) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }
      if (!_transientBackendErrors.has(err) || !_isIdempotentMethod(method) || attempt === MID_FLIGHT_RETRIES) {
        throw err;
      }
      const msg = err.message || '';

      appendLogEvent('WARN', 'ipc.retry', {
        component: 'electron',
        method,
        attempt: attempt + 1,
        reason: 'transient_error',
        outcome: 'degraded',
        request_id: err && err.ipc_request_id ? err.ipc_request_id : undefined,
        error_code: _ipcErrorCode(err),
      });
      console.warn(
        `[ipc-router] "${method}" transient failure (attempt ${attempt + 1}/${MID_FLIGHT_RETRIES + 1}): ${msg}. Waiting for backend...`,
      );
      const ready = await waitForReady(STARTUP_WAIT_MS);
      if (!ready) throw _buildUnavailableError();
    }
  }
  throw lastErr || _buildUnavailableError();
}

function _maybeTokenizeResultPaths(method, result, win) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  if (typeof result.result_path !== 'string') return result;
  const { createFileCapability } = require('./file-capabilities');
  const webContentsId = win && win.webContents ? win.webContents.id : null;
  const defaultName =
    typeof result.filename === 'string' && result.filename.trim()
      ? result.filename.trim()
      : method === 'spreadsheet_parse'
        ? 'spreadsheet-result.json'
        : 'result-file';
  const cap = createFileCapability({
    filePath: result.result_path,
    mode: 'read',
    webContentsId,
    name: defaultName,
  });
  cap.spreadsheetSpill = method === 'spreadsheet_parse';
  const next = { ...result, result_file_token: cap.token };
  delete next.result_path;
  return next;
}

const _NATIVE_CALLS = {
  dialog: (method, params, win, electron) => handleDialogCall(method, params, dialog, win, electron),
  autoimg: (method, params) => {
    const { handleAutoimgCall } = require('./autoimg-handlers');
    return handleAutoimgCall(method, params);
  },
  ubicaciones: (method, params) => {
    const { handleUbicacionesCall } = require('./ubicaciones-handlers');
    return handleUbicacionesCall(method, params);
  },
  spotify: (method, params) => {
    const { handleSpotifyCall } = require('./spotify-handlers');
    return handleSpotifyCall(method, params);
  },
  connections: (method, params) => {
    const { handleConnectionsCall } = require('./connections-handlers');
    return handleConnectionsCall(method, params);
  },
  agent: (method, params) => {
    const { handleAgentCall } = require('./agent-handlers');
    return handleAgentCall(method, params);
  },
  session: (method, params) => {
    const { handleSupabaseSessionCall } = require('./supabase-session-handlers');
    return handleSupabaseSessionCall(method, params);
  },
  supabase_admin: (method, params) => {
    if (_resolveIsDev()) throw new Error('Supabase admin IPC is available only in the packaged app');
    const { handleSupabaseAdminCall } = require('./supabase-admin-handlers');
    return handleSupabaseAdminCall(method, params);
  },
};

function _resolveCachedApiKey(provider) {
  const { resolveProviderApiKey } = require('./ubicaciones-secure-keys');
  return resolveProviderApiKey(provider);
}

function _isPackaged() {
  try {
    return !!require('electron').app.isPackaged;
  } catch {
    console.warn('No se pudo comprobar el empaquetado de Electron.');
    return false;
  }
}

function _requireTrustedSender(event, method) {
  if (!_isAllowedIpcSender(event)) {
    _logSecurityRejection('untrusted_sender', method);
    throw new Error('IPC call rejected: untrusted sender frame');
  }
}

function _tagValidationError(err, method) {
  if (err && typeof err === 'object' && err.category === undefined) {
    err.code = -32602;
    err.category = 'VALIDATION_ERROR';
  }
  _logSecurityRejection('file_policy', method, err && err.message ? err.message : undefined);
}

function _validateNativePaths(method, params) {
  const { _assertNoRawAbsolutePaths } = require('./file-capabilities');
  const catalog = _ipcCatalog();
  const entry = catalog.METHODS[method];
  const revokesAgentGrant = method === 'agent_context_remove_file';
  if (entry.validateNativeInput || revokesAgentGrant) {
    require('./ipc-native-input').assertNativeInput(entry.inputSchema, params);
  }
  const fileParams = revokesAgentGrant ? { ...params, path: undefined } : params;
  _assertNoRawAbsolutePaths(fileParams, {
    allowRegisteredReadPaths: true,
    allowRawAbsolutePathKeys: catalog.RAW_OUTPUT_PATH_METHODS.has(method) ? new Set(['path']) : undefined,
    writePathKeys: catalog.METHOD_OUTPUT_PATH_KEYS.get(method),
  });
}

function registerIpcHandlers() {
  if (!_isPackaged()) reloadIpcMethods();

  const dispatch = async (method, params, win) => {
    const { BrowserWindow, session, nativeImage } = require('electron');
    try {
      const nativeHandler = _ipcCatalog().nativeDispatchFor(method);
      if (nativeHandler) {
        let nativeParams = params;
        const startedAt = Date.now();
        const requestBytes = _estimatePayloadBytes(params);
        try {
          _validateNativePaths(method, params);
          nativeParams = await _validateAndResolveWriteParams(nativeParams, win, method);
        } catch (err) {
          _tagValidationError(err, method);
          _logIpcTelemetry({
            method,
            elapsedMs: Date.now() - startedAt,
            requestBytes,
            responseBytes: 0,
            outcome: 'rejected',
            errorCode: _ipcErrorCode(err),
          });
          throw err;
        }
        const nativeCall = _NATIVE_CALLS[nativeHandler];
        try {
          const result = await nativeCall(method, nativeParams, win, {
            BrowserWindow,
            session,
            nativeImage,
            confirmPdfOutputPath: (outputPath) => _validateAndResolveWriteParams({ outputPath }, win, method),
          });
          _logIpcTelemetry({
            method,
            elapsedMs: Date.now() - startedAt,
            requestBytes,
            responseBytes: _estimatePayloadBytes(result),
            outcome: 'success',
          });
          return result;
        } catch (err) {
          _logIpcTelemetry({
            method,
            elapsedMs: Date.now() - startedAt,
            requestBytes,
            responseBytes: 0,
            outcome: 'error',
            errorCode: _ipcErrorCode(err),
          });
          throw err;
        }
      }
    } catch (err) {
      throw _toRendererIpcError(err);
    }
    let backendParams;
    try {
      backendParams = _maybeResolveFileTokens(params, win, method);
      backendParams = await _validateAndResolveWriteParams(backendParams, win, method);
    } catch (err) {
      _tagValidationError(err, method);
      _logIpcTelemetry({
        method,
        elapsedMs: 0,
        requestBytes: _estimatePayloadBytes(params),
        outcome: 'rejected',
        errorCode: _ipcErrorCode(err),
      });
      throw _toRendererIpcError(err);
    }

    if (method === 'preview_ubicacion' || method === 'generar_ubicaciones') {
      const provider = backendParams && typeof backendParams === 'object' ? backendParams.provider : '';
      const injected = _resolveCachedApiKey(provider);
      backendParams = { ...backendParams, api_key: injected };
    }

    try {
      const result = method.startsWith('agent_skill_') || method === 'agent_skills_list'
        ? await require('./agent-action-review').reviewAction(method, backendParams, input => _callBackend(method, input))
        : await _callBackend(method, backendParams);
      return _maybeTokenizeResultPaths(method, result, win);
    } catch (err) {
      throw _toRendererIpcError(err);
    }
  };

  ipcMain.handle('ipc-call', async (event, method, params) => {
    const methodName = typeof method === 'string' ? method.slice(0, 120) : undefined;
    _requireTrustedSender(event, methodName);
    if (typeof method !== 'string' || !_getAllowedMethods().has(method)) {
      _logSecurityRejection('method_not_allowed');
      const hint = ' Reinicia Antares por completo (cierra todas las ventanas) para recargar la allowlist IPC.';
      throw new Error(`IPC method not allowed: ${methodName ?? ''}.${hint}`);
    }
    if (_ipcCatalog().INTERNAL_METHODS.has(method)) {
      _logSecurityRejection('internal_method', method);
      throw new Error(`IPC method not allowed: ${method} (internal)`);
    }
    const reservation = _reservePendingRequest(method, _rendererAdmission);
    if (reservation.error) throw _toRendererIpcError(reservation.error);
    let bytes = 0;
    try {
      try {
        if (params != null && (typeof params !== 'object' || Array.isArray(params))) {
          throw new TypeError('IPC params must be an object');
        }
        bytes = _estimatePayloadBytes(params, true);
      } catch (err) {
        if (err instanceof TypeError) _tagValidationError(err, method);
        throw _toRendererIpcError(err);
      }
      _rendererAdmission.bytes += bytes;
      return await dispatch(method, params, getMainWindow());
    } finally {
      _rendererAdmission.bytes -= bytes;
      reservation.release();
    }
  });

  ipcMain.handle('backend-status', async (event) => {
    _requireTrustedSender(event, 'backend-status');
    const isPackaged = _isPackaged();
    const { degraded, failedHandlerModules } = getReadyDegraded();
    const lastError = getLastError();
    return {
      state: getState(),
      ready: isReady(),
      lastError: isPackaged && lastError ? {
        ...lastError,
        message: _redactInternalPaths(lastError.message),
        stderrTail: '',
      } : lastError,
      health: getHealthStatus(),
      degraded,
      failedHandlerModules,
      stderrTail: isPackaged ? '' : getStderrTail(),
    };
  });

  ipcMain.handle('backend-restart', async (event) => {
    _requireTrustedSender(event, 'backend-restart');
    const now = Date.now();
    if (_backendRestartInFlight || now - _lastBackendRestartAt < BACKEND_RESTART_MIN_INTERVAL_MS) {
      return { success: false, state: getState(), error: 'rate_limited' };
    }

    _backendRestartInFlight = true;
    _lastBackendRestartAt = now;
    try {
      const win = getMainWindow();
      const { response } = await require('./confirmation-bar').confirmInApp(win, {
        type: 'question',
        buttons: ['Reiniciar', 'Cancelar'],
        defaultId: 1,
        cancelId: 1,
        title: 'Reiniciar backend',
        message: '¿Reiniciar el servicio de Antares?',
        detail: 'Las operaciones en curso pueden interrumpirse.',
      });
      if (response !== 0) return { success: false, state: getState(), cancelled: true };
      const ok = await manualRestart(_resolveIsDev(), { force: true, reason: 'user_requested' });
      return { success: ok, state: getState() };
    } finally {
      _backendRestartInFlight = false;
    }
  });

  ipcMain.handle('window-control', async (event, action) => {
    _requireTrustedSender(event, 'window-control');
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return { handled: false };
    if (action === 'minimize') {
      win.minimize();
      return { handled: true };
    }
    if (action === 'maximize') {
      win.isMaximized() ? win.unmaximize() : win.maximize();
      return { handled: true, maximized: win.isMaximized() };
    }
    if (action === 'close') {
      win.close();
      return { handled: true };
    }
    return { handled: false };
  });

  // @external(Windows) Al redimensionar la ventana, este color queda visible hasta que el renderer repinta.
  ipcMain.handle('window-background', async (event, color) => {
    _requireTrustedSender(event, 'window-background');
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return { handled: false };
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return { handled: false };
    win.setBackgroundColor(color);
    return { handled: true };
  });
}

module.exports = {
  registerIpcHandlers,
  _ensureListeners,
  _consumeStdoutLines,
  _maybeResolveFileTokens,
  _validateAndResolveWriteParams,
  _isAllowedIpcSender,
  _sendRequest,
  _callBackend,
  _isIdempotentMethod,
  _toRendererIpcError,
  _writeStdinWithBackpressure,
  _getPendingRequestLimits,
  _logIpcTelemetry,
  _estimatePayloadBytes,
  _estimateJsonBytes: _estimatePayloadBytes,
  _maybeTokenizeResultPaths,
  getIpcBackpressureWaits,
  resetIpcBackpressureWaits,
  ANTARES_IPC_ERROR_PREFIX,
};
