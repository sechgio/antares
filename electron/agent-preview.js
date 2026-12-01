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
let token = '';
let root = '';
let fileRoot = '';
let watcher = null;
let reloadTimer = null;
let onChange = null;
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
  const prefix = `/${token}/`;
  if (!root || !pathname.startsWith(prefix)) return deny(404);
  let rel;
  try {
    rel = decodeURIComponent(pathname.slice(prefix.length));
  } catch {
    return deny(400);
  }
  if (rel.includes('\0')) return deny(400);
  const dir = root;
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
    () => pathname.startsWith(`/${token}/`));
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

function stopWatching() {
  clearTimeout(reloadTimer);
  reloadTimer = null;
  if (watcher) {
    try {
      watcher.close();
    } catch {}
  }
  watcher = null;
}

function watch(dir) {
  stopWatching();
  try {
    watcher = fs.watch(dir, { recursive: true }, () => {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        reloadTimer = null;
        if (onChange) onChange();
      }, RELOAD_DEBOUNCE_MS);
    });
    watcher.on('error', stopWatching);
  } catch {
    watcher = null;
  }
}

function setRoot(dir) {
  if (root && key(root) === key(dir)) return;
  token = crypto.randomBytes(16).toString('hex');
  root = dir;
  fileRoot = '';
  watch(dir);
}

async function open(file, { onReload } = {}) {
  const dir = path.dirname(file);
  onChange = onReload || null;
  try {
    await listen();
  } catch {
    if (!fileRoot || key(fileRoot) !== key(dir)) {
      root = '';
      fileRoot = dir;
      watch(dir);
    }
    return { url: pathToFileURL(file).href, root: dir, server: false };
  }
  setRoot(dir);
  const rel = path.relative(dir, file).split(path.sep).map(encodeURIComponent).join('/');
  return { url: `${origin}/${token}/${rel}`, root: dir, server: true };
}

function ownsHttp(parsed, includeDocuments) {
  return !!server && parsed.origin === origin &&
    ((includeDocuments && documents.has(parsed.pathname)) ||
      (!!root && parsed.pathname.startsWith(`/${token}/`)));
}

function owns(url, includeDocuments = true) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'file:') {
    if (!fileRoot) return false;
    try {
      return inside(fileURLToPath(parsed), fileRoot);
    } catch {
      return false;
    }
  }
  return isPage(url) || ownsHttp(parsed, includeDocuments);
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
const PAGE_PATH = /^\/[0-9a-f]{32}\/(index|content)\.html$/;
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

function rememberPage(pathname, html, csp) {
  pages.set(pathname, { html, csp });
  while (pages.size > 16) pages.delete(pages.keys().next().value);
}

async function openPage(page, colorScheme) {
  const { documents, CSP, SHELL_CSP } = require('./agent-pages');
  const rendered = documents(page, colorScheme);
  const id = crypto.randomBytes(16).toString('hex');
  rememberPage(`/${id}/index.html`, rendered.shell, SHELL_CSP);
  rememberPage(`/${id}/content.html`, rendered.content, CSP);
  return `${PAGE_SCHEME}://${PAGE_HOST}/${id}/index.html`;
}

async function embedPage(page, colorScheme) {
  const { embedded, CSP } = require('./agent-pages');
  const id = crypto.randomBytes(16).toString('hex');
  rememberPage(`/${id}/content.html`, embedded(page, colorScheme), CSP);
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
    return;
  }
  if (!protocol || typeof protocol.registerSchemesAsPrivileged !== 'function') return;
  // registerSchemesAsPrivileged only takes effect before Electron's ready event.
  protocol.registerSchemesAsPrivileged([
    { scheme: PAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

function installPageProtocol(ses) {
  let protocol;
  try {
    protocol = ses ? ses.protocol : require('electron').protocol;
  } catch {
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
  stopWatching();
  if (server) server.close();
  server = null;
  origin = '';
  token = '';
  root = '';
  fileRoot = '';
  onChange = null;
  pages.clear();
  documents.clear();
}

function originUrl() {
  return origin || '';
}

module.exports = {
  open, owns, openPage, embedPage, isPage, releasePage, openDocument, releaseDocument,
  close, originUrl, pageResponse, registerPageScheme, installPageProtocol,
};
