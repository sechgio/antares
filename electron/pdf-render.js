const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const { sanitizeHtmlForPdf } = require('../shared/html-sanitizer');
const { raceTimeout, sleep } = require('./async-utils');
const { isAllowedReadPath } = require('./path-allowlist');
const { resolveCapability, createFileCapability, cleanupStagedCapability } = require('./file-capabilities');
const { embedCanvasManifest } = require('./canvas-pdf-manifest');
const { _sanitizeFilename, _sanitizePdfOutputPath, _assertSafePdfOutputPath } = require('./write-roots');

function resolveImagePath(rawPath, webContentsId) {
  if (typeof rawPath !== 'string') return null;
  if (rawPath.startsWith('antares-')) return resolveCapability(rawPath, 'read', webContentsId).path;
  return path.isAbsolute(rawPath) && isAllowedReadPath(rawPath) ? rawPath : null;
}

function _localImageEntries(rawPaths, webContentsId = null) {
  if (!rawPaths || typeof rawPaths !== 'object' || Array.isArray(rawPaths)) return [];
  const allowedExtensions = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif', '.tif', '.tiff', '.ico']);

  return Object.entries(rawPaths).flatMap(function localImageEntry([token, rawPath]) {
    if (typeof token !== 'string' || !/^antares-local-image:[a-zA-Z0-9_-]{1,120}$/.test(token)) return [];

    const resolvedPath = resolveImagePath(rawPath, webContentsId);

    if (typeof resolvedPath !== 'string' || !path.isAbsolute(resolvedPath)) return [];
    if (!allowedExtensions.has(path.extname(resolvedPath).toLowerCase())) return [];
    return [{ token, path: resolvedPath, fileUrl: pathToFileURL(resolvedPath).toString() }];
  });
}

const IMAGE_MIME_BY_EXT = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.bmp', 'image/bmp'],
  ['.gif', 'image/gif'],
  ['.tif', 'image/tiff'],
  ['.tiff', 'image/tiff'],
  ['.ico', 'image/x-icon'],
]);
const MAX_LOCAL_IMAGE_DATA_BYTES = 20 * 1024 * 1024;

async function _localImageDataUrl(entry) {
  const ext = path.extname(entry.path).toLowerCase();
  const mime = IMAGE_MIME_BY_EXT.get(ext);
  if (!mime) throw new Error(`tipo de imagen no soportado: ${ext}`);
  const stat = await fs.promises.stat(entry.path);
  if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_LOCAL_IMAGE_DATA_BYTES) {
    throw new Error(`imagen local no apta para incrustar: ${entry.path}`);
  }
  const content = await fs.promises.readFile(entry.path);
  return `data:${mime};base64,${content.toString('base64')}`;
}

async function writePdfHtml(file, html, images, expired) {
  const body = images.length ? htmlWithImages(html, images, expired) : html;
  await fs.promises.writeFile(file, body, 'utf8');
  if (expired()) throw new Error('Tiempo agotado generando el PDF');
}

async function* htmlWithImages(html, images, expired) {
  const entries = new Map(images.map((entry) => [entry.token, entry]));
  let offset = 0;
  for (const match of html.matchAll(/antares-local-image:[a-zA-Z0-9_-]+/g)) {
    const entry = entries.get(match[0]);
    if (!entry) continue;
    if (expired()) return;
    yield html.slice(offset, match.index);
    yield await _localImageDataUrl(entry);
    offset = match.index + match[0].length;
  }
  yield html.slice(offset);
}

async function _cleanupStagedImageCapabilities(rawPaths, webContentsId = null) {
  if (!rawPaths || typeof rawPaths !== 'object' || Array.isArray(rawPaths)) return;
  const tokens = new Set(
    Object.values(rawPaths).filter((value) => typeof value === 'string' && value.startsWith('antares-read_')),
  );
  await Promise.all([...tokens].map((token) => cleanupStagedCapability(token, webContentsId)));
}

const PDF_RENDER_SLOTS = 2;
const PDF_WINDOW_IDLE_MS = 15_000;
const MAX_QUEUED_PDF_RENDERS = 2;
const MAX_QUEUED_PDF_HTML_BYTES = 64 * 1024 * 1024;
const pdfRenderSlots = Array.from({ length: PDF_RENDER_SLOTS }, (_, i) => ({
  queue: Promise.resolve(),
  busy: false,
  queued: 0,
  window: null,
  idleTimer: null,
  session: null,
  partition: `pdf-render-${i}`,
}));
let pdfSlotCursor = 0;
let queuedPdfRenderCount = 0;
let queuedPdfHtmlBytes = 0;

function _nextPdfSlot() {
  const slot = pdfRenderSlots[pdfSlotCursor % PDF_RENDER_SLOTS];
  pdfSlotCursor += 1;
  return slot;
}

function _reserveQueuedPdfRender(htmlBytes) {
  if (queuedPdfRenderCount >= MAX_QUEUED_PDF_RENDERS || queuedPdfHtmlBytes + htmlBytes > MAX_QUEUED_PDF_HTML_BYTES) {
    return null;
  }

  queuedPdfRenderCount += 1;
  queuedPdfHtmlBytes += htmlBytes;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    queuedPdfRenderCount -= 1;
    queuedPdfHtmlBytes -= htmlBytes;
  };
}

function releasePdfSlot(slot) {
  if (slot.queued) return;
  slot.busy = false;
  if (!slot.window) return;
  const timer = setTimeout(() => {
    if (slot.idleTimer !== timer || slot.busy) return;
    slot.idleTimer = null;
    if (!slot.window.isDestroyed()) slot.window.destroy();
    slot.window = null;
  }, PDF_WINDOW_IDLE_MS);
  timer.unref?.();
  slot.idleTimer = timer;
}

function renderHtmlToPdf(params = {}, electronModules = {}, webContentsId = null) {
  const slot = _nextPdfSlot();
  const isQueued = slot.busy;
  let releaseQueue = null;
  if (isQueued) {
    const htmlBytes = typeof params.html === 'string' ? Buffer.byteLength(params.html, 'utf8') : 0;
    releaseQueue = _reserveQueuedPdfRender(htmlBytes);
    if (!releaseQueue) {
      return _cleanupStagedImageCapabilities(params.localImagePaths, webContentsId).then(() => {
        throw new Error('Cola de render PDF ocupada; vuelve a intentarlo.');
      });
    }
    slot.queued += 1;
  } else {
    clearTimeout(slot.idleTimer);
    slot.idleTimer = null;
    slot.busy = true;
  }

  const render = async () => {
    if (releaseQueue) {
      slot.queued -= 1;
      releaseQueue();
      releaseQueue = null;
    }
    try {
      return await _renderHtmlToPdf(params, electronModules, slot, webContentsId);
    } finally {
      releasePdfSlot(slot);
    }
  };
  const result = slot.queue.then(render, render);
  slot.queue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function _resetPdfRenderPool() {
  for (const slot of pdfRenderSlots) {
    clearTimeout(slot.idleTimer);
    slot.idleTimer = null;
    slot.queue = Promise.resolve();
    slot.busy = false;
    slot.queued = 0;
    slot.window = null;
    slot.session = null;
  }
  pdfSlotCursor = 0;
  queuedPdfRenderCount = 0;
  queuedPdfHtmlBytes = 0;
}

async function _renderHtmlToPdf(params = {}, electronModules = {}, slot, webContentsId = null) {
  const html = typeof params.html === 'string' ? params.html : '';
  if (!html.trim()) {
    throw new Error('HTML requerido para generar PDF');
  }

  const localImages = _localImageEntries(params.localImagePaths, webContentsId);
  const allowedFileUrls = new Set();

  const MAX_HTML_BYTES = 150 * 1024 * 1024;
  if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
    throw new Error('HTML excede el tamaño máximo permitido (150 MB)');
  }
  const sanitizedHtml = sanitizeHtmlForPdf(html);

  const { BrowserWindow, session } = electronModules;
  if (!BrowserWindow) {
    throw new Error('BrowserWindow no disponible para generar PDF');
  }

  const PDF_TIMEOUT_MS = 900_000;
  const timeoutMs =
    Number.isFinite(params.timeoutMs) && params.timeoutMs > 0
      ? Math.min(params.timeoutMs, PDF_TIMEOUT_MS)
      : PDF_TIMEOUT_MS;
  let timeoutHandle = null;
  let timedOut = false;
  const timeoutPromise = new Promise((_resolve, reject) => {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      reject(new Error('Tiempo agotado generando el PDF'));
    }, timeoutMs);
  });

  let tempDir = null;
  let clearInterceptors = () => {};

  const renderBody = async () => {
    const partitionName = slot.partition;
    let pdfSession = slot.session;
    if (!pdfSession && session && typeof session.fromPartition === 'function') {
      pdfSession = session.fromPartition(partitionName);
      slot.session = pdfSession;
    }

    let pdfWindow = slot.window;
    if (!pdfWindow || pdfWindow.isDestroyed()) {
      pdfWindow = new BrowserWindow({
        show: false,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          ...(pdfSession ? { session: pdfSession } : {}),
        },
      });
      slot.window = pdfWindow;
    }

    clearInterceptors = () => {
      try {
        const targetSession = pdfSession || pdfWindow.webContents.session;
        if (targetSession && targetSession.webRequest) {
          targetSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, null);
        }
      } catch { console.warn('No se pudo retirar el filtro de solicitudes del PDF.'); }
    };

    if (pdfWindow.webContents.session && pdfWindow.webContents.session.webRequest) {
      const filter = (details, callback) => {
        const url = details.url || '';
        if (
          url.startsWith('data:') ||
          allowedFileUrls.has(url) ||
          url.startsWith('https://fonts.googleapis.com/') ||
          url.startsWith('https://fonts.gstatic.com/')
        ) {
          callback({ cancel: false });
        } else {
          callback({ cancel: true });
        }
      };
      pdfWindow.webContents.session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, filter);
    }

    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'antares-pdf-'));
    const htmlPath = path.join(tempDir, 'render.html');
    const htmlUrl = pathToFileURL(htmlPath).toString();
    allowedFileUrls.add(htmlUrl);
    await writePdfHtml(htmlPath, sanitizedHtml, localImages, () => timedOut);

    const didFinishLoad = new Promise((resolve, reject) => {
      const onDidFailLoad = (_event, _code, description) => {
        pdfWindow.webContents.removeListener('did-finish-load', onDidFinishLoad);
        reject(new Error(description || 'No se pudo cargar el HTML para PDF'));
      };
      const onDidFinishLoad = () => {
        pdfWindow.webContents.removeListener('did-fail-load', onDidFailLoad);
        resolve();
      };
      pdfWindow.webContents.once('did-finish-load', onDidFinishLoad);
      pdfWindow.webContents.once('did-fail-load', onDidFailLoad);
    });

    await pdfWindow.loadFile(htmlPath);
    await didFinishLoad;

    try {
      await raceTimeout(
        pdfWindow.webContents.executeJavaScript(
          'document.fonts && document.fonts.status === "loaded" ? true : (document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true)',
        ),
        1500,
        () => {},
      );
    } catch { console.warn('No se pudo confirmar la carga del contenido antes de imprimir.'); }

    let pdfBuffer = await pdfWindow.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      pageSize: 'A4',
      margins: { marginType: 'none' },
    });
    if (timedOut) throw new Error('Tiempo agotado generando el PDF');

    if (params.canvas_manifest_b64) {
      pdfBuffer = await embedCanvasManifest(tempDir, pdfBuffer, params.canvas_manifest_b64);
    }

    if (typeof pdfWindow.loadURL === 'function') {
      try {
        await pdfWindow.loadURL('about:blank');
      } catch {
        if (!pdfWindow.isDestroyed()) {
          pdfWindow.destroy();
          slot.window = null;
        }
      }
    }

    const filename = _sanitizeFilename(params.filename) || 'reporte.pdf';
    let outputPath = _sanitizePdfOutputPath(params.outputPath, filename);

    if (!outputPath) {
      const autoDir = path.join(os.tmpdir(), 'antares-pdf-out');
      await fs.promises.mkdir(autoDir, { recursive: true });
      outputPath = path.join(autoDir, `${crypto.randomUUID()}_${filename}`);
    }

    await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
    if (timedOut) throw new Error('Tiempo agotado generando el PDF');
    const requestedPath = typeof params.outputPath === 'string' && params.outputPath.trim();
    if (requestedPath) _assertSafePdfOutputPath(outputPath);
    const stagedPath = path.join(path.dirname(outputPath), `.antares-pdf-${crypto.randomUUID()}.tmp`);
    const stagedFile = await fs.promises.open(stagedPath, 'wx');
    try {
      try {
        if (timedOut) throw new Error('Tiempo agotado generando el PDF');
        await stagedFile.writeFile(pdfBuffer);
      } finally {
        await stagedFile.close();
      }
      if (timedOut) throw new Error('Tiempo agotado generando el PDF');
      if (requestedPath) {
        _assertSafePdfOutputPath(outputPath);
        electronModules.confirmPdfOutputPath?.(outputPath);
      }
      clearTimeout(timeoutHandle);
      await fs.promises.rename(stagedPath, outputPath);
    } finally {
      await fs.promises.rm(stagedPath, { force: true }).catch(() => console.warn('No se pudo eliminar el PDF temporal.'));
    }

    const cap = createFileCapability({
      filePath: outputPath,
      mode: 'read',
      webContentsId,
      name: path.basename(outputPath),
      size: pdfBuffer.length,
    });

    const result = {
      saved_path: outputPath,
      filename,
      file_token: cap.token,
    };

    const wantBase64 = params.return_base64 === true;
    if (wantBase64) {
      result.pdf_base64 = pdfBuffer.toString('base64');
    }

    return result;
  };

  let renderFailed = false;
  const bodyPromise = renderBody();

  try {
    return await Promise.race([bodyPromise, timeoutPromise]);
  } catch (err) {
    renderFailed = true;
    throw err;
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    clearInterceptors();
    await _cleanupStagedImageCapabilities(params.localImagePaths, webContentsId);
    const win = slot.window;
    if (win && !win.isDestroyed()) {
      if (timedOut || renderFailed) {
        win.destroy();
        slot.window = null;
      }
    }
    if (timedOut || renderFailed) {
      await raceTimeout(
        bodyPromise.catch(() => {}),
        5_000,
        () => {},
      );
    }
    if (tempDir) {
      let attempts = 0;
      const tryRm = async () => {
        for (;;) {
          try {
            await fs.promises.rm(tempDir, { recursive: true, force: true });
            return;
          } catch (err) {
            attempts++;
            if (attempts >= 5 || err.code !== 'EBUSY') throw err;
            await sleep(200 * attempts);
          }
        }
      };
      await tryRm().catch((err) => {
        console.warn('[pdf-render] Failed to clean temp dir after retries:', err.message);
      });
    }
  }
}

module.exports = {
  renderHtmlToPdf,
  _resetPdfRenderPool,
};
