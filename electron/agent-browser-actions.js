'use strict';

const { browserError } = require('./agent-browser-url');
const {
  RESULT_BUDGET,
  SECRET_FIELD_JS,
  delay,
  settle,
  DEEP_JS,
  snapshot,
  refId,
  refGuard,
  assertSameDocument,
  inRef,
  ensureDebugger,
  observeAfter,
} = require('./agent-browser-page');
const { AGENT_TAB, tabs, pendingMouseInputs, noteUserInput, assertInteraction } = require('./agent-browser-tabs');
const { MAX_FILL_FIELDS, WAIT_MAX_MS, WAIT_STEP_MS } = require('./agent-browser-tool-specs');

const DRAG_STEPS = 12;

const MAX_FILL_TEXT = 16_000;
const WAIT_DEFAULT_MS = 8_000;

const KEY_CODES = {
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  esc: 'Escape',
  escape: 'Escape',
  space: 'Space',
  backspace: 'Backspace',
  delete: 'Delete',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
};
const MODIFIERS = { ctrl: 'control', control: 'control', shift: 'shift', alt: 'alt', meta: 'meta', cmd: 'meta' };
const VIRTUAL_KEYS = {
  Enter: 13,
  Tab: 9,
  Escape: 27,
  Space: 32,
  Backspace: 8,
  Delete: 46,
  Up: 38,
  Down: 40,
  Left: 37,
  Right: 39,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
  ';': 186,
  '=': 187,
  ',': 188,
  '-': 189,
  '.': 190,
  '/': 191,
  '`': 192,
  '[': 219,
  '\\': 220,
  ']': 221,
  "'": 222,
};

const SECRET_FIELD_ERROR =
  'El campo pide una contraseña, un código o datos de tarjeta: el agente no escribe en él. ' +
  'Cede el control con web_handover para que lo complete el usuario';

async function locate(contents, ref, { scroll = true } = {}) {
  const id = String(ref || '').replace(/[^0-9]/g, '');
  if (!id) throw new Error('Indica la referencia del elemento (web_read)');
  const rect = await inRef(
    contents,
    id,
    () => `
    if (${scroll}) found.el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    found = byRef('${id}') || found;
    const el = found.el;
    const r = el.getBoundingClientRect();
    const lx = r.left + r.width / 2;
    const ly = r.top + r.height / 2;
    const toggle = el.type === 'checkbox' || el.type === 'radio';
    let surface = el, root = found.root, x = lx, y = ly, covered = null;
    for (;;) {
      const hit = root.elementFromPoint ? root.elementFromPoint(x, y) : null;
      const label = hit && hit.closest ? hit.closest('label') : null;
      const reaches = !hit || hit === surface || surface.contains(hit) || hit.contains(surface)
        || (label && surface.labels && [...surface.labels].includes(label))
        || (surface === el && toggle && hit.parentElement === el.parentElement);
      if (!reaches) { covered = hit; break; }
      if (root.host) surface = root.host;
      else {
        surface = root.defaultView && root.defaultView.frameElement;
        if (!surface) break;
        const frame = surface.getBoundingClientRect();
        x += frame.left + surface.clientLeft;
        y += frame.top + surface.clientTop;
      }
      root = surface.getRootNode();
    }
    const role = el.getAttribute('role');
    const checked = toggle ? el.checked
      : ['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'].includes(role) ? el.getAttribute('aria-checked') === 'true' : null;
    const outside = found.dx + lx < 0 || found.dy + ly < 0 || found.dx + lx > innerWidth || found.dy + ly > innerHeight;
    return { x: Math.round(found.dx + lx), y: Math.round(found.dy + ly), secret: (${SECRET_FIELD_JS})(el), checked,
      ...(outside ? { outside } : {}),
      ...(!covered ? {} : { covered: covered.localName + ' «' + String(covered.innerText || covered.getAttribute('aria-label') || '')
        .trim().replace(/\\s+/g, ' ').slice(0, 60) + '»' }) };
  `,
  );
  if (rect.covered) {
    throw browserError(
      `Otro elemento tapa la referencia ${id}: ${rect.covered}. Ciérralo (un aviso de cookies, un diálogo o ` +
        'un menú) o desplaza la página con web_scroll y vuelve a leerla',
      'COVERED',
    );
  }
  return rect;
}

async function send(input, method, event) {
  const target = input.contents;
  let mouseInput;
  try {
    await assertInteraction(input);
    if (await ensureDebugger(target)) await assertInteraction(input);
    if (method === 'Input.dispatchMouseEvent' && event.type === 'mousePressed') {
      const zoom = target.getZoomFactor();
      mouseInput = {
        contents: target,
        x: event.x * zoom,
        y: event.y * zoom,
        button: event.button,
        clickCount: event.clickCount,
      };
      pendingMouseInputs.add(mouseInput);
    }
    input.sent = true;
    await target.debugger.sendCommand(method, event);
  } catch (error) {
    if (mouseInput && !pendingMouseInputs.has(mouseInput)) noteUserInput(tabs.get(AGENT_TAB));
    if (input.sent) error.uncertain = true;
    throw error;
  } finally {
    pendingMouseInputs.delete(mouseInput);
  }
}

async function clickAt(input, point, clicks = 1) {
  const x = Math.round(point.x);
  const y = Math.round(point.y);
  await send(input, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', clickCount: 1 });
  await delay(30);
  for (let clickCount = 1; clickCount <= clicks; clickCount += 1) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send(input, 'Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount });
      await delay(30);
    }
  }
}

async function dragTo(input, params) {
  const from = await locate(input.contents, params.ref);
  const to = await locate(input.contents, params.to, { scroll: false });
  if (to.outside) {
    throw browserError(
      'El destino no se ve junto al elemento que arrastras; desplaza la página con web_scroll hasta que ' +
        'ambos se vean y vuelve a leerla',
      'OUT_OF_VIEW',
    );
  }
  const mouse = (type, x, y, extra = {}) =>
    send(input, 'Input.dispatchMouseEvent', { type, x: Math.round(x), y: Math.round(y), button: 'left', ...extra });
  await mouse('mouseMoved', from.x, from.y);
  await mouse('mousePressed', from.x, from.y, { buttons: 1, clickCount: 1 });
  for (let step = 1; step <= DRAG_STEPS; step += 1) {
    await delay(16);
    await mouse(
      'mouseMoved',
      from.x + ((to.x - from.x) * step) / DRAG_STEPS,
      from.y + ((to.y - from.y) * step) / DRAG_STEPS,
      { buttons: 1 },
    );
  }
  await delay(50);
  await mouse('mouseReleased', to.x, to.y, { buttons: 0, clickCount: 1 });
  return { dragged: String(params.ref), to: String(params.to) };
}

async function pressCombo(input, combo) {
  const parts = combo.split('+').filter(Boolean);
  const modifiers = parts
    .slice(0, -1)
    .map((part) => MODIFIERS[part.toLowerCase()])
    .filter(Boolean);
  const last = parts[parts.length - 1] || '';
  const keyCode = KEY_CODES[last.toLowerCase()] || (last.length === 1 ? last : null);
  if (!keyCode || modifiers.length !== parts.length - 1) throw new Error(`Tecla desconocida: ${combo}`);
  const mask = modifiers.reduce((value, modifier) => value | { alt: 1, control: 2, meta: 4, shift: 8 }[modifier], 0);
  const key =
    keyCode === 'Space'
      ? ' '
      : ['Up', 'Down', 'Left', 'Right'].includes(keyCode)
        ? `Arrow${keyCode}`
        : keyCode.length === 1 && modifiers.includes('shift')
          ? keyCode.toUpperCase()
          : keyCode;
  const event = {
    key,
    modifiers: mask,
    windowsVirtualKeyCode: VIRTUAL_KEYS[keyCode] || keyCode.toUpperCase().charCodeAt(0),
  };
  const text = keyCode === 'Enter' ? '\r' : key.length === 1 && !(mask & 7) ? key : '';
  await send(input, 'Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...(text ? { text } : {}) });
  await send(input, 'Input.dispatchKeyEvent', { type: 'keyUp', ...event });
}

function selectAllScript(id) {
  return `(() => {
    ${DEEP_JS}
    const found = byRef('${id}');
    const el = found && found.el;
    if (el && 'select' in el) el.select();
    else ((found && found.root.execCommand ? found.root : document)).execCommand('selectAll');
  })()`;
}

async function waitFor(contents, params, signal) {
  const text = String(params.text || '').toLowerCase();
  const gone = String(params.gone || '').toLowerCase();
  const url = String(params.url || '');
  if (!text && !gone && !url) throw new Error('Indica text, gone o url');
  const timeout = Math.min(WAIT_MAX_MS, Math.max(WAIT_STEP_MS, Number(params.timeout_ms) || WAIT_DEFAULT_MS));
  const check = `(() => {
    const body = (document.body ? document.body.innerText : '').toLowerCase();
    return { text: !${JSON.stringify(text)} || body.includes(${JSON.stringify(text)}),
      gone: !${JSON.stringify(gone)} || !body.includes(${JSON.stringify(gone)}),
      url: !${JSON.stringify(url)} || location.href.includes(${JSON.stringify(url)}) };
  })()`;
  let met = false;
  let waited = 0;
  const started = Date.now();
  for (;;) {
    signal?.throwIfAborted();
    const state = await contents.executeJavaScript(check, true).catch(() => null);
    met = !!(state && state.text && state.gone && state.url);
    if (met || waited >= timeout) break;
    await delay(Math.min(WAIT_STEP_MS, timeout - waited), signal);
    waited = Date.now() - started;
  }
  signal?.throwIfAborted();
  return {
    met,
    waited_ms: waited,
    ...(met ? {} : { note: `La condición no se cumplió en ${timeout} ms; no la des por hecha` }),
    page: await snapshot(contents, 0, RESULT_BUDGET - 400),
  };
}

async function scrollPage(contents, params, signal) {
  const id = refId(params.ref);
  const pages = Math.min(10, Math.max(0.25, Number(params.pages) || 1)) * (params.direction === 'up' ? -1 : 1);
  const scroll = `
    const box = found ? found.el : (document.scrollingElement || document.documentElement);
    const before = box.scrollTop;
    box.scrollBy({ top: Math.round((found ? box.clientHeight : innerHeight) * ${pages}), behavior: 'instant' });
    return { moved: Math.round(box.scrollTop - before), at_end: Math.ceil(box.scrollTop + box.clientHeight) >= box.scrollHeight,
      at_start: box.scrollTop <= 0 };`;
  const moved = id
    ? await inRef(contents, id, () => scroll)
    : await contents.executeJavaScript(`(() => { const found = null; ${scroll} })()`, true);
  return {
    scrolled: moved.moved,
    at_end: moved.at_end,
    at_start: moved.at_start,
    ...(moved.moved === 0
      ? { note: 'No se desplazó: ya estás en el borde o el contenedor no tiene desplazamiento propio' }
      : {}),
    page: await observeAfter(contents, signal),
  };
}

async function selectOptions(input, params) {
  const values = Array.isArray(params.values) ? params.values.map((value) => String(value)).slice(0, 50) : [];
  if (!values.length) throw new Error('Indica las opciones a elegir');
  const id = refId(params.ref);
  await locate(input.contents, params.ref);
  await assertInteraction(input);
  input.sent = true;
  const picked = await inRef(
    input.contents,
    id,
    () => `
    const el = found.el;
    if (el.localName !== 'select') return { error: 'not_select' };
    const wanted = ${JSON.stringify(values)}.map((value) => value.trim().toLowerCase());
    const options = [...el.options];
    const chosen = options.filter((option) => wanted.includes(option.value.trim().toLowerCase())
      || wanted.includes(option.text.trim().toLowerCase()));
    const available = options.slice(0, 30).map((option) => option.text.trim());
    if (!chosen.length) return { error: 'missing', available };
    if (!el.multiple && wanted.length > 1) return { error: 'single', available };
    if (el.disabled) return { error: 'disabled', available };
    options.forEach((option) => { option.selected = chosen.includes(option) && (el.multiple || option === chosen[0]); });
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { selected: options.filter((option) => option.selected).map((option) => option.text.trim()) };
  `,
  );
  if (picked.error === 'not_select')
    throw new Error('El elemento no es un desplegable nativo; ábrelo con web_click y elige la opción');
  if (picked.error === 'disabled') throw new Error('El desplegable está deshabilitado');
  if (picked.error) {
    throw new Error(
      `${picked.error === 'single' ? 'El desplegable admite una sola opción' : 'Ninguna opción coincide'}; ` +
        `opciones disponibles: ${picked.available.join(' | ')}`,
    );
  }
  return { ref: id, selected: picked.selected, page: await observeAfter(input.contents) };
}

async function setChecked(input, params) {
  const want = params.checked === true;
  const target = await locate(input.contents, params.ref);
  if (target.checked === null || target.checked === undefined) {
    throw new Error('El elemento no es una casilla, un interruptor ni una opción de radio');
  }
  if (target.checked !== want) await clickAt(input, target);
  await settle(input.contents);
  let after = null;
  try {
    after = await locate(input.contents, params.ref);
  } catch {}
  const checked = after ? after.checked : null;
  return {
    ref: refId(params.ref),
    checked,
    changed: checked !== null && checked !== target.checked,
    ...(checked === want ? {} : { note: 'El estado no quedó como pediste; vuelve a leer la página antes de seguir' }),
    page: await snapshot(input.contents, 0, RESULT_BUDGET - 400),
  };
}

async function fillFields(input, params) {
  const fields = Array.isArray(params.fields) ? params.fields : [];
  if (!fields.length || fields.length > MAX_FILL_FIELDS) throw new Error(`Indica entre 1 y ${MAX_FILL_FIELDS} campos`);
  const ids = fields.map((field) => refId(field && field.ref));
  if (ids.some((id) => !id) || new Set(ids).size !== ids.length)
    throw new Error('Cada campo necesita una ref distinta de web_read');
  const texts = fields.map((field) => String(field.text ?? ''));
  if (texts.reduce((total, text) => total + text.length, 0) > MAX_FILL_TEXT) {
    throw new Error(`El texto de los campos excede ${MAX_FILL_TEXT} caracteres`);
  }
  const kinds = await input.contents.executeJavaScript(
    `(() => {
    ${refGuard(input.contents)}
    ${DEEP_JS}
    const secret = ${SECRET_FIELD_JS};
    return ${JSON.stringify(ids)}.map((id) => {
      const found = byRef(id);
      if (!found) return 'missing';
      const el = found.el;
      if (secret(el)) return 'secret';
      if (el.disabled || el.readOnly) return 'readonly';
      const text = el.localName === 'textarea' || el.isContentEditable
        || (el.localName === 'input' && ['text', 'search', 'email', 'tel', 'url', 'number', ''].includes(el.type));
      return text ? 'text' : 'other';
    });
  })()`,
    true,
  );
  assertSameDocument(kinds);
  const problem = kinds.findIndex((kind) => kind !== 'text');
  if (problem >= 0) {
    const ref = ids[problem];
    if (kinds[problem] === 'secret') throw browserError(SECRET_FIELD_ERROR, 'SECRET_FIELD');
    throw new Error(
      kinds[problem] === 'missing'
        ? `El campo ${ref} ya no está en la página; vuelve a leerla con web_read`
        : kinds[problem] === 'readonly'
          ? `El campo ${ref} está deshabilitado o es de solo lectura`
          : `La referencia ${ref} no es un campo de texto; usa web_select o web_check`,
    );
  }
  let written = 0;
  try {
    for (let index = 0; index < ids.length; index += 1) {
      await clickAt(input, await locate(input.contents, ids[index]));
      await assertInteraction(input);
      await input.contents.executeJavaScript(selectAllScript(ids[index]), true);
      await send(input, 'Input.insertText', { text: texts[index] });
      written += 1;
    }
  } catch (error) {
    if (written)
      error.message += ` (ya se escribieron ${written} de ${ids.length} campos; vuelve a leer la página antes de seguir)`;
    throw error;
  }
  const filledValues = await input.contents.executeJavaScript(
    `(() => {
    ${DEEP_JS}
    return ${JSON.stringify(ids)}.map((id) => {
      const found = byRef(id);
      if (!found) return null;
      return found.el.isContentEditable ? found.el.innerText : found.el.value;
    });
  })()`,
    true,
  );
  const confirmed = [];
  const unconfirmed = [];
  ids.forEach((id, index) => {
    const value = Array.isArray(filledValues) ? filledValues[index] : null;
    (typeof value === 'string' && value.trim() === texts[index].trim() ? confirmed : unconfirmed).push(id);
  });
  return {
    filled: written,
    confirmed,
    ...(unconfirmed.length
      ? {
          unconfirmed,
          note: 'Estos campos no muestran el texto escrito (la página pudo darle formato o rechazarlo); revísalos con web_read',
        }
      : {}),
    page: await observeAfter(input.contents),
  };
}

async function uploadFile(input, ref, filePath) {
  const id = String(ref || '').replace(/[^0-9]/g, '');
  if (!id) throw new Error('Indica la referencia del campo (web_read)');
  if (!filePath) throw new Error('Indica la ruta del archivo');
  const field = await input.contents.executeJavaScript(
    `(() => {
    ${refGuard(input.contents)}
    const el = document.querySelector('[data-antares-ref="${id}"]');
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    return { tag: el.tagName.toLowerCase(), type: el.type || '' };
  })()`,
    true,
  );
  assertSameDocument(field);
  if (!field) throw new Error('El elemento ya no está en la página; vuelve a leerla con web_read');
  if (field.tag !== 'input' || field.type !== 'file') throw new Error('El elemento no es un campo de archivo');
  await delay(120);
  await assertInteraction(input);
  await ensureDebugger(input.contents);
  const doc = await input.contents.debugger.sendCommand('DOM.getDocument', {});
  const node = await input.contents.debugger.sendCommand('DOM.querySelector', {
    nodeId: doc.root.nodeId,
    selector: `[data-antares-ref="${id}"]`,
  });
  if (!node.nodeId) throw new Error('El campo de archivo ya no está en la página; vuelve a leerla con web_read');
  await input.contents.debugger.sendCommand('DOM.setFileInputFiles', { files: [filePath], nodeId: node.nodeId });
  return { uploaded: filePath, ref: id, page: await observeAfter(input.contents) };
}

module.exports = {
  SECRET_FIELD_ERROR,
  locate,
  send,
  clickAt,
  dragTo,
  pressCombo,
  selectAllScript,
  waitFor,
  scrollPage,
  selectOptions,
  setChecked,
  fillFields,
  uploadFile,
};
