'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const NAME = {
  type: 'string',
  pattern: '^[A-Za-z0-9_-]{1,60}\\.html$',
  description: 'Archivo del artboard, p. ej. Home.html',
};
const LAYER = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,40}$' };
const PARTITION = 'antares-design-capture';
const SCHEME = 'antares-design-capture';
const FONT_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com']);
const MAX_SIDE = 1800;
const KEEP_SHOTS = 12;
const FONT_WAIT_MS = 3_000;
const RENDER_TIMEOUT_MS = 20_000;
const MAX_MEASURE = 20;
const IDLE_CLOSE_MS = 60_000;
const STYLE_PROPS = [
  'display',
  'position',
  'box-sizing',
  'width',
  'height',
  'margin',
  'padding',
  'gap',
  'flex-direction',
  'justify-content',
  'align-items',
  'flex-wrap',
  'grid-template-columns',
  'overflow',
  'background-color',
  'background-image',
  'color',
  'opacity',
  'border',
  'border-radius',
  'box-shadow',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-transform',
  'text-wrap',
  'white-space',
  'z-index',
];

const TOOLS = {
  design_board_screenshot: [
    'Captura un artboard del proyecto de Design tal como lo ve la persona (mismo motor y fuentes que el editor). ' +
      'id recorta a una capa; scale 2 para revisar texto pequeño. Después revisa la imagen con la lista del método ' +
      'y envía tu veredicto como verdict en la siguiente escritura.',
    {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: { name: NAME, id: LAYER, scale: { type: 'integer', enum: [1, 2] } },
    },
  ],
  design_board_measure: [
    'Mide capas de un artboard: caja en píxeles del artboard y estilos calculados de cada id (hasta 20), más ' +
      'content_height, el borde inferior del contenido. Úsalo para fijar el alto del artboard o comprobar alineaciones.',
    {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: {
        name: NAME,
        ids: { type: 'array', maxItems: MAX_MEASURE, items: LAYER },
        styles: { type: 'boolean', description: 'false devuelve solo las cajas' },
      },
    },
  ],
};

let captureSession = null;
let queue = Promise.resolve();
const documents = new Map();
let window = null;
let idleTimer = null;

function isolatedSession() {
  if (captureSession) return captureSession;
  const { session } = require('electron');
  captureSession = session.fromPartition(PARTITION);
  captureSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  captureSession.protocol.handle(SCHEME, (request) => {
    const html = documents.get(request.url);
    return new Response(html ?? '', {
      status: html === undefined ? 404 : 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  });
  captureSession.webRequest.onBeforeRequest((details, done) => {
    if (documents.has(details.url) || /^(data|blob):/i.test(details.url)) return done({});
    try {
      const url = new URL(details.url);
      if (url.protocol === 'https:' && FONT_HOSTS.has(url.hostname)) return done({});
    } catch {}
    return done({ cancel: true });
  });
  return captureSession;
}

function measureScript(ids, withStyles) {
  return `(() => {
    const ids = ${JSON.stringify(ids)};
    const props = ${JSON.stringify(withStyles ? STYLE_PROPS : [])};
    const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
    let bottom = 0;
    for (const el of document.body.querySelectorAll('*')) {
      if (el.matches('style, link, meta')) continue;
      bottom = Math.max(bottom, el.getBoundingClientRect().bottom);
    }
    const layers = ids.map((id) => {
      const el = document.querySelector('[data-id="' + CSS.escape(id) + '"]');
      if (!el) return { id, missing: true };
      const out = { id, tag: el.tagName.toLowerCase(), box: box(el) };
      if (props.length) {
        const cs = getComputedStyle(el);
        out.styles = Object.fromEntries(props.map((p) => [p, cs.getPropertyValue(p)]).filter(([, v]) => v && v !== 'none' && v !== 'normal'));
      }
      return out;
    });
    return { content_height: Math.ceil(bottom), layers };
  })()`;
}

async function captureWindow() {
  clearTimeout(idleTimer);
  if (window && !window.isDestroyed()) return window;
  const { BrowserWindow } = require('electron');
  window = new BrowserWindow({
    show: false,
    width: 800,
    height: 600,
    webPreferences: {
      session: isolatedSession(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false,
      offscreen: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  await window.webContents.loadURL('about:blank');
  window.webContents.debugger.attach('1.3');
  return window;
}

function releaseWindow(broken) {
  if (broken && window && !window.isDestroyed()) window.destroy();
  idleTimer = setTimeout(() => {
    if (window && !window.isDestroyed()) window.destroy();
    window = null;
  }, IDLE_CLOSE_MS);
  idleTimer.unref?.();
}

async function withBoard(board, work) {
  const url = `${SCHEME}:board/${randomUUID()}`;
  documents.set(url, board.html);
  let timer = null;
  let broken = true;
  try {
    const run = async () => {
      const contents = (await captureWindow()).webContents;
      const send = (method, params = {}) => contents.debugger.sendCommand(method, params);
      await send('Emulation.setDeviceMetricsOverride', {
        width: board.w,
        height: board.h,
        deviceScaleFactor: board.scale || 1,
        mobile: false,
      });
      await contents.loadURL(url);
      await send('Runtime.evaluate', {
        expression: `Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, ${FONT_WAIT_MS}))]).then(() => true)`,
        awaitPromise: true,
      });
      return work(send);
    };
    const result = await Promise.race([
      run(),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Tiempo agotado renderizando el artboard')), RENDER_TIMEOUT_MS);
      }),
    ]);
    broken = false;
    return result;
  } finally {
    clearTimeout(timer);
    documents.delete(url);
    releaseWindow(broken);
  }
}

async function evaluate(send, expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true });
  if (result.exceptionDetails) throw new Error('No se pudo medir el artboard');
  return result.result.value;
}

async function screenshot(board, params, dir) {
  const scale = params.scale === 2 ? 2 : 1;
  return withBoard({ ...board, scale }, async (send) => {
    let clip = { x: 0, y: 0, width: board.w, height: board.h };
    if (params.id) {
      const measured = await evaluate(send, measureScript([params.id], false));
      const layer = measured.layers[0];
      if (!layer || layer.missing) throw new Error(`No existe la capa ${params.id}; léela con design_layers_read`);
      const { x, y, w, h } = layer.box;
      const left = Math.max(0, x);
      const top = Math.max(0, y);
      clip = {
        x: left,
        y: top,
        width: Math.max(1, Math.min(board.w, x + w) - left),
        height: Math.max(1, Math.min(board.h, y + h) - top),
      };
    }
    const shot = await send('Page.captureScreenshot', {
      format: 'png',
      clip: { ...clip, scale: 1 },
      captureBeyondViewport: true,
    });
    const { nativeImage } = require('electron');
    let image = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'));
    const size = image.getSize();
    const ratio = Math.min(1, MAX_SIDE / Math.max(size.width, size.height));
    if (ratio < 1)
      image = image.resize({
        width: Math.round(size.width * ratio),
        height: Math.round(size.height * ratio),
        quality: 'good',
      });
    await fs.promises.mkdir(dir, { recursive: true });
    const target = path.join(dir, `design-${Date.now()}.jpg`);
    await fs.promises.writeFile(target, image.toJPEG(82));
    const old = (await fs.promises.readdir(dir))
      .filter((name) => /^design-\d+\.jpg$/.test(name))
      .sort()
      .slice(0, -KEEP_SHOTS);
    await Promise.all(old.map((name) => fs.promises.rm(path.join(dir, name), { force: true })));
    const final = image.getSize();
    return {
      name: board.name,
      revision: board.revision,
      ...(params.id ? { id: params.id, box: clip } : {}),
      width: final.width,
      height: final.height,
      scale,
      image: { path: target, mime: 'image/jpeg' },
      review: board.review,
    };
  });
}

async function measure(board, params) {
  const ids = Array.isArray(params.ids) ? params.ids.slice(0, MAX_MEASURE).map(String) : [];
  return withBoard(board, async (send) => {
    const measured = await evaluate(send, measureScript(ids, params.styles !== false));
    return { name: board.name, revision: board.revision, w: board.w, h: board.h, ...measured };
  });
}

const FIT_TOOLS = new Set(['design_board_write', 'design_board_edit', 'design_layers_edit']);
const FIT_SLACK_PX = 160;

function fitWarning({ content_height: content, h }) {
  if (content > h + 1)
    return (
      `El contenido mide ${content} px y el artboard ${h}: se recortan ${content - h} px. Si la página crece, ` +
      `fija h=${content} con design_board_write; si el tamaño es fijo, reduce el contenido.`
    );
  if (h - content > FIT_SLACK_PX)
    return `El contenido termina en ${content} px y el artboard mide ${h}: sobran ${h - content} px vacíos. Fija h=${content} si no son intencionados.`;
  return '';
}

async function fit(sessionId, name) {
  const { content_height, h } = await run('design_board_measure', { name, styles: false }, { sessionId });
  const warning = fitWarning({ content_height, h });
  return { content_height, h, ...(warning ? { warning } : {}) };
}

function run(name, params, { sessionId, dir }) {
  const job = queue.then(async () => {
    const { _callBackend } = require('./ipc-router');
    const board = await _callBackend('agent_internal_design_board', {
      session_id: sessionId,
      name: String(params.name || ''),
      review: name === 'design_board_screenshot',
    });
    return name === 'design_board_screenshot' ? screenshot(board, params, dir) : measure(board, params);
  });
  queue = job.catch(() => {});
  return job;
}

function capture(board, params, dir) {
  const job = queue.then(() => screenshot(board, { scale: params.scale }, dir));
  queue = job.catch(() => {});
  return job;
}

const PROJECT_TOOLS = [
  'design_project_read',
  'design_board_write',
  'design_board_edit',
  'design_board_delete',
  'design_notes_write',
  'design_layers_read',
  'design_layers_edit',
  ...Object.keys(TOOLS),
];

const WEB_OPEN_REFUSAL =
  'Esta conversación es un proyecto de Design: el diseño se dibuja en su lienzo con design_board_write y se revisa ' +
  'con design_board_screenshot o design_board_measure, no como archivo local en el navegador';

function projectNote(title) {
  if (!title) return '';
  return (
    `Esta conversación es el proyecto de Design «${title}», con su lienzo abierto junto al chat. ` +
    'Todo lo visual que te pidan (landings, páginas, pantallas, pósteres, diapositivas) se dibuja en ese lienzo con ' +
    'design_project_read (guide=true antes del primer artboard), design_board_write y design_layers_edit, y se revisa ' +
    'con design_board_screenshot. No entregues el diseño como archivo HTML con fs_write ni lo abras con web_open o page_create.'
  );
}

async function projectOf(sessionId) {
  try {
    const { context } = await require('./ipc-router')._callBackend('agent_internal_artifacts', {
      session_id: sessionId,
    });
    return context?.design_project || null;
  } catch {
    return null;
  }
}

function missingImageNote(spec, isError, image) {
  if (spec.name !== 'design_board_screenshot' || isError || image) return '';
  return (
    'No recibes la imagen de esta captura (el modelo no admite imágenes). Revisa con design_board_measure ' +
    '(cajas y estilos de las capas) y design_layers_read, y basa el verdict en esas medidas.'
  );
}

async function withFit(spec, args, sessionId, settled) {
  const { parsed, isError } = settled;
  if (isError || !parsed || !FIT_TOOLS.has(spec.name) || typeof args?.name !== 'string') return settled;
  try {
    const fitted = { ...parsed, fit: await fit(sessionId, args.name) };
    return { ...settled, parsed: fitted, text: JSON.stringify(fitted) };
  } catch {
    return settled;
  }
}

module.exports = {
  TOOLS,
  FIT_TOOLS,
  PROJECT_TOOLS,
  WEB_OPEN_REFUSAL,
  run,
  capture,
  fit,
  fitWarning,
  measureScript,
  projectNote,
  projectOf,
  missingImageNote,
  withFit,
};
