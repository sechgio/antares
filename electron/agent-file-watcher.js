'use strict';

// Vigilante de carpetas para triggers file_changed: un fs.watch por carpeta
// con encargos pendientes, sincronizado con el estado durable. Cada archivo se
// despacha cuando deja de cambiar y con su versión (tamaño y fecha), así la
// bandeja no encola dos veces la misma versión ni un archivo a medio copiar.
// Al activar una rutina se guarda el inventario de la carpeta; al reabrir la
// app se compara con él y solo se encolan las versiones nuevas.

const fs = require('node:fs');
const path = require('node:path');
const { bridge, shared, ctx } = require('./agent-shared');
const { matchesTrigger, normalizePath } = require('./agent-triggers');
const { isActiveTask } = require('./agent-task-utils');

const SETTLE_MS = 1500;
const SETTLE_ATTEMPTS = 200;

const watchers = new Map(); // carpeta normalizada -> { watcher, folder }
const settling = new Map(); // archivo normalizado -> temporizador
let stopped = false;
let syncVersion = 0;

function dropWatcher(key) {
  const entry = watchers.get(key);
  if (!entry) return;
  try {
    entry.watcher.close();
  } catch (err) {
    void err;
  }
  watchers.delete(key);
}

function fileVersion(stat) {
  return `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
}

// Devuelve la versión del archivo o null si no existe o sigue abierto en
// exclusiva por quien lo copia (Windows responde EBUSY).
async function readVersion(full) {
  try {
    const stat = await fs.promises.stat(full);
    if (!stat.isFile()) return { gone: true };
    const handle = await fs.promises.open(full, 'r');
    await handle.close();
    return { version: fileVersion(stat) };
  } catch (err) {
    return err?.code === 'EBUSY' ? { busy: true } : { gone: true };
  }
}

// Espera a que dos lecturas seguidas devuelvan la misma versión antes de
// encolar: el Bot nunca revisa un PDF que todavía se está copiando.
function settle(full, previous = null, attempts = 0) {
  const key = normalizePath(full);
  clearTimeout(settling.get(key));
  const timer = setTimeout(async () => {
    if (settling.get(key) !== timer) return;
    settling.delete(key);
    if (stopped) return;
    const { version, gone } = await readVersion(full);
    if (gone) return;
    if (!version || version !== previous) {
      if (attempts < SETTLE_ATTEMPTS) settle(full, version ?? null, attempts + 1);
      return;
    }
    require('./agent-tasks')
      .fireEvent({ type: 'file_changed', path: full, at: Date.now(), version })
      .catch((err) => console.warn('[agent] trigger file_changed falló:', err?.message));
  }, SETTLE_MS);
  timer.unref?.();
  settling.set(key, timer);
}

function handleEvent(folder, filename) {
  if (stopped || !filename) return;
  const name = String(filename);
  if (!name || name.includes('..')) return;
  settle(path.join(folder, name));
}

function ensureWatcher(folder) {
  const key = normalizePath(folder);
  if (watchers.has(key) || stopped) return false;
  try {
    const watcher = fs.watch(folder, { persistent: false }, (_eventType, filename) => handleEvent(folder, filename));
    watcher.on('error', () => dropWatcher(key));
    watchers.set(key, { watcher, folder });
    return true;
  } catch (err) {
    console.warn('[agent] no se pudo vigilar la carpeta del trigger:', err?.message);
    return false;
  }
}

async function authorizedFolder(task) {
  if (!task.field_report) return true;
  const { folder, binding } = task.field_report;
  try {
    await bridge('agent_internal_field_report', { action: 'check', session_id: task.session_id, folder, binding });
    return true;
  } catch {
    return false;
  }
}

// Inventario del primer nivel de la carpeta: ruta normalizada -> versión.
async function inventory(folder) {
  const files = new Map();
  let entries;
  try {
    entries = await fs.promises.readdir(folder, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = path.join(folder, entry.name);
    try {
      files.set(normalizePath(full), { full, version: fileVersion(await fs.promises.stat(full)) });
    } catch (err) {
      void err;
    }
  }
  return files;
}

function matching(task, files) {
  return [...files.values()].filter(({ full }) =>
    matchesTrigger(task.trigger, { type: 'file_changed', path: full }),
  );
}

// La rutina recién activada adopta lo que ya hay en la carpeta como procesado;
// las versiones de rutinas que ya no están pendientes se descartan.
async function recordInventories(state, doc, tasks) {
  const fresh = tasks.filter((task) => !doc?.file_versions?.[task.id]);
  const gone = (tasksById, id) => !tasksById?.[id] || !isActiveTask(tasksById[id]);
  const stale = Object.keys(doc?.file_versions ?? {}).filter((id) => gone(doc.tasks, id));
  if (!fresh.length && !stale.length) return;
  const baselines = new Map();
  for (const task of fresh) {
    const files = matching(task, await inventory(task.trigger.path));
    baselines.set(task.id, Object.fromEntries(files.map(({ full, version }) => [normalizePath(full), version])));
  }
  await state.harness.commit(async (tx) => {
    const current = await tx.doc(state.TasksDoc);
    current.file_versions ||= {};
    for (const id of stale) if (gone(current.tasks, id)) delete current.file_versions[id];
    for (const [id, versions] of baselines)
      if (current.tasks?.[id]?.status === 'pending' && !current.file_versions[id]) current.file_versions[id] = versions;
  }, ctx());
}

// Al empezar a vigilar una carpeta, encola los archivos cuya versión no figura
// en el registro de alguna rutina: los que llegaron con la app cerrada.
async function catchUp(state, folder) {
  const doc = await state.harness.snapshot(state.TasksDoc, ctx());
  const tasks = Object.values(doc?.tasks ?? {}).filter(
    (task) =>
      task?.status === 'pending' &&
      task.trigger?.type === 'file_changed' &&
      normalizePath(task.trigger.path) === normalizePath(folder) &&
      doc.file_versions?.[task.id],
  );
  if (!tasks.length) return;
  const files = await inventory(folder);
  const pending = new Set();
  for (const task of tasks)
    for (const { full, version } of matching(task, files))
      if (doc.file_versions[task.id][normalizePath(full)] !== version) pending.add(full);
  for (const full of pending) if (!stopped) settle(full, files.get(normalizePath(full)).version);
}

async function watchedTasks(doc) {
  const tasks = [];
  for (const task of Object.values(doc?.tasks ?? {})) {
    if (task?.status !== 'pending' || task.trigger?.type !== 'file_changed') continue;
    if (await authorizedFolder(task)) tasks.push(task);
  }
  return tasks;
}

async function syncWatchers() {
  const state = shared.state;
  if (!state || stopped) return;
  const version = ++syncVersion;
  let doc;
  try {
    doc = await state.harness.snapshot(state.TasksDoc, ctx());
  } catch (err) {
    void err;
    return;
  }
  const tasks = await watchedTasks(doc);
  const needed = new Map(tasks.map((task) => [normalizePath(task.trigger.path), task.trigger.path]));
  if (version !== syncVersion) return;
  await recordInventories(state, doc, tasks);
  if (version !== syncVersion) return;
  for (const key of [...watchers.keys()]) if (!needed.has(key)) dropWatcher(key);
  for (const folder of needed.values())
    if (ensureWatcher(folder))
      catchUp(state, folder).catch((err) => console.warn('[agent] revisión de pendientes falló:', err?.message));
}

function clearSettling() {
  for (const timer of settling.values()) clearTimeout(timer);
  settling.clear();
}

function stop() {
  stopped = true;
  syncVersion += 1;
  clearSettling();
  for (const key of [...watchers.keys()]) dropWatcher(key);
}

function reset() {
  clearSettling();
  for (const key of [...watchers.keys()]) dropWatcher(key);
  stopped = false;
}

module.exports = { syncWatchers, stop, reset, _watchers: watchers };
