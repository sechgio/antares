'use strict';

const { redactUrlSecrets, browserError } = require('./agent-browser-url');

const MAX_TEXT = 3_500;
const MAX_ELEMENTS = 80;
const MAX_CANDIDATES = 400;
const MAX_FIND = 20;

const POINTER_SCAN = 3_000;

const RESULT_BUDGET = 5_600;

const MAX_PAGE_TEXT = 12_000;
const LOAD_TIMEOUT_MS = 30_000;
const READY_GRACE_MS = 1_500;

const refDocuments = new WeakMap();
const SECRET_FIELD_JS = `(el) => el.type === 'password' || String(el.getAttribute('autocomplete') || '').toLowerCase().split(/\\s+/)
  .some((token) => ['one-time-code', 'current-password', 'new-password'].includes(token) || token.startsWith('cc-'))`;
const SECRET_FIELD_ERROR =
  'El campo pide una contraseña, un código o datos de tarjeta: el agente no escribe en él. ' +
  'Cede el control con web_handover para que lo complete el usuario';

function delay(ms, signal) {
  if (signal) return require('node:timers/promises').setTimeout(ms, undefined, { signal });
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const domReadyAt = new WeakMap();

async function settle(contents, signal, navigate) {
  signal?.throwIfAborted();
  if (!navigate && !contents.isLoading()) return;
  return new Promise((resolve, reject) => {
    let readyTimer;
    const finish = (error) => {
      clearTimeout(timeout);
      clearTimeout(readyTimer);
      for (const [event, listener] of listeners) contents.removeListener(event, listener);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    };
    const complete = () => finish();
    const abort = () => finish(signal.reason);
    const onReady = () => {
      clearTimeout(readyTimer);
      readyTimer = setTimeout(complete, Math.max(0, READY_GRACE_MS - (Date.now() - domReadyAt.get(contents))));
    };
    const listeners = [
      ['did-start-loading', () => clearTimeout(readyTimer)],
      ['dom-ready', onReady],
      ['did-stop-loading', complete],
      [
        'did-navigate-in-page',
        (_event, _url, isMainFrame) => {
          if (isMainFrame !== false) complete();
        },
      ],
      ['destroyed', () => finish(new Error('La pestaña del agente se cerró durante la carga'))],
    ];
    const timeout = setTimeout(complete, LOAD_TIMEOUT_MS);
    for (const [event, listener] of listeners) contents.on(event, listener);
    signal?.addEventListener('abort', abort, { once: true });
    if (!navigate) {
      if (domReadyAt.has(contents)) onReady();
      return;
    }
    try {
      const loading = navigate();
      loading?.then(complete, (error) => {
        if (!/ERR_ABORTED/.test(String(error?.message))) finish(error);
      });
    } catch (error) {
      finish(error);
    }
  });
}

function load(contents, url, signal) {
  return settle(contents, signal, () => contents.loadURL(url));
}

function isolated(contents, code) {
  return contents.executeJavaScriptInIsolatedWorld(1003, [{ code }], true);
}

// @external(Electron) Los mundos aislados comparten el DOM con la página, pero mantienen registros de JavaScript independientes.
const DEEP_JS = `
  const registry = window[Symbol.for('antares.nodes')] ??= {
    next: crypto.getRandomValues(new Uint32Array(1))[0],
    nodes: new WeakMap(),
  };
  const purpose = (el) => JSON.stringify([
    el.id, el.name, el.type, el.href, el.getAttribute('role'), el.getAttribute('aria-label'),
    el.getAttribute('aria-labelledby'), el.placeholder, el.form?.action, el.getAttribute('formaction'),
    el.getAttribute('autocomplete'), el.title,
    el.labels && [...el.labels].map(label => label.innerText),
    el.localName === 'button' || el.localName === 'a' || el.getAttribute('role') === 'button' ? el.innerText : null,
    el.localName === 'input' && ['submit','button','reset'].includes(el.type) ? el.value : null,
  ]);
  const reference = (el, root) => {
    const old = registry.nodes.get(el);
    const signature = purpose(el);
    if (old && old.root === root && old.signature === signature && el.getAttribute('data-antares-ref') === old.id) return old.id;
    const id = String(++registry.next);
    registry.nodes.set(el, { id, root, signature });
    el.setAttribute('data-antares-ref', id);
    return id;
  };
  const roots = (start) => {
    const out = [];
    const queue = [{ root: start, dx: 0, dy: 0 }];
    while (queue.length && out.length < 60) {
      const item = queue.shift();
      out.push(item);
      const all = item.root.querySelectorAll('*');
      for (let i = 0; i < all.length && i < 20000; i += 1) {
        const node = all[i];
        if (node.shadowRoot) queue.push({ root: node.shadowRoot, dx: item.dx, dy: item.dy });
        if (node.localName === 'iframe' || node.localName === 'frame') {
          let doc = null;
          try { doc = node.contentDocument; } catch {}
          if (doc) {
            const r = node.getBoundingClientRect();
            queue.push({ root: doc, dx: item.dx + r.left + node.clientLeft, dy: item.dy + r.top + node.clientTop });
          }
        }
      }
    }
    return out;
  };
  const byRef = (id, scopes = roots(document)) => {
    let found = null;
    for (const item of scopes) {
      for (const el of item.root.querySelectorAll('[data-antares-ref="' + id + '"]')) {
        const prior = registry.nodes.get(el);
        if (found || !prior || prior.id !== id || prior.root !== item.root || !el.isConnected) return null;
        found = { el, ...item, changed: prior.signature !== purpose(el) };
      }
    }
    return found;
  };
`;

const BODY_TEXT_JS = `
  const bodyText = (all) => all.filter(item => item.root.nodeType === 9 && item.root.body)
    .map(item => item.root.body.innerText).join('\\n\\n[marco]\\n');
`;

const ELEMENT_JS = `
  const secret = ${SECRET_FIELD_JS};
  const visible = (el, r = el.getBoundingClientRect()) => {
    if (r.width <= 1 || r.height <= 1) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none';
  };
  const selector = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],'
    + '[role=menuitemcheckbox],[role=menuitemradio],[role=checkbox],[role=radio],[role=switch],[role=option],[role=combobox],'
    + '[role=textbox],[role=searchbox],[role=slider],[role=spinbutton],[role=treeitem],[contenteditable=true],[onclick],'
    + '[tabindex]:not([tabindex="-1"])';
  const clean = (value) => String(value || '').trim().replace(/\\s+/g, ' ');
  const labelOf = (el, root, index) => {
    const ids = el.getAttribute('aria-labelledby');
    const byIds = ids && clean(ids.split(/\\s+/)
      .map((id) => (id && root.getElementById ? root.getElementById(id) : null)).filter(Boolean).map((node) => node.innerText).join(' '));
    const nodes = index ? index.get(el) : el.labels;
    const labels = nodes?.length ? clean([...nodes].map((node) => node.innerText).join(' ')) : '';
    const button = el.localName === 'input' && ['submit', 'button', 'reset'].includes(el.type) ? el.value : '';
    return clean(el.getAttribute('aria-label') || byIds || labels || (el.localName !== 'select' && el.innerText)
      || button || el.placeholder || el.title || el.name || el.alt || el.querySelector?.('img[alt]')?.alt || '').slice(0, 80);
  };
  const states = (el) => {
    const out = [];
    const role = el.getAttribute('role');
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') out.push('deshabilitado');
    if (el.type === 'checkbox' || el.type === 'radio') out.push(el.checked ? 'marcado' : 'sin marcar');
    else if (['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'].includes(role)) {
      out.push(el.getAttribute('aria-checked') === 'true' ? 'marcado' : 'sin marcar');
    }
    const expanded = el.getAttribute('aria-expanded');
    if (expanded) out.push(expanded === 'true' ? 'desplegado' : 'plegado');
    if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-current')) out.push('seleccionado');
    if (el.required || el.getAttribute('aria-required') === 'true') out.push('obligatorio');
    if (el.readOnly) out.push('solo lectura');
    return out;
  };
  const inViewport = (el, item, r = el.getBoundingClientRect()) => {
    const top = item.dy + r.top;
    const left = item.dx + r.left;
    return top < innerHeight && top + r.height > 0 && left < innerWidth && left + r.width > 0;
  };
  const itemOf = ({ el, root, frame, inView }) => {
    const ref = reference(el, root);
    const tag = el.localName;
    const item = { ref, tag, label: labelOf(el, root) };
    if (el.type && tag === 'input') item.type = el.type;
    else if (el.getAttribute('role')) item.type = el.getAttribute('role');
    if (el.href) item.href = String(el.href).slice(0, 200);
    if ((tag === 'input' || tag === 'textarea' || tag === 'select') && !secret(el) && el.type !== 'checkbox' && el.type !== 'radio') {
      item.value = String(el.value || '').slice(0, 100);
    }
    if (tag === 'select') item.options = [...el.options].slice(0, 12).map((option) => (option.selected ? '*' : '') + clean(option.text).slice(0, 40));
    const current = states(el);
    if (current.length) item.states = current;
    if (!inView) item.off = true;
    if (frame) item.frame = true;
    return item;
  };
`;

const SNAPSHOT = `(() => {
  ${DEEP_JS}
  ${ELEMENT_JS}
  ${BODY_TEXT_JS}
  const all = roots(document);
  const candidates = [];
  const outside = [];
  const seen = new Set();
  let pointerScan = ${POINTER_SCAN};
  let total = 0;
  for (const item of all) {
    const nodes = [...item.root.querySelectorAll(selector)];
    for (const node of item.root.querySelectorAll('div,span,li,img,svg,td,p')) {
      if (pointerScan-- <= 0) break;
      if (node.closest(selector)) continue;
      const parent = node.parentElement;
      if (getComputedStyle(node).cursor === 'pointer' && !(parent && getComputedStyle(parent).cursor === 'pointer')) nodes.push(node);
    }
    for (const el of nodes) {
      if (seen.size >= 20000) break;
      if (seen.has(el)) continue;
      seen.add(el);
      const rect = el.getBoundingClientRect();
      if (!visible(el, rect) || el.closest('[aria-hidden=true]')) continue;
      total++;
      const inView = inViewport(el, item, rect);
      const bucket = inView ? candidates : outside;
      if (bucket.length < ${MAX_ELEMENTS})
        bucket.push({ el, root: item.root, frame: item.root !== document && item.root.nodeType === 9, inView });
    }
  }
  const elements = candidates.concat(outside).slice(0, ${MAX_ELEMENTS}).map(itemOf);
  const text = bodyText(all).replace(/\\n{3,}/g, '\\n\\n');
  return { url: location.href, title: document.title, text, elements, elements_total: total,
    time_origin: performance.timeOrigin };
})()`;

function fit(result, budget = RESULT_BUDGET) {
  const size = (value) => JSON.stringify(value).length;
  while (size(result) > budget) {
    const keys = Object.keys(result).filter(
      (key) => (typeof result[key] === 'string' || Array.isArray(result[key])) && result[key].length,
    );
    if (!keys.length) break;
    const key = keys.reduce((a, b) => (size(result[a]) >= size(result[b]) ? a : b));
    result[key] = result[key].slice(0, Math.floor(result[key].length / 2));
    result.truncated = true;
  }
  return result;
}

function describe(item) {
  return (
    `${item.ref} ${item.tag}${item.type ? `[${item.type}]` : ''} «${item.label}»` +
    `${item.states && item.states.length ? ` (${item.states.join(', ')})` : ''}` +
    `${item.value ? ` = ${item.value}` : ''}${item.href ? ` → ${redactUrlSecrets(item.href).slice(0, 90)}` : ''}` +
    `${item.options && item.options.length ? ` opciones: ${item.options.join(' | ')}` : ''}` +
    `${item.frame ? ' [marco]' : ''}${item.off ? ' [fuera de vista]' : ''}`
  );
}

function snapshotElements(items, hideValues) {
  if (!hideValues) return items.map(describe);
  return items.map((item) => describe({ ...item, value: '', options: [], href: item.href?.split(/[?#]/, 1)[0] }));
}

function snapshotUrl(url, hideValues) {
  return hideValues ? String(url).split(/[?#]/, 1)[0] : redactUrlSecrets(url);
}

async function snapshot(contents, offset = 0, budget = RESULT_BUDGET, { hideValues, includeOrigin } = {}) {
  const page = await isolated(contents, SNAPSHOT);
  refDocuments.set(contents, page.time_origin);
  const start = Math.max(0, Number(offset) || 0);
  const text = String(page.text || '');
  const result = fit(
    {
      url: snapshotUrl(page.url, hideValues),
      ...(includeOrigin && Number.isFinite(page.time_origin) ? { page_time_origin: page.time_origin } : {}),
      title: page.title,
      text: text.slice(start, start + MAX_TEXT),
      elements: snapshotElements(page.elements, hideValues),
    },
    budget,
  );
  return paginatedSnapshot(result, start, text.length, page.elements_total);
}

function paginatedSnapshot(result, start, textTotal, elementsTotal) {
  const end = start + result.text.length;
  const more = Number(elementsTotal || 0) - result.elements.length;
  return {
    ...result,
    text_offset: start,
    text_total: textTotal,
    ...(end < textTotal ? { next_offset: end } : {}),
    ...(more > 0
      ? {
          elements_more: more,
          elements_note: 'Hay más elementos interactivos: localízalos con web_find o desplázate con web_scroll',
        }
      : {}),
  };
}

const FIND = (query) => `(() => {
  ${DEEP_JS}
  ${ELEMENT_JS}
  const query = ${JSON.stringify(query)};
  const INPUT_ROLES = { checkbox: 'checkbox', radio: 'radio', range: 'slider', number: 'spinbutton', search: 'searchbox',
    submit: 'button', button: 'button', reset: 'button', image: 'button', hidden: '' };
  const roleOf = (el) => {
    const role = el.getAttribute('role');
    const explicit = role && clean(role).toLowerCase().split(' ')[0];
    if (explicit) return explicit;
    const tag = el.localName;
    if (tag === 'a' || tag === 'area') return el.hasAttribute('href') ? 'link' : '';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'input') return INPUT_ROLES[el.type] ?? 'textbox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
    if (el.isContentEditable && el.hasAttribute('contenteditable')) return 'textbox';
    return { img: 'img', option: 'option', li: 'listitem', nav: 'navigation', dialog: 'dialog', table: 'table', form: 'form' }[tag] || '';
  };
  const named = selector + ',img,h1,h2,h3,h4,h5,h6,label,option,[role],[aria-label],[title]';
  const wanted = query.exact ? clean(query.text) : clean(query.text).toLowerCase();
  const matches = (value) => query.exact ? clean(value) === wanted : clean(value).toLowerCase().includes(wanted);
  const matchLabel = (el, root, index) => {
    if (index && el.localName === 'button' && !el.hasAttributes() && !el.childElementCount && !index.has(el)) {
      const text = clean(el.innerText).slice(0, 80).trimEnd();
      return text && (query.exact ? text === wanted : text.toLowerCase().includes(wanted));
    }
    const label = labelOf(el, root, index);
    return (label && matches(label)) || (el.placeholder && matches(el.placeholder))
      || (el.title && matches(el.title)) || (el.alt && matches(el.alt));
  };
  const ownText = (el) => [...el.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent).join(' ');
  const found = [];
  let scanned = 0;
  for (const item of roots(document)) {
    // En Chromium, consultar .labels por candidato puede recorrer todo el documento por cada control.
    const index = query.text && item.root.nodeType === 9 && item.root.contentType === 'text/html' ? new Map() : null;
    if (index) for (const label of item.root.querySelectorAll('label')) {
      const control = label.control;
      if (!control) continue;
      if (!index.has(control)) index.set(control, []);
      index.get(control).push(label);
    }
    for (const el of item.root.querySelectorAll('*')) {
      if (++scanned > 20000 || found.length >= ${MAX_CANDIDATES}) break;
      if (query.role && roleOf(el) !== query.role) continue;
      if (query.text && !(el.localName === 'button' || el.matches(named)
        ? matchLabel(el, item.root, index)
        : matches(ownText(el)))) continue;
      if (!visible(el) || el.closest('[aria-hidden=true]')) continue;
      if (found.some((match) => match.el.contains(el))) continue;
      found.push({ el, root: item.root, frame: item.root !== document && item.root.nodeType === 9, inView: inViewport(el, item) });
    }
  }
  found.sort((a, b) => Number(b.inView) - Number(a.inView));
  return { url: location.href, matches: found.slice(0, ${MAX_FIND}).map(itemOf), total: found.length,
    time_origin: performance.timeOrigin };
})()`;

function uniqueLabel(page) {
  const label = page.total === 1 && page.matches[0]?.label;
  return label ? { visible_label: label } : {};
}

async function findElements(contents, params) {
  const text = String(params.text || '').trim();
  const role = String(params.role || '')
    .trim()
    .toLowerCase();
  if (!text && !role) throw new Error('Indica text, role o ambos');
  const page = await isolated(contents, FIND({ text, role, exact: params.exact === true }));
  refDocuments.set(contents, page.time_origin);
  const more = page.total - page.matches.length;
  return fit({
    url: redactUrlSecrets(page.url),
    ...uniqueLabel(page),
    match_format: 'El dato visible está en «etiqueta visible». El número inicial es una ref interna para acciones.',
    matches: page.matches.map(describe),
    ...(page.total === 0
      ? { note: 'Ningún elemento visible coincide; prueba con otro texto, sin role o desplázate con web_scroll' }
      : {}),
    ...(more > 0 ? { matches_more: more, note: 'Hay más coincidencias: afina el texto o añade role' } : {}),
  });
}

function refId(ref) {
  return String(ref || '').replace(/[^0-9]/g, '');
}

const PAGE_TEXT = `(() => ({
  url: location.href,
  title: document.title,
  text: (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n'),
}))()`;

async function pageText(contents, offset = 0) {
  const page = await contents.executeJavaScript(PAGE_TEXT, true);
  const start = Math.max(0, Number(offset) || 0);
  const text = String(page.text || '');
  const result = fit({
    url: redactUrlSecrets(page.url),
    title: page.title,
    text: text.slice(start, start + MAX_PAGE_TEXT),
  });
  const end = start + result.text.length;
  return { ...result, text_offset: start, text_total: text.length, ...(end < text.length ? { next_offset: end } : {}) };
}

function refGuard(contents) {
  return `if (performance.timeOrigin !== ${JSON.stringify(refDocuments.get(contents) ?? null)}) return { stale: true };`;
}

function staleReference(result) {
  if (result.secret) return browserError(SECRET_FIELD_ERROR, 'SECRET_FIELD');
  return browserError(
    'La página cambió desde que la leíste; vuelve a leerla con web_read para obtener referencias nuevas',
    'PAGE_CHANGED',
    { recoverable: true },
  );
}

function assertSameDocument(result) {
  if (result && result.stale) throw staleReference(result);
}

async function inRef(contents, ref, body) {
  const id = refId(ref);
  const result = await isolated(
    contents,
    `(() => {
    ${refGuard(contents)}
    ${DEEP_JS}
    let found = byRef('${id}');
    if (!found) return null;
    if (found.changed) return { stale: true, secret: (${SECRET_FIELD_JS})(found.el) };
    ${body(id)}
  })()`,
  );
  assertSameDocument(result);
  if (!result) throw new Error('El elemento ya no está en la página; vuelve a leerla con web_read');
  return result;
}

async function ensureDebugger(contents) {
  if (contents.debugger.isAttached()) return false;
  contents.debugger.attach('1.3');
  await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  await contents.debugger.sendCommand('Network.enable', {});
  await contents.debugger.sendCommand('Page.enable', {});
  return true;
}

async function observeAfter(contents, signal, navigate) {
  await settle(contents, signal, navigate);
  return snapshot(contents, 0, RESULT_BUDGET - 400);
}

module.exports = {
  LOAD_TIMEOUT_MS,
  ensureDebugger,
  domReadyAt,
  load,
  RESULT_BUDGET,
  SECRET_FIELD_JS,
  SECRET_FIELD_ERROR,
  delay,
  settle,
  DEEP_JS,
  BODY_TEXT_JS,
  isolated,
  snapshot,
  refId,
  refGuard,
  assertSameDocument,
  inRef,
  observeAfter,
  fit,
  findElements,
  pageText,
};
