'use strict';

const { createHash } = require('node:crypto');

const isPage = (frame) => /^antares-page:\/\/frame\/living-[a-f0-9]{32}\/content\.html/.test(frame?.url);

function preventNavigation(contents) {
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && (isPage(event.frame) || isPage(event.initiator))) event.preventDefault();
  });
}

function protect(contents) {
  preventNavigation(contents);
  const denyDownload = (event, item, source) => {
    if (
      source === contents &&
      contents.mainFrame.frames.some(isPage) &&
      /^(?:blob:null|data:|antares-page:)/i.test(item.getURL())
    )
      event.preventDefault();
  };
  const session = contents.session;
  session.on('will-download', denyDownload);
  contents.once('destroyed', () => session.removeListener('will-download', denyDownload));
}

const lock = `
window.navigation?.addEventListener('navigate', event => event.preventDefault(), true);
for (const name of ['RTCPeerConnection','webkitRTCPeerConnection','RTCIceGatherer','showOpenFilePicker','showSaveFilePicker','showDirectoryPicker']) {
  Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false });
}
document.addEventListener('click', event => {
  if (event.target.closest?.('a, input[type=file]')) event.preventDefault();
}, true);
const showPicker = HTMLInputElement.prototype.showPicker;
HTMLInputElement.prototype.showPicker = function() {
  if (this.type !== 'file') return showPicker.call(this);
};
document.addEventListener('drop', event => { event.preventDefault(); event.stopImmediatePropagation(); }, true);
const fail = () => {
  parent.postMessage({type:'living-error'}, '*');
  const error = document.createElement('p');
  error.role = 'alert';
  error.textContent = 'No se pudo ejecutar la tarjeta interactiva.';
  document.body.replaceChildren(error);
};
window.addEventListener('error', fail);
window.addEventListener('unhandledrejection', fail);
`;

const runtime = `
if (!window.AntaresPageCharts) throw new Error('Pele no está disponible');
function latestSender() {
  let pending, timer, last = -Infinity;
  function flush() {
    timer = undefined;
    last = performance.now();
    parent.postMessage(pending, '*');
    pending = undefined;
  }
  return data => {
    pending = data;
    if (timer !== undefined) return;
    const delay = 20 - (performance.now() - last);
    if (delay <= 0) flush();
    else timer = setTimeout(flush, delay);
  };
}
const sendState = latestSender();
const sendHeight = latestSender();
let state = initial;
window.AntaresPage = Object.freeze({
  ...context, ...window.AntaresPageCharts,
  get state() { return state; },
  setState(value) {
    const json = JSON.stringify(value);
    if (!json || !json.startsWith('{') || new TextEncoder().encode(json).length > 16384) {
      sendState({type:'living-invalid'});
      return;
    }
    state = JSON.parse(json);
    sendState({type:'living-state', json});
  },
});
const names = ['--page-text', '--page-muted', '--page-line', '--page-field', '--page-accent', '--page-background'];
let pendingTheme;
window.addEventListener('message', ({source, data}) => {
  if (source !== parent || data?.type !== 'antares-page-theme') return;
  if (!['light','dark'].includes(data.colorScheme) || !data.vars || typeof data.vars !== 'object'
      || Object.keys(data).length !== 3 || Object.keys(data.vars).length !== names.length) return;
  if (!names.every(name => typeof data.vars[name] === 'string' && /^[#a-z0-9(),.%\\s-]{0,80}$/i.test(data.vars[name]))) return;
  cancelAnimationFrame(pendingTheme);
  pendingTheme = requestAnimationFrame(() => {
    document.documentElement.style.colorScheme = data.colorScheme;
    for (const name of names) document.documentElement.style.setProperty(name, data.vars[name]);
  });
});
await run();
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat) return;
  if (document.querySelector('select:open, input:open, :popover-open, :modal')) return;
  parent.postMessage({ type: 'living-escape' }, '*');
});
const report = () => sendHeight({ type: 'antares-page-height', height: document.body.getBoundingClientRect().height });
new ResizeObserver(report).observe(document.body);
report();
`;

const cardStyles = `
html { overflow: auto; background: var(--page-background); scrollbar-width: thin; }
body { padding: 4px; overflow-wrap: anywhere; }
.page-filters { grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr)); }
label:where(:has(> input:is([type=checkbox], [type=radio]))) {
  display: flex; align-items: center; gap: 8px; min-height: 32px; cursor: pointer;
}
input:where([type=checkbox], [type=radio]) { flex: none; width: 16px; height: 16px; margin: 0; }
input:where([type=range]) { min-width: 0; min-height: 34px; margin: 0; }
input:where([type=range], [type=checkbox], [type=radio]):enabled { cursor: pointer; }
`;

function render({ html, title, appearance, styles, engine, context, state, script }) {
  const start = `(async (context,initial,run) => {${runtime}})(JSON.parse(${context}),JSON.parse(${state}),async () => {
"use strict";
${script}
}).catch(fail);`;
  const sources = [lock, engine, start].map(
    (source) => `'sha256-${createHash('sha256').update(source.replace(/\r\n?/g, '\n')).digest('base64')}'`,
  );
  const csp =
    `default-src 'none'; connect-src 'none'; script-src ${sources.join(' ')}; ` +
    "style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; sandbox allow-scripts";
  const content =
    `<!doctype html><html lang="es"${appearance}><head><meta charset="utf-8"><title>${title}</title>` +
    `<style>${styles}${cardStyles}</style>` +
    `<script>${lock}</script></head><body>${html}<script>${engine}</script><script>${start}</script></body></html>`;
  return { content, csp };
}

module.exports = { render, protect, preventNavigation };
