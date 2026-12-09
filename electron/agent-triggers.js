'use strict';

// Núcleo puro de automatización por eventos: evaluación de triggers y bandeja
// idempotente durable. Un mismo evento no puede lanzar dos veces el mismo
// encargo aunque el proceso se reinicie a mitad de la entrega.

const EXTERNAL_TYPES = new Set(['email_received', 'drive_file_added', 'webhook']);
const TASK_TYPES = new Set(['task_completed', 'task_result_new', 'task_result_verified']);
const TRIGGER_TYPES = new Set(['file_changed', 'sheet_row_added', ...TASK_TYPES, ...EXTERNAL_TYPES]);
const MAX_INBOX_ENTRIES = 500;
const MAX_ACTIVATIONS_PER_HOUR = 10;

function validWebhookPath(path) {
  return (
    typeof path === 'string' && path.length <= 200 && /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*(?![\s\S])/.test(path)
  );
}

function sheetKeyIndex(range, keyColumn) {
  const columns = /^([A-Z]{1,3})(?:[1-9]\d*)?(?::([A-Z]{1,3})(?:[1-9]\d*)?)?$/i.exec(
    range.slice(range.lastIndexOf('!') + 1),
  );
  if (!columns || !/^[A-Z]{1,3}$/.test(keyColumn)) return -1;
  const number = (letters) => [...letters.toUpperCase()].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0);
  const index = number(keyColumn) - number(columns[1]);
  return index >= 0 && number(keyColumn) <= number(columns[2] || columns[1]) ? index : -1;
}

function validateTrigger(trigger) {
  if (!trigger || typeof trigger !== 'object' || Array.isArray(trigger))
    throw new Error('El trigger debe ser un objeto');
  if (!TRIGGER_TYPES.has(trigger.type)) throw new Error('Tipo de trigger no soportado');
  if (trigger.type === 'webhook') {
    if (!validWebhookPath(trigger.path)) throw new Error('Indica una ruta de webhook como /pedidos');
    return { type: trigger.type, path: trigger.path };
  }
  if (EXTERNAL_TYPES.has(trigger.type)) {
    const { type, provider } = trigger;
    if (provider !== 'google' && provider !== 'microsoft') throw new Error('Elige Google o Microsoft');
    if (type === 'email_received') {
      const query = typeof trigger.query === 'string' ? trigger.query.trim() : '';
      if (!query || query.length > 500 || /[\x00-\x1f\x7f]/.test(query))
        throw new Error('Indica un filtro de correo válido');
      return { type, provider, query };
    }
    const folder_id = typeof trigger.folder_id === 'string' ? trigger.folder_id.trim() : '';
    const id = provider === 'google' ? /^[\w-]{5,200}$/ : /^[\w!.-]{3,200}$/;
    if (!id.test(folder_id)) throw new Error('Indica un ID de carpeta válido');
    return { type, provider, folder_id };
  }
  if (trigger.type === 'file_changed') {
    if (typeof trigger.path !== 'string' || !trigger.path.trim())
      throw new Error('El trigger de archivo necesita una carpeta');
    if (trigger.pattern !== undefined && (typeof trigger.pattern !== 'string' || trigger.pattern.length > 200))
      throw new Error('El patrón del trigger no es válido');
  }
  if (TASK_TYPES.has(trigger.type)) {
    if (typeof trigger.task_id !== 'string' || !trigger.task_id.trim())
      throw new Error('El trigger necesita la tarea origen');
    return { type: trigger.type, task_id: trigger.task_id.trim() };
  }
  if (trigger.type === 'sheet_row_added') {
    const { spreadsheet_id, range, key_column } = trigger;
    if (typeof spreadsheet_id !== 'string' || !/^[A-Za-z0-9_-]{5,200}$/.test(spreadsheet_id.trim()))
      throw new Error('Indica el ID de la hoja en spreadsheet_id');
    const keyColumn = typeof key_column === 'string' ? key_column.trim().toUpperCase() : '';
    if (typeof range !== 'string' || range.length > 500 || sheetKeyIndex(range.trim(), keyColumn) < 0)
      throw new Error('Indica un rango A1 y la letra de la columna clave, por ejemplo Hoja1!B2:D con key_column B');
    return { type: trigger.type, spreadsheet_id: spreadsheet_id.trim(), range: range.trim(), key_column: keyColumn };
  }
  return {
    type: trigger.type,
    ...(trigger.path ? { path: trigger.path.trim() } : {}),
    ...(trigger.pattern ? { pattern: trigger.pattern.trim() } : {}),
    ...(trigger.task_id ? { task_id: trigger.task_id.trim() } : {}),
  };
}

function normalizePath(value) {
  return String(value || '')
    .replace(/[\\/]+/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase();
}

function matchesPattern(name, pattern) {
  if (!pattern) return true;
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i').test(name);
}

function matchesTrigger(trigger, event) {
  if (!trigger || !event || trigger.type !== event.type) return false;
  if (trigger.type === 'file_changed') {
    const folder = normalizePath(trigger.path);
    const file = normalizePath(event.path);
    if (!file.startsWith(`${folder}/`)) return false;
    const name = file.slice(folder.length + 1);
    if (name.includes('/')) return false; // solo el nivel directo: recursión explícita queda fuera de la v1
    return matchesPattern(name, trigger.pattern || '');
  }
  if (TASK_TYPES.has(trigger.type)) return [event.task_id, event.origin_task_id].includes(trigger.task_id);
  if (EXTERNAL_TYPES.has(trigger.type)) {
    if (trigger.type === 'webhook') return trigger.path === event.path;
    return (
      trigger.provider === event.provider &&
      (trigger.type === 'email_received' ? trigger.query === event.query : trigger.folder_id === event.folder_id)
    );
  }
  if (trigger.type === 'sheet_row_added') {
    return (
      trigger.spreadsheet_id === event.spreadsheet_id &&
      trigger.range === event.range &&
      trigger.key_column === event.key_column
    );
  }
  return false;
}

// Clave estable de deduplicación: mismo trigger, mismo evento, mismo minuto de
// observación para archivos (un editor puede emitir ráfagas) y entrega única
// por ciclo de vida de la tarea origen.
function dedupeKey(trigger, event) {
  if (trigger.type === 'file_changed') {
    const minute = Math.floor(Number(event.at || 0) / 60000);
    return `file:${normalizePath(event.path)}:${minute}`;
  }
  if (TASK_TYPES.has(trigger.type)) return taskEventKey(event);
  if (EXTERNAL_TYPES.has(trigger.type)) return `${trigger.type}:${event.id}`;
  if (trigger.type === 'sheet_row_added') return `${trigger.spreadsheet_id}:${trigger.range}:${event.rowKey}`;
  return null;
}

function taskEventKey(event) {
  return event.run_id ? `${event.type}:${event.run_id}` : `task:${event.task_id}:${event.cycle || 0}`;
}

function inboxEntry(trigger, event, taskId) {
  return {
    key: dedupeKey(trigger, event),
    trigger_type: trigger.type,
    task_id: taskId,
    event_at: Number(event.at || Date.now()),
    first_seen_at: Date.now(),
    payload_hash: null,
  };
}

// Inserta en la bandeja si la clave no existe. Devuelve la entrada nueva o
// null cuando el evento ya fue entregado: la ejecución es idempotente aunque
// el watcher reemita o el proceso se reinicie entre el evento y el encargo.
function inboxAccept(inbox, entry, activations) {
  const items = Array.isArray(inbox) ? inbox : [];
  if (items.some((item) => item.key === entry.key && item.task_id === entry.task_id)) return { accepted: null, items };
  if (activations?.length >= MAX_ACTIVATIONS_PER_HOUR) return { accepted: null, items, limited: true };
  const next = [...items, entry].slice(-MAX_INBOX_ENTRIES);
  return { accepted: entry, items: next };
}

module.exports = {
  validateTrigger,
  matchesTrigger,
  dedupeKey,
  inboxEntry,
  inboxAccept,
  TRIGGER_TYPES,
  TASK_TYPES,
  EXTERNAL_TYPES,
  validWebhookPath,
  normalizePath,
  matchesPattern,
  sheetKeyIndex,
};
