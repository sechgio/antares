'use strict';

const crypto = require('node:crypto');

const SESSION_STORE_TTL_MS = 24 * 60 * 60_000;
const MAX_WINDOWS_PER_SESSION = 200;
const MAX_ELEMENTS_PER_SESSION = 5000;
const MAX_RESULT_CHARS = 6000;
const stores = new Map();

function sessionStore(sessionId) {
  if (!sessionId) return null;
  const now = Date.now();
  for (const [id, store] of stores) {
    if (now - store.lastSeen > SESSION_STORE_TTL_MS) stores.delete(id);
  }
  if (!stores.has(sessionId)) stores.set(sessionId, { windows: new Map() });
  const store = stores.get(sessionId);
  store.lastSeen = now;
  return store;
}

function dropPage(win) {
  clearTimeout(win.page?.timer);
  delete win.page;
}

function invalidate(win) {
  if (!win) return;
  delete win.snapshot;
  delete win.elements;
  dropPage(win);
  delete win.timedOut;
}

function sameWindow(win, row) {
  return (
    win &&
    win.pid === row.pid &&
    win.id === row.window_id &&
    win.app === row.app_name &&
    (win.title || '') === (row.title || '')
  );
}

function recordWindow(windows, row) {
  const old = windows.get(row.window_id);
  const win = sameWindow(old, row)
    ? old
    : {
        id: row.window_id,
        pid: row.pid,
        app: row.app_name,
        title: row.title,
      };
  win.bounds = row.bounds;
  windows.delete(win.id);
  windows.set(win.id, win);
  if (windows.size > MAX_WINDOWS_PER_SESSION) windows.delete(windows.keys().next().value);
  return win;
}

function sensitive(element) {
  return (
    element.sensitive ||
    element.is_password ||
    element.isPassword ||
    element.password ||
    /password|contraseña|passcode|api[ _-]?key|clave de acceso/i.test(element.role + ' ' + element.label)
  );
}

function safeElement(element) {
  if (sensitive(element)) {
    return { role: element.role, element_index: element.element_index, sensitive: true };
  }
  return element;
}

function remember(tool, args, out, sessionId) {
  if (!out) return;
  if (tool === 'get_window_state') out.elements = (out.elements || []).map(safeElement);
  const store = sessionStore(sessionId);
  if (!store) return;
  const { windows } = store;
  const invalid = new Set(out.invalidated_snapshot_ids || []);
  for (const win of windows.values()) {
    if (invalid.has(win.snapshot)) invalidate(win);
  }
  if (tool === 'list_windows' && !args.on_screen_only && Array.isArray(out.windows)) {
    const live = new Set(out.windows.map((row) => row.window_id));
    for (const win of windows.values()) {
      if ((!args.pid || win.pid === args.pid) && !live.has(win.id)) windows.delete(win.id);
    }
  }
  for (const row of out.windows || []) recordWindow(windows, row);
  if (tool !== 'get_window_state') return;
  const win = recordWindow(windows, { ...out, title: out.window_title, bounds: out.window_bounds });
  invalidate(win);
  win.timedOut = out.truncation_reason === 'timeout';
  win.snapshot = out.snapshot_id;
  win.elements = new Map();
  for (const element of out.elements) {
    const token = element.element_token;
    if (!token) continue;
    win.snapshot ??= token.split(':')[0];
    if (token.split(':')[0] !== win.snapshot || win.elements.has(token)) {
      invalidate(win);
      throw new Error('La ventana devolvió identificadores incoherentes. Vuelve a leerla.');
    }
    const label = element.label && element.label !== element.value ? element.label : '';
    win.elements.set(token, { role: element.role, label: label?.slice(0, 256) });
  }
  let count = 0;
  for (const item of [...windows.values()].reverse()) {
    count += item.elements?.size || 0;
    if (count > MAX_ELEMENTS_PER_SESSION) invalidate(item);
  }
  return win;
}

function targetWindow(params, sessionId) {
  const windows = sessionStore(sessionId)?.windows;
  const { pid, window_id: id, element_token: token } = params;
  if (token !== undefined) {
    const matches = [...(windows?.values() || [])].filter((win) => win.elements?.has(token));
    if (
      matches.length !== 1 ||
      (id !== undefined && matches[0].id !== id) ||
      (pid !== undefined && matches[0].pid !== pid)
    ) {
      throw new Error('El control ya no identifica esa ventana. Vuelve a leerla con cua_window_state.');
    }
    return matches[0];
  }
  if (!windows) return null;
  if (id !== undefined) {
    const win = windows.get(id);
    if (win && pid !== undefined && win.pid !== pid) {
      throw new Error('El proceso no coincide con la ventana. Actualiza cua_list_windows.');
    }
    return win;
  }
  if (pid === undefined) return null;
  const matches = [...windows.values()].filter((win) => win.pid === pid);
  if (matches.length > 1) throw new Error('Hay varias ventanas. Especifica window_id o un element_token vigente.');
  return matches[0];
}

function score(element, query) {
  const label = String(element.label || '').toLowerCase();
  if (query && label === query) return 6;
  if (
    query &&
    (label.includes(query) ||
      String(element.value || '')
        .toLowerCase()
        .includes(query))
  )
    return 5;
  if (element.focused || element.has_keyboard_focus) return 4;
  if (element.selected || element.value || /edit|textbox/i.test(element.role)) return 3;
  if (element.enabled !== false && element.actions?.length) return 2;
  return label ? 1 : 0;
}

function compactElement(item) {
  const row = { ...item };
  delete row.frame;
  delete row.screenshot_frame;
  delete row.depth;
  if (JSON.stringify(row).length <= 2500) return row;
  row.truncated = true;
  delete row.actions;
  for (const field of ['label', 'value']) {
    if (JSON.stringify(row[field] ?? '').length > 900) {
      delete row[field];
      row[field + '_truncated'] = true;
    }
  }
  return row;
}

function pageOf(win, header, elements, offset) {
  const result = { ...header, projection_truncated: true, elements: [] };
  const cursor = crypto.randomBytes(16).toString('hex');
  result.next_cursor = cursor;
  let size = JSON.stringify(result).length;
  while (offset < elements.length) {
    const element = elements[offset];
    size += JSON.stringify(element).length + 1;
    if (size > MAX_RESULT_CHARS) break;
    result.elements.push(element);
    offset += 1;
  }
  if (!result.elements.length && elements.length) throw new Error('El control excede el límite de lectura. Usa query.');
  if (offset < elements.length && win?.snapshot) {
    if (!win.page) {
      const timer = setTimeout(() => dropPage(win), 60_000).unref();
      win.page = { header, elements, timer, expires: Date.now() + 60_000 };
    }
    win.page.cursor = cursor;
    win.page.offset = offset;
  } else {
    delete result.next_cursor;
    if (win) dropPage(win);
    if (result.elements.length === elements.length && !elements.some((item) => item.truncated)) {
      delete result.projection_truncated;
    }
  }
  return result;
}

function readPage(win, params) {
  const page = win?.page;
  if (
    !page ||
    params.pid !== win.pid ||
    params.window_id !== win.id ||
    page.cursor !== params.cursor ||
    Date.now() >= page.expires ||
    Object.keys(params).some((key) => !['pid', 'window_id', 'cursor'].includes(key))
  ) {
    throw new Error('Página caducada o incompatible. Usa pid, window_id y cursor de la misma lectura.');
  }
  return pageOf(win, { ...page.header, cached: true }, page.elements, page.offset);
}

function projectRead(win, out, query) {
  delete out._note;
  delete out.escalation;
  if (win?.timedOut) {
    out.note =
      'Lectura incompleta por tiempo. La siguiente lectura de esta ventana tendrá hasta 5 s. No deduzcas ausencia.';
  }
  if (JSON.stringify(out).length <= MAX_RESULT_CHARS) return out;
  const {
    elements,
    pid,
    window_id,
    window_title,
    app_name,
    window_bounds,
    snapshot_id,
    truncated,
    truncation_reason,
    elements_complete,
    degraded,
    degraded_reason,
    total_element_count,
    returned_element_count,
    window_rect,
    image,
    note,
  } = out;
  const header = {
    pid,
    window_id,
    window_title,
    app_name,
    window_bounds,
    snapshot_id,
    truncated,
    truncation_reason,
    elements_complete,
    degraded,
    degraded_reason,
    total_element_count,
    returned_element_count,
    window_rect,
    image,
    note,
  };
  const term = String(query || '')
    .trim()
    .toLowerCase();
  const ranked = elements.map((item) => ({ item, rank: score(item, term) })).sort((a, b) => b.rank - a.rank);
  return pageOf(
    win,
    header,
    ranked.map(({ item }) => compactElement(item)),
    0,
  );
}

function clear() {
  for (const store of stores.values()) {
    for (const win of store.windows.values()) dropPage(win);
  }
  stores.clear();
}

module.exports = { clear, dropPage, invalidate, projectRead, readPage, remember, sameWindow, targetWindow };
