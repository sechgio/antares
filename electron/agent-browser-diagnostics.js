'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { redactText } = require('./app-log');
const { redactUrlSecrets } = require('./agent-browser-url');
const { ensureDebugger, fit } = require('./agent-browser-page');

const HEALTH_KEEP = 5;

const SHOT_WIDTH = 1280;
const KEEP_SCREENS = 12;
const CONSOLE_KEEP = 200;
const NET_KEEP = 300;

const diagnostics = new WeakMap();

function recordNet(netLog, id, entry) {
  netLog.set(id, entry);
  if (netLog.size > NET_KEEP) netLog.delete(netLog.keys().next().value);
}

function noteNetwork(log, method, params = {}) {
  const { netLog } = log;
  if (method === 'Network.requestWillBeSent') {
    const request = params.request || {};
    recordNet(netLog, params.requestId, {
      method: request.method || '',
      url: String(request.url || ''),
      type: params.type || '',
      status: null,
      seq: ++log.netSeq,
    });
  } else if (method === 'Network.responseReceived') {
    const existing = netLog.get(params.requestId);
    const response = params.response || {};
    const entry = existing || {
      method: '',
      url: String(response.url || ''),
      type: params.type || '',
      status: null,
      seq: ++log.netSeq,
    };
    entry.status = response.status ?? entry.status;
    if (!existing) recordNet(netLog, params.requestId, entry);
  } else if (method === 'Network.loadingFailed') {
    const entry = netLog.get(params.requestId);
    if (entry) entry.error = params.errorText || 'cancelada';
  }
}

function pageReported(mark) {
  const errors = mark.log.consoleLog
    .filter((entry) => entry.seq > mark.console && entry.level === 'error')
    .slice(-HEALTH_KEEP)
    .map((entry) => redactText(entry.text.slice(0, 200)));
  const failed = [...mark.log.netLog.values()]
    .filter(
      (entry) =>
        entry.seq > mark.net && ((entry.status ?? 0) >= 400 || (entry.error && !/ERR_ABORTED/.test(entry.error))),
    )
    .slice(-HEALTH_KEEP)
    .map(
      (entry) =>
        `${entry.error ? 'falló' : entry.status} ${entry.method || '·'} ${redactUrlSecrets(entry.url).slice(0, 160)}${entry.error ? ` (${entry.error})` : ''}`,
    );
  if (!errors.length && !failed.length) return {};
  return {
    page_reported: {
      ...(errors.length ? { console_errors: errors } : {}),
      ...(failed.length ? { failed_requests: failed } : {}),
    },
  };
}

async function screenshot(contents, dir, fullPage = false) {
  if (!dir) throw new Error('Las capturas requieren una conversación');
  let image;
  if (fullPage) {
    await ensureDebugger(contents);
    const shot = await contents.debugger.sendCommand('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 70,
      captureBeyondViewport: true,
    });
    image = require('electron').nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'));
  } else {
    image = await contents.capturePage();
  }
  const { width } = image.getSize();
  if (width > SHOT_WIDTH) image = image.resize({ width: SHOT_WIDTH, quality: 'good' });
  await fs.promises.mkdir(dir, { recursive: true });
  const target = path.join(dir, `web-${Date.now()}.jpg`);
  await fs.promises.writeFile(target, image.toJPEG(70));
  const old = (await fs.promises.readdir(dir))
    .filter((name) => name.startsWith('web-'))
    .sort()
    .slice(0, -KEEP_SCREENS);
  await Promise.all(old.map((name) => fs.promises.rm(path.join(dir, name), { force: true })));
  const size = image.getSize();
  return {
    url: redactUrlSecrets(contents.getURL()),
    title: contents.getTitle(),
    width: size.width,
    height: size.height,
    image: { path: target, mime: 'image/jpeg' },
  };
}

function observeDiagnostics(contents) {
  const log = { consoleLog: [], netLog: new Map(), consoleSeq: 0, netSeq: 0 };
  diagnostics.set(contents, log);
  const { consoleLog } = log;
  contents.on('console-message', ({ level, message }) => {
    consoleLog.push({ level: String(level || 'info'), text: String(message || ''), seq: ++log.consoleSeq });
    if (consoleLog.length > CONSOLE_KEEP) consoleLog.shift();
  });
  contents.debugger.on('message', (_event, method, params) => noteNetwork(log, method, params));
  ensureDebugger(contents).catch(() => console.warn('No se pudo iniciar el diagnóstico del navegador.'));
}

function diagnosticMark(contents) {
  const log = diagnostics.get(contents);
  return { console: log.consoleSeq, net: log.netSeq, log };
}

function consoleResult(contents) {
  return fit({
    url: redactUrlSecrets(contents.getURL()),
    messages: diagnostics.get(contents).consoleLog.map((item) => `[${item.level}] ${redactText(item.text)}`),
  });
}

async function networkResult(contents) {
  await ensureDebugger(contents);
  return fit({
    url: redactUrlSecrets(contents.getURL()),
    requests: [...diagnostics.get(contents).netLog.values()].map(
      (item) =>
        `${item.status ?? '·'} ${item.method || '·'}${item.type ? ` ${item.type}` : ''} ${redactUrlSecrets(item.url)}${item.error ? ` (falló: ${item.error})` : ''}`,
    ),
  });
}

module.exports = {
  observeDiagnostics,
  diagnosticMark,
  consoleResult,
  networkResult,
  pageReported,
  screenshot,
};
