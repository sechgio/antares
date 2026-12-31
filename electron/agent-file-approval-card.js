'use strict';

const copy = require('../shared/agent-approval-copy.json');
const FORM_ORIGIN = 'https://antares-file-approval.invalid';
const ACTIONS = new Map([
  [`${FORM_ORIGIN}/once`, 'once'],
  [`${FORM_ORIGIN}/temporary`, 'temporary'],
  [`${FORM_ORIGIN}/files`, 'files'],
  [`${FORM_ORIGIN}/deny`, 'deny'],
]);
const FILE_METHODS = new Set(['fs_write', 'fs_edit']);
const STABLE_LAYOUT_MS = 250;
const FORM_PARTITION = 'agent-file-approval-card';
let active = null;

function escapeHtml(value) {
  const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value).replace(/[&<>"']/g, (character) => escapes[character]);
}

function approvalPage(approval, dark) {
  const risk = copy.risk[approval.risk] ? 'Riesgo ' + copy.risk[approval.risk] : copy.unknownRisk;
  const scope = !approval.manual_only && !approval.reviewReason && approval.temporary_scope;
  const editing = approval.method === 'fs_edit';
  const file = approval.resources?.[0]?.path || approval.params.path;
  const payload = editing
    ? approval.params.edits || [
        {
          old: approval.params.old,
          new: approval.params.new,
          replace_all: approval.params.replace_all === true,
        },
      ]
    : approval.params.content;
  const changes = Array.isArray(payload)
    ? payload.map(item => 'Antes\n' + item.old + '\n\nDespués' + (item.replace_all ? ' (todas las coincidencias)' : '') + '\n' + item.new).join('\n\n')
    : payload;
  return `<!doctype html><html lang="es" style="color-scheme:${dark ? 'dark' : 'light'}">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action ${FORM_ORIGIN}">
<title>Aprobar escritura de archivo</title>
<style>
* { box-sizing: border-box; }
body { margin: 0; padding: 12px; height: 100vh; display: flex; }
article { overflow: auto; display: flex; flex-direction: column; gap: 6px; min-width: 0; flex: 1; padding: 12px;
  background: Canvas; color: CanvasText; border: 1px solid color-mix(in srgb, CanvasText 20%, Canvas);
  border-radius: 12px; font: 13px/1.4 system-ui, sans-serif; }
h1, p, pre { margin: 0; }
h1 { font-size: 15px; }
p { color: color-mix(in srgb, CanvasText 78%, Canvas); }
pre { min-height: 62px; flex: 1; overflow: auto; padding: 7px; border-radius: 5px;
  background: color-mix(in srgb, CanvasText 6%, Canvas); white-space: pre-wrap; overflow-wrap: anywhere; }
form { display: flex; justify-content: flex-end; gap: 6px; flex-wrap: wrap; }
button { font: inherit; border: 1px solid color-mix(in srgb, CanvasText 22%, Canvas); border-radius: 7px;
  padding: 4px 9px; color: CanvasText; background: Canvas; cursor: pointer; }
button:hover { background: ButtonFace; }
button:focus-visible, pre:focus-visible { outline: 2px solid Highlight; outline-offset: 1px; }
button:last-child { background: CanvasText; color: Canvas; }
</style>
<article>
<h1>${copy[approval.method]}</h1>
<p>${escapeHtml(approval.rule_label || 'Confirmación necesaria')} · ${escapeHtml(risk)}${approval.risk_reason ? ' · ' + escapeHtml(approval.risk_reason) : ''}</p>
<p>${approval.undo_possible ? copy.undo : copy.noUndo}</p>
${approval.reviewReason ? `<p>Revisor de seguridad · ${escapeHtml(approval.reviewReason)}</p>` : ''}
<pre tabindex="0" aria-label="Archivo y cambios">${escapeHtml(file)}\n\n${escapeHtml(changes ?? '')}</pre>
<details><summary>Detalles técnicos</summary>${escapeHtml(approval.method)}</details>
<input id="reason" maxlength="1000" aria-label="Qué hacer en su lugar" placeholder="${copy.alternative}">
${scope ? `<p style="overflow-wrap:anywhere">15 min · Esta herramienta en ${escapeHtml(scope)} · Este chat</p>` : ''}
<form method="post">
  <button formaction="${FORM_ORIGIN}/deny">Rechazar</button>
  ${scope ? `<button formaction="${FORM_ORIGIN}/temporary">${copy.temporary}</button>` : ''}
  ${approval.manual_only ? '' : `<button formaction="${FORM_ORIGIN}/files">Permitir archivos en este chat</button>`}
  <button formaction="${FORM_ORIGIN}/once">Permitir una vez</button>
</form>
</article></html>`;
}

function matchesRequest(approval, request) {
  return (
    approval?.id === request.approval_id &&
    approval.session_id === request.session_id &&
    approval.status === 'pending' &&
    approval.channel === 'files' &&
    !approval.batch?.length && FILE_METHODS.has(approval.method) &&
    typeof approval.fingerprint === 'string' &&
    !!approval.fingerprint
  );
}

async function getApproval(request) {
  const { _callBackend } = require('./ipc-router');
  const { approval } = await _callBackend('agent_internal_approval_status', { approval_id: request.approval_id });
  return matchesRequest(approval, request) ? approval : null;
}

function closeCard(card) {
  if (!card || active !== card) return;
  active = null;
  clearInterval(card.timer);
  card.win.removeListener('closed', card.close);
  if (!card.view) return;
  if (!card.win.isDestroyed()) card.win.contentView.removeChildView(card.view);
  if (!card.view.webContents.isDestroyed()) card.view.webContents.close();
}

async function measure(card) {
  const lookup = JSON.stringify(`agent-file-approval-${card.request.view_id}`);
  const [layout] = await card.win.webContents.executeJavaScriptInIsolatedWorld(1004, [
    {
      code: `(() => {
      const slot = document.getElementById(${lookup});
      const rect = slot?.getBoundingClientRect();
      const dark = document.documentElement.dataset.theme === 'dark';
      if (!rect || document.hidden || rect.width < 280 || rect.height < 200) return [{dark}];
      const inset = 10;
      const points = [[rect.left+inset,rect.top+inset],[rect.right-inset,rect.bottom-inset],
        [rect.left+inset,rect.bottom-inset],[rect.right-inset,rect.top+inset],[rect.left+rect.width/2,rect.top+rect.height/2]];
      if (!points.every(([x,y]) => slot.contains(document.elementFromPoint(x,y)))) return [{dark}];
      return [{dark, rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}}];
    })()`,
    },
  ]);
  return layout;
}

function cardBounds(win, rect) {
  if (!rect) return null;
  const zoom = win.webContents.getZoomFactor();
  const content = win.getContentBounds();
  const bounds = Object.fromEntries(Object.entries(rect).map(([key, value]) => [key, Math.round(value * zoom)]));
  return bounds.x >= 0 &&
    bounds.y >= 0 &&
    bounds.x + bounds.width <= content.width &&
    bounds.y + bounds.height <= content.height
    ? bounds
    : null;
}

async function place(card) {
  if (card.placing || !card.view || card.deciding || active !== card) return;
  card.placing = true;
  try {
    const { rect } = await measure(card);
    if (active !== card || card.deciding) return;
    const bounds = cardBounds(card.win, rect);
    const key = bounds ? JSON.stringify(bounds) : '';
    if (key !== card.boundsKey) {
      card.boundsKey = key;
      card.readyAt = Date.now() + STABLE_LAYOUT_MS;
      if (bounds) card.view.setBounds(bounds);
    }
    card.view.setVisible(!!bounds);
  } finally {
    card.placing = false;
  }
}

function notify(card, error) {
  if (!card.win.isDestroyed()) {
    card.win.webContents.send('ipc-notify', 'agent.file_approval_card', {
      view_id: card.request.view_id,
      ...(error ? { error } : {}),
    });
  }
}

function failed(card) {
  if (active !== card) return;
  notify(card, 'Se interrumpió la aprobación en el chat.');
  closeCard(card);
}

async function applyChoice(card, action) {
  const { request, approval, runtime, view, win } = card;
  if (
    active !== card ||
    card.deciding ||
    !view.getVisible() ||
    !win.isFocused() ||
    !view.webContents.isFocused() ||
    Date.now() < card.readyAt
  )
    return;
  card.deciding = true;
  view.setVisible(false);
  try {
    const layout = await measure(card);
    if (active !== card || JSON.stringify(cardBounds(win, layout.rect)) !== card.boundsKey) {
      throw new Error('La aprobación cambió de lugar');
    }
    const current = await getApproval(request);
    if (active !== card || !current || current.fingerprint !== approval.fingerprint) {
      throw new Error('La solicitud cambió antes de aprobarse');
    }
    const params = { approval_id: approval.id };
    if (action === 'deny') {
      const reason = await view.webContents.executeJavaScriptInIsolatedWorld(999, [
        { code: "document.getElementById('reason').value.trim()" },
      ]);
      await runtime.handlers.agent_deny({ ...params, ...(reason && { reason }) });
    } else if (action === 'temporary' && current.temporary_scope && !current.manual_only) {
      await runtime.handlers.agent_approve({ ...params, temporary: true });
    } else {
      if (action !== 'once' && (action !== 'files' || current.manual_only)) throw new Error('Permiso no disponible');
      await runtime.handlers.agent_approve(
        action === 'files' ? { ...params, channel: 'files', rule: 'allow' } : params,
      );
    }
    notify(card);
  } catch {
    notify(card, 'No se pudo aplicar la decisión. Revisa el estado de la solicitud.');
  } finally {
    closeCard(card);
  }
}

async function fileApprovalCard(request) {
  if (request.action !== 'open') {
    if (
      active?.request.view_id === request.view_id &&
      active.request.approval_id === request.approval_id &&
      active.request.session_id === request.session_id
    ) {
      if (request.action === 'close') closeCard(active);
      else {
        const card = active;
        await place(card);
        const focused = active === card && card.view?.getVisible() === true;
        if (focused) card.view.webContents.focus();
        return { focused };
      }
    }
    return {};
  }

  const win = require('./window-manager').getMainWindow();
  if (!win || win.isDestroyed()) throw new Error('La aprobación requiere una ventana de Antares');
  closeCard(active);
  const card = { request, win, view: null, timer: null, boundsKey: '', readyAt: Infinity };
  active = card;
  card.close = () => closeCard(card);
  win.once('closed', card.close);
  try {
    const runtime = require('./agent-runtime');
    await runtime.open();
    const approval = await getApproval(request);
    if (!approval || active !== card) {
      closeCard(card);
      return { opened: false };
    }
    const review = require('./agent-shared').shared.approvalReviews.get(approval.id);
    if (review?.reason) approval.reviewReason = review.reason;
    const { dark } = await measure(card);
    if (active !== card) return { opened: false };
    const { WebContentsView } = require('electron');
    const view = new WebContentsView({
      webPreferences: {
        partition: FORM_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        javascript: false,
        devTools: false,
        webviewTag: false,
      },
    });
    Object.assign(card, { view, approval, runtime });
    view.setVisible(false);
    view.setBackgroundColor('#00000000');
    win.contentView.addChildView(view);
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.on('will-navigate', (event) => {
      event.preventDefault();
      const action = ACTIONS.get(event.url);
      if (action) void applyChoice(card, action);
    });
    contents.once('render-process-gone', () => failed(card));
    await contents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(approvalPage(approval, dark))}`);
    if (active !== card) return { opened: false };
    await place(card);
    if (active !== card) return { opened: false };
    card.timer = setInterval(() => void place(card).catch(() => failed(card)), 150);
    return { opened: true };
  } catch (err) {
    if (active !== card) return { opened: false };
    closeCard(card);
    throw err;
  }
}

module.exports = { fileApprovalCard };
