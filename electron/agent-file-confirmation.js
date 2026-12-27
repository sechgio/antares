'use strict';

const APPROVE = 'https://agent-file-confirmation.invalid/approve';
const CANCEL = 'https://agent-file-confirmation.invalid/cancel';
const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (value) => value.replace(/[&<>"']/g, (character) => escapes[character]);

function confirmationPage({ message, detail, buttons }, theme) {
  return `<!doctype html>
<html lang="es" style="color-scheme:${theme}">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action https://agent-file-confirmation.invalid">
<title>Aprobar acción del agente</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 22px; height: 100vh; display: flex; flex-direction: column; gap: 14px;
    background: Canvas; color: CanvasText; font: 14px/1.5 system-ui, sans-serif; }
  h1 { margin: 0; font-size: 18px; line-height: 1.3; }
  p { margin: 0; flex: 1; min-height: 0; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
  form { margin: 0; display: flex; justify-content: end; flex-wrap: wrap; gap: 8px; }
  button { padding: 7px 14px; border: 1px solid ButtonBorder; border-radius: 8px;
    background: ButtonFace; color: ButtonText; font: inherit; cursor: pointer; }
  button:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
  button:last-child { background: CanvasText; color: Canvas; }
</style>
<h1>${escapeHtml(message)}</h1>
<p tabindex="0">${escapeHtml(detail)}</p>
<form method="post">
  <button formaction="${CANCEL}" autofocus>${escapeHtml(buttons[1])}</button>
  <button formaction="${APPROVE}">${escapeHtml(buttons[0])}</button>
</form>
</html>`;
}

async function confirmAgentFile(win, approvalId, options) {
  if (!win || win.isDestroyed()) throw new Error('La confirmación de archivos requiere una ventana abierta');

  const { BrowserWindow } = require('electron');
  const selectorId = JSON.stringify(`agent-approval-${approvalId}`);
  const [layout] = await win.webContents.executeJavaScriptInIsolatedWorld(1004, [
    {
      code: `(() => {
      const row = document.getElementById(${selectorId});
      const rect = row?.getBoundingClientRect();
      return [{ left: rect?.left, width: rect?.width, dark: document.documentElement.dataset.theme === 'dark' }];
    })()`,
    },
  ]);
  if (win.isDestroyed()) throw new Error('La ventana se cerró antes de la confirmación');

  const zoom = win.webContents.getZoomFactor();
  const parent = win.getContentBounds();
  const available = Math.max(1, parent.width - 32);
  const measured = Number.isFinite(layout.width) && layout.width > 0 && Number.isFinite(layout.left);
  const width = Math.min(available, Math.max(1, Math.round((measured ? layout.width : 832) * zoom)));
  const offset = measured ? Math.round(layout.left * zoom) : Math.round((parent.width - width) / 2);
  const height = Math.min(parent.height, 272);
  const bounds = {
    width,
    height,
    x: parent.x + Math.max(0, Math.min(offset, parent.width - width)),
    y: parent.y + Math.round((parent.height - height) / 2),
  };

  const modal = new BrowserWindow({
    parent: win,
    modal: true,
    show: false,
    ...bounds,
    useContentSize: true,
    title: options.title,
    autoHideMenuBar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    backgroundColor: layout.dark ? '#171717' : '#ffffff',
    webPreferences: {
      partition: 'agent-file-confirmation',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      devTools: false,
    },
  });
  modal.removeMenu();
  const contents = modal.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));

  return new Promise((resolve, reject) => {
    let confirmed = false;
    modal.once('closed', () => resolve({ response: confirmed ? 0 : 1 }));
    contents.on('will-navigate', (event) => {
      event.preventDefault();
      const { url } = event;
      if (!modal.isVisible() || !modal.isFocused() || (url !== APPROVE && url !== CANCEL)) return;
      confirmed = url === APPROVE;
      modal.close();
    });
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.key !== 'Escape') return;
      event.preventDefault();
      modal.close();
    });
    contents.once('render-process-gone', () => {
      reject(new Error('Se interrumpió la ventana de confirmación'));
      if (!modal.isDestroyed()) modal.destroy();
    });
    const page = confirmationPage(options, layout.dark ? 'dark' : 'light');
    contents
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`)
      .then(() => {
        if (modal.isDestroyed()) return;
        modal.setContentBounds(bounds);
        modal.show();
      })
      .catch((error) => {
        reject(error);
        if (!modal.isDestroyed()) modal.destroy();
      });
  });
}

module.exports = { confirmAgentFile };
