'use strict';

const ORIGIN = 'https://antares-confirmation.invalid';
const active = new WeakSet();
const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => escapes[character]);

function skillInstructions(body) {
  let fence;
  return escapeHtml(body)
    .split(/\r?\n/)
    .map((line) => {
      const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
      if (marker && !fence) fence = marker;
      else if (fence && marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
      return fence ? line : line.replace(/^#{1,6}\s+(.+)$/, '<strong>$1</strong>');
    })
    .join('\n');
}

function skillContents(review) {
  const files = (review.files ?? []).map((file) => {
    const lines =
      file.preview &&
      file.preview.split('\n').map((line) => {
        const kind = line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : '';
        return `<span class="${kind}">${escapeHtml(line)}</span>`;
      });
    return `<h2>${escapeHtml(file.path)}</h2>${
      lines ? `<pre>${lines.join('\n')}</pre>` : '<p>Cambio en un archivo que no es texto legible.</p>'
    }
      ${file.truncated ? '<p class="warning">Diff truncado. Revisa el archivo completo antes de aprobar.</p>' : ''}`;
  });
  return `<div class="content" role="region" aria-label="Contenido de la habilidad" tabindex="0" autofocus>
    ${review.location ? `<p class="location">${escapeHtml(review.location)}</p>` : ''}
    ${(review.warnings ?? []).map((warning) => `<p class="warning">${escapeHtml(warning)}</p>`).join('')}
    ${review.body ? `<pre class="instructions">${skillInstructions(review.body)}</pre>` : ''}
    ${files.join('') || '<p>No hay diff textual disponible para esta revisión.</p>'}
  </div>`;
}

function page({ message, detail, buttons, cancelId, centered, review }, dark) {
  return `<!doctype html><html lang="es" style="color-scheme:${dark ? 'dark' : 'light'}">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action ${ORIGIN}">
<title>Revisar acción</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; border-top: 1px solid color-mix(in srgb, CanvasText 22%, Canvas);
    background: Canvas; color: CanvasText; font: 14px/1.4 system-ui, sans-serif; }
  section { margin: auto; padding: 12px 20px; max-width: 1120px; height: calc(100vh - 1px);
    display: flex; align-items: center; gap: 12px; overflow: auto; }
  div { flex: 1; min-width: 0; max-height: 100%; overflow: auto; overflow-wrap: anywhere; }
  h1 { font-size: 15px; margin: 0; }
  p { margin: 5px 0 0; white-space: pre-wrap; unicode-bidi: plaintext; }
  form { display: flex; gap: 8px; justify-content: end; flex-wrap: wrap; }
  button { padding: 6px 12px; border: 1px solid ButtonBorder; border-radius: 7px;
    color: CanvasText; background: Canvas; font: inherit; cursor: pointer; }
  :focus-visible { outline: 2px solid Highlight; outline-offset: -2px; }
  button:last-child { background: CanvasText; color: Canvas; }
  @media (max-width: 760px) {
    section { flex-direction: column; align-items: stretch; gap: 6px; padding: 8px 12px; }
    div { min-height: 48px; }
  }
  body.centered { display: grid; height: 100vh; padding: 16px; border: none; background: rgb(0 0 0 / 30%); }
  .centered section { width: min(100%, 28rem); height: auto; max-height: calc(100vh - 32px);
    flex-direction: column; align-items: stretch; gap: 20px; padding: 22px;
    background: Canvas; border: 1px solid color-mix(in srgb, CanvasText 12%, Canvas);
    border-radius: 12px; box-shadow: 0 10px 40px rgb(0 0 0 / 12%); }
  .centered h1 { font-size: 17px; font-weight: 600; }
  .centered p { color: color-mix(in srgb, CanvasText 72%, Canvas); line-height: 1.55; }
  .centered button { padding: 8px 18px; font-weight: 500; border-color: color-mix(in srgb, CanvasText 14%, Canvas); }
  .centered section.skill { width: min(100%, 44rem); min-width: 0; gap: 16px; padding: clamp(16px, 3vw, 24px); }
  .skill header { overflow-wrap: anywhere; }
  .skill .content { flex: 0 1 auto; min-height: 0; max-height: 55vh; scrollbar-width: thin; overscroll-behavior: contain; }
  .skill .content:focus-visible { outline-offset: 2px; }
  .skill h2, .skill pre { margin: 16px 0 0; font: 13px/1.55 Consolas, monospace; }
  .skill h2 { font-weight: 600; }
  .skill pre { white-space: pre-wrap; padding: 12px; border-radius: 10px; background: color-mix(in srgb, CanvasText 6%, Canvas); }
  .skill h2 + pre { margin-top: 6px; }
  .skill .instructions { font: inherit; font-size: 15px; line-height: 1.6; padding: 16px; }
  .skill .location { margin-top: 0; font-size: 13px; }
  .skill .warning { color: light-dark(#935200, #fac766); }
  .skill .added { background: color-mix(in srgb, #16a34a 15%, transparent); }
  .skill .removed { background: color-mix(in srgb, #ef4444 16%, transparent); }
  .skill :first-child { margin-top: 0; }
  @media (prefers-reduced-motion: no-preference) and (pointer: fine) {
    .centered button { transition: transform 120ms cubic-bezier(.23, 1, .32, 1); }
    .centered button:active:not(:focus-visible) { transform: scale(.97); }
  }
</style>
<body class="${centered ? 'centered' : ''}">
<section class="${review ? 'skill' : ''}" ${centered ? 'role="alertdialog" aria-modal="true"' : ''} aria-labelledby="action">
${review ? '<header>' : '<div tabindex="0">'}
<h1 id="action">${escapeHtml(message)}</h1><p>${escapeHtml(detail)}</p>
${review ? '</header>' + skillContents(review) : '</div>'}
<form method="post">
<button formaction="${ORIGIN}/cancel" ${review ? '' : 'autofocus'}>${escapeHtml(buttons[cancelId])}</button>
<button formaction="${ORIGIN}/accept">${escapeHtml(buttons[1 - cancelId])}</button>
</form></section></html>`;
}

async function confirmInApp(win, options) {
  if (!win || win.isDestroyed()) throw new Error('La confirmación requiere una ventana de Antares');
  if (active.has(win)) throw new Error('Hay otra acción pendiente de confirmación en Antares');
  const { WebContentsView } = require('electron');
  const view = new WebContentsView({
    webPreferences: {
      partition: 'antares-confirmation',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      devTools: false,
      webviewTag: false,
    },
  });
  active.add(win);
  const host = win.webContents;
  const contents = view.webContents;
  const { cancelId, centered } = options;
  let css;
  let readyAt = Infinity;
  let done = false;
  const result = Promise.withResolvers();
  function finish(response = cancelId) {
    done = true;
    result.resolve({ response });
  }
  const cancel = () => finish();
  function navigation(event) {
    if (event.isMainFrame) cancel();
  }
  function place() {
    const [width, height] = win.getContentSize();
    const bar = centered ? height : Math.round(Math.min(height / 4, 168 * host.getZoomFactor()));
    view.setBounds({ x: 0, y: height - bar, width, height: bar });
    readyAt = Date.now() + 250;
  }
  function handleEscape(event, input) {
    if (input.type === 'keyDown' && input.key === 'Escape') {
      event.preventDefault();
      cancel();
    }
  }
  try {
    win.once('closed', cancel);
    host.on('did-start-navigation', navigation);
    host.once('render-process-gone', cancel);
    host.on('before-input-event', handleEscape);
    contents.on('before-input-event', handleEscape);
    contents.once('render-process-gone', cancel);
    contents.once('destroyed', cancel);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.on('will-navigate', (event) => {
      event.preventDefault();
      if (done || !view.getVisible() || !win.isFocused() || !contents.isFocused()) return;
      if (event.url === ORIGIN + '/cancel') cancel();
      if (event.url === ORIGIN + '/accept' && Date.now() >= readyAt) finish(1 - cancelId);
    });
    view.setVisible(false);
    if (centered) view.setBackgroundColor('#00000000');
    win.contentView.addChildView(view);
    const [dark] = await host.executeJavaScriptInIsolatedWorld(1004, [
      { code: "[document.documentElement.dataset.theme === 'dark']" },
    ]);
    await contents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page(options, dark)));
    if (done) return await result.promise;
    if (!centered)
      css = await host.insertCSS(`
      [data-app-shell] { height: calc(100dvh - min(25dvh, 168px)) !important }
      .app-dialog-overlay { bottom: min(25dvh, 168px) !important }
    `);
    if (done) return await result.promise;
    win.on('resize', place);
    place();
    view.setVisible(true);
    if (win.isFocused()) contents.focus();
    return await result.promise;
  } finally {
    win.removeListener('closed', cancel);
    win.removeListener('resize', place);
    host.removeListener('did-start-navigation', navigation);
    host.removeListener('render-process-gone', cancel);
    host.removeListener('before-input-event', handleEscape);
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
    if (!contents.isDestroyed()) contents.close();
    active.delete(win);
    if (css && !host.isDestroyed()) await host.removeInsertedCSS(css);
  }
}

module.exports = { confirmInApp };
