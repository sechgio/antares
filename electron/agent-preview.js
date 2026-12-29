'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { pathToFileURL, fileURLToPath } = require('node:url');

const HOST = '127.0.0.1';
const RELOAD_DEBOUNCE_MS = 150;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.xml': 'application/xml; charset=utf-8',
};

let server = null;
let starting = null;
let origin = '';
const localPreviews = new Map();
const pages = new Map();
const documents = new Map();

const LOCAL_PREVIEW_CSP =
  "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; " +
  "img-src 'self' data: blob:; media-src 'self'; font-src 'self' data:; connect-src 'none'; frame-src 'none'; " +
  "object-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";
const PREVIEW_PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=()';

function key(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function inside(target, base) {
  const t = key(target);
  const b = key(base).replace(/[\\/]+$/, '');
  return t === b || t.startsWith(b + path.sep);
}

function hosts() {
  const { port } = server.address();
  return new Set([`${HOST}:${port}`, `localhost:${port}`]);
}

function fileRange(header, size) {
  const range = /^bytes=(\d*)-(\d*)$/i.exec(header || '');
  if (!range || (!range[1] && !range[2])) return null;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  return start < size && start <= end && (range[1] || Number(range[2]) > 0) ? { start, end } : false;
}

async function serveFile(req, res, file, stat, type) {
  const range = req.method === 'GET' ? fileRange(req.headers.range, stat.size) : null;
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': LOCAL_PREVIEW_CSP,
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': PREVIEW_PERMISSIONS_POLICY,
  };
  if (range === false) {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` });
    return res.end();
  }
  const length = range ? range.end - range.start + 1 : stat.size;
  res.writeHead(range ? 206 : 200, {
    ...headers,
    'Content-Length': length,
    ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}` } : {}),
  });
  if (req.method === 'HEAD' || !length) return res.end();
  await pipeline(file.createReadStream({ ...range, autoClose: false }), res);
}

function fileIdentity(stat) {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

async function servePath(req, res, filename, identity, type, isCurrent) {
  const file = await fs.promises.open(filename, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || fileIdentity(stat) !== identity || !isCurrent()) throw new Error('Archivo no disponible');
    await serveFile(req, res, file, stat, type);
  } finally {
    await file.close();
  }
}

async function serveLocal(req, res, pathname, deny) {
  const preview = localAt(pathname);
  if (!preview) return deny(404);
  let rel;
  try {
    rel = decodeURIComponent(pathname.slice(preview.prefix.length));
  } catch {
    return deny(400);
  }
  if (rel.includes('\0')) return deny(400);
  const dir = preview.root;
  const target = path.resolve(dir, rel || '.');
  if (!inside(target, dir)) return deny(404);
  const realRoot = await fs.promises.realpath(dir);
  let real = await fs.promises.realpath(target);
  if (!inside(real, realRoot)) return deny(404);
  let stat = await fs.promises.stat(real);
  if (stat.isDirectory()) {
    real = await fs.promises.realpath(path.join(real, 'index.html'));
    if (!inside(real, realRoot)) return deny(404);
    stat = await fs.promises.stat(real);
  }
  if (!stat.isFile()) return deny(404);
  await servePath(req, res, real, fileIdentity(stat), TYPES[path.extname(real).toLowerCase()] || 'application/octet-stream',
    () => localPreviews.get(preview.scope) === preview);
}

async function handle(req, res) {
  const deny = (status) => {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(String(status));
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') return deny(405);
  if (!hosts().has(String(req.headers.host || '').toLowerCase())) return deny(403);
  const pathname = String(req.url || '').split(/[?#]/)[0];
  const document = documents.get(pathname);
  try {
    if (document) await servePath(req, res, document.path, document.identity, TYPES['.pdf'],
      () => documents.get(pathname) === document);
    else await serveLocal(req, res, pathname, deny);
  } catch {
    if (res.headersSent) res.destroy();
    else deny(404);
  }
}

function listen() {
  if (server) return Promise.resolve();
  if (starting) return starting;
  const created = http.createServer((req, res) => {
    handle(req, res).catch(() => res.destroy());
  });
  starting = new Promise((resolve, reject) => {
    created.once('error', reject);
    created.listen(0, HOST, () => {
      created.removeListener('error', reject);
      created.unref();
      server = created;
      origin = `http://${HOST}:${created.address().port}`;
      resolve();
    });
  }).finally(() => {
    starting = null;
  });
  return starting;
}

function stopWatching(preview) {
  clearTimeout(preview.reloadTimer);
  preview.reloadTimer = null;
  if (preview.watcher) {
    try {
      preview.watcher.close();
    } catch { console.warn('No se pudo detener la observación de la vista previa.'); }
  }
  preview.watcher = null;
}

function watch(preview) {
  try {
    preview.watcher = fs.watch(preview.root, { recursive: true }, () => {
      clearTimeout(preview.reloadTimer);
      preview.reloadTimer = setTimeout(() => {
        preview.reloadTimer = null;
        preview.onChange?.();
      }, RELOAD_DEBOUNCE_MS);
    });
    preview.watcher.on('error', () => stopWatching(preview));
  } catch {
    preview.watcher = null;
  }
}

function releaseLocalPreview(scope = null) {
  const preview = localPreviews.get(scope);
  if (preview) stopWatching(preview);
  localPreviews.delete(scope);
}

function localPreview(scope, root) {
  const previous = localPreviews.get(scope);
  if (previous && key(previous.root) === key(root)) return previous;
  releaseLocalPreview(scope);
  const preview = { scope, root, prefix: `/${crypto.randomBytes(16).toString('hex')}/` };
  localPreviews.set(scope, preview);
  watch(preview);
  return preview;
}

async function open(file, { onReload, scope = null } = {}) {
  const dir = path.dirname(file);
  const preview = localPreview(scope, dir);
  preview.onChange = onReload;
  const ready = await listen().then(() => true, () => false);
  if (localPreviews.get(scope) !== preview) throw new Error('La vista previa se cerró antes de abrir el archivo');
  preview.file = !ready;
  if (!ready) return { url: pathToFileURL(file).href, root: dir, server: false };
  const rel = path.relative(dir, file).split(path.sep).map(encodeURIComponent).join('/');
  return { url: `${origin}${preview.prefix}${rel}`, root: dir, server: true };
}

function scopedLocals(scope) {
  return scope === undefined ? [...localPreviews.values()] : [localPreviews.get(scope)].filter(Boolean);
}

function localAt(pathname, scope) {
  return scopedLocals(scope).find((preview) => !preview.file && pathname.startsWith(preview.prefix));
}

function ownsHttp(parsed, includeDocuments, scope) {
  return !!server && parsed.origin === origin &&
    ((includeDocuments && documents.has(parsed.pathname)) ||
      Boolean(localAt(parsed.pathname, scope)));
}

function owns(url, includeDocuments = true, scope = null) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'file:') {
    try {
      const target = fileURLToPath(parsed);
      return scopedLocals(scope).some((preview) => preview.file && inside(target, preview.root));
    } catch {
      return false;
    }
  }
  return isPage(url) || ownsHttp(parsed, includeDocuments, scope);
}

async function openDocument(filename, sha256) {
  const file = await fs.promises.open(filename, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 100 * 1024 * 1024) throw new Error('El PDF ya no está disponible');
    const hash = crypto.createHash('sha256');
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    const identity = fileIdentity(stat);
    if (hash.digest('hex') !== sha256 || identity !== fileIdentity(await file.stat()))
      throw new Error('El PDF cambió; vuelve a generarlo antes de abrirlo');
    await listen();
    const pathname = `/document/${crypto.randomBytes(16).toString('hex')}/${encodeURIComponent(path.basename(filename))}`;
    documents.set(pathname, { path: filename, identity });
    return `${origin}${pathname}#view=FitH`;
  } finally {
    await file.close();
  }
}

function releaseDocument(url) {
  documents.delete(new URL(url).pathname);
}

const PAGE_SCHEME = 'antares-page';
const PAGE_HOST = 'frame';
const PAGE_PATH = /^\/(?:living-)?[0-9a-f]{32}\/(index|content)\.html$/;
const boundPageProtocols = new WeakSet();

function pageRecord(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== `${PAGE_SCHEME}:` ||
    parsed.hostname !== PAGE_HOST ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.search ||
    parsed.hash ||
    !PAGE_PATH.test(parsed.pathname)
  ) {
    return null;
  }
  return pages.get(parsed.pathname) || null;
}

function pageResponse(url, method = 'GET') {
  const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' };
  const verb = String(method || 'GET').toUpperCase();
  if (verb !== 'GET' && verb !== 'HEAD') return { status: 405, headers, body: '405' };
  try {
    new URL(url);
  } catch {
    return { status: 400, headers, body: '400' };
  }
  const page = pageRecord(url);
  if (!page) return { status: 404, headers, body: '404' };
  return {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': page.csp,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Permissions-Policy': PREVIEW_PERMISSIONS_POLICY,
    },
    body: verb === 'HEAD' ? '' : page.html,
  };
}

function rememberPage(pathname, html, csp, source) {
  pages.set(pathname, { html, csp, source });
  while (pages.size > 16) pages.delete(pages.keys().next().value);
}

function registerPage(rendered, source) {
  const { CSP, SHELL_CSP } = require('./agent-pages');
  const id = (rendered.csp ? 'living-' : '') + crypto.randomBytes(16).toString('hex');
  rememberPage(`/${id}/index.html`, rendered.shell, SHELL_CSP, source);
  rememberPage(`/${id}/content.html`, rendered.content, rendered.csp ?? CSP);
  return `${PAGE_SCHEME}://${PAGE_HOST}/${id}/index.html`;
}

async function openPage(page, colorScheme) {
  return registerPage(require('./agent-pages').documents(page, colorScheme));
}

async function htmlPreview(filename, scope) {
  const stat = await fs.promises.stat(filename);
  if (!stat.isFile() || !/\.html?$/i.test(filename) || key(await fs.promises.realpath(filename)) !== key(filename))
    throw new Error('El HTML ya no está disponible');
  if (stat.size > 5 * 1024 * 1024) throw new Error('El HTML supera el límite de 5 MiB');
  const identity = fileIdentity(stat);
  const local = localPreviews.get(scope);
  const liveUrl = local && key(local.root) === key(path.dirname(filename))
    ? `${origin}${local.prefix}${encodeURIComponent(path.basename(filename))}` : null;
  return {
    matches(url) {
      if (!url) return false;
      if (url === liveUrl) return true;
      const source = pageRecord(url)?.source;
      return !!source && source.scope === scope && source.filename === filename && source.identity === identity;
    },
    async createUrl() {
      const file = await fs.promises.open(filename, 'r');
      try {
        if (fileIdentity(await file.stat()) !== identity) throw new Error('El HTML cambió antes de abrirse');
        const content = await file.readFile('utf8');
        if (fileIdentity(await file.stat()) !== identity) throw new Error('El HTML cambió durante la lectura');
        const shell = require('./agent-pages').pageShell(path.basename(filename));
        return registerPage({ shell, content }, { scope, filename, identity });
      } finally {
        await file.close();
      }
    },
  };
}

function renderEmbed(page, colorScheme) {
  const { embedded, documents, CSP } = require('./agent-pages');
  if (!page.living_ui) return { content: embedded(page, colorScheme), csp: CSP };
  return documents(page, colorScheme);
}

async function embedPage(page, colorScheme) {
  const id = (page.living_ui ? 'living-' : '') + crypto.randomBytes(16).toString('hex');
  const { content, csp } = renderEmbed(page, colorScheme);
  rememberPage(`/${id}/content.html`, content, csp);
  return `${PAGE_SCHEME}://${PAGE_HOST}/${id}/content.html`;
}

function isPage(url) {
  return String(url).startsWith(`${PAGE_SCHEME}://${PAGE_HOST}/`) && !!pageRecord(url);
}

function releasePage(url) {
  if (!isPage(url)) return;
  const prefix = new URL(url).pathname.replace(/[^/]+$/, '');
  pages.delete(`${prefix}index.html`);
  pages.delete(`${prefix}content.html`);
}

function registerPageScheme() {
  let protocol;
  try {
    protocol = require('electron').protocol;
  } catch {
    console.warn('No se pudo registrar el protocolo de la vista previa.');
    return;
  }
  if (!protocol || typeof protocol.registerSchemesAsPrivileged !== 'function') return;
  // @external(Electron) registerSchemesAsPrivileged solo surte efecto antes del evento ready.
  protocol.registerSchemesAsPrivileged([
    { scheme: PAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

function installPageProtocol(ses) {
  let protocol;
  try {
    protocol = ses ? ses.protocol : require('electron').protocol;
  } catch {
    console.warn('No se pudo iniciar el protocolo de la vista previa.');
    return;
  }
  if (!protocol || typeof protocol.handle !== 'function' || boundPageProtocols.has(protocol)) return;
  protocol.handle(PAGE_SCHEME, (request) => {
    const result = pageResponse(request.url, request.method);
    return new Response(result.body, { status: result.status, headers: result.headers });
  });
  boundPageProtocols.add(protocol);
}

function close() {
  localPreviews.forEach((_preview, scope) => releaseLocalPreview(scope));
  if (server) server.close();
  server = null;
  origin = '';
  pages.clear();
  documents.clear();
}

function originUrl() {
  return origin || '';
}

module.exports = {
  open, owns, releaseLocalPreview, openPage, htmlPreview, embedPage, isPage, releasePage, openDocument, releaseDocument,
  close, originUrl, pageResponse, registerPageScheme, installPageProtocol,
};
