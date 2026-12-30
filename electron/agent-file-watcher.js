'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { bridge, shared, ctx } = require('./agent-shared');
const { matchesTrigger, normalizePath } = require('./agent-triggers');
const { isActiveTask } = require('./agent-task-utils');

const SETTLE_MS = 1500;
const SETTLE_ATTEMPTS = 200;

const watchers = new Map();
const settling = new Map();
let stopped = false;
let syncVersion = 0;

function dropWatcher(key) {
  const entry = watchers.get(key);
  if (!entry) return;
  try {
    entry.watcher.close();
  } catch {
    console.warn('No se pudo cerrar el observador de archivos.');
  }
  watchers.delete(key);
}

function fileVersion(stat) {
  return `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
}

// @external(Windows) Abrir un archivo en uso exclusivo falla con EBUSY.
async function readVersion(full) {
  try {
    const stat = await fs.promises.stat(full);
    if (!stat.isFile()) return { gone: true };
    const handle = await fs.promises.open(full, 'r');
    await handle.close();
    return { version: fileVersion(stat) };
  } catch (err) {
    if (err?.code === 'ENOENT') return { gone: true };
    if (err?.code !== 'EBUSY') console.warn('No se pudo leer la versión del archivo vigilado.');
    return { busy: true };
  }
}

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
      else console.error('Se agotó el plazo para comprobar el archivo vigilado.');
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
  const watcher = fs.watch(folder, { persistent: false }, (_eventType, filename) => handleEvent(folder, filename));
  watcher.on('error', () => {
    console.error('Se interrumpió la vigilancia de una carpeta.');
    dropWatcher(key);
    void syncWatchers().catch(() => console.warn('No se pudo reactivar la vigilancia.'));
  });
  watchers.set(key, { watcher, folder });
  return true;
}

async function authorizedFolder(task) {
  if (!task.field_report) return true;
  const { folder, binding } = task.field_report;
  try {
    await bridge('agent_internal_field_report', { action: 'check', session_id: task.session_id, folder, binding });
    return true;
  } catch {
    console.warn('No se activó la vigilancia porque no se pudo verificar el permiso de la carpeta.');
    return false;
  }
}

async function inventory(folder) {
  const files = new Map();
  const entries = await fs.promises.readdir(folder, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = path.join(folder, entry.name);
    try {
      files.set(normalizePath(full), { full, version: fileVersion(await fs.promises.stat(full)) });
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  return files;
}

function matching(task, files) {
  return [...files.values()].filter(({ full }) =>
    matchesTrigger(task.trigger, { type: 'file_changed', path: full }),
  );
}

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

async function pauseUnavailable(state, task) {
  await state.harness.commit(async (tx) => {
    const current = (await tx.doc(state.TasksDoc)).tasks[task.id];
    if (current?.status !== 'pending' || current.trigger?.path !== task.trigger.path) return;
    require('./agent-routine-safety').pauseTrigger(current, 'Revisa la carpeta vigilada y sus permisos antes de reanudar.');
  }, ctx());
}

async function watchedTasks(state, doc, issues) {
  const tasks = [];
  for (const task of Object.values(doc?.tasks ?? {})) {
    if (task?.status !== 'pending' || task.trigger?.type !== 'file_changed') continue;
    if (task.paused) continue;
    try {
      if (!(await authorizedFolder(task))) throw new Error('Sin autorización para vigilar la carpeta');
      const stat = await fs.promises.stat(task.trigger.path);
      if (!stat.isDirectory()) throw new Error('La ruta vigilada debe ser una carpeta');
      await fs.promises.access(task.trigger.path, fs.constants.R_OK);
      tasks.push(task);
    } catch (error) {
      await pauseUnavailable(state, task);
      issues.push(error);
    }
  }
  return tasks;
}

async function activateSchedule(result) {
  if (result.scheduled.trigger?.type !== 'file_changed') return result;
  try {
    await syncWatchers();
  } catch (error) {
    const { harness, TasksDoc } = shared.state;
    const task = (await harness.snapshot(TasksDoc, ctx())).tasks[result.scheduled.id];
    if (!task?.paused || task.field_report) throw error;
    return { scheduled: require('./agent-task-control').summarizeTask(task) };
  }
  return result;
}

async function syncWatchers() {
  const state = shared.state;
  if (!state || stopped) return;
  const version = ++syncVersion;
  const doc = await state.harness.snapshot(state.TasksDoc, ctx());
  const issues = [];
  const tasks = await watchedTasks(state, doc, issues);
  const needed = new Map(tasks.map((task) => [normalizePath(task.trigger.path), task.trigger.path]));
  if (version !== syncVersion) return;
  await recordInventories(state, doc, tasks);
  if (version !== syncVersion) return;
  for (const key of [...watchers.keys()]) if (!needed.has(key)) dropWatcher(key);
  for (const folder of needed.values()) {
    try {
      if (ensureWatcher(folder)) await catchUp(state, folder);
    } catch (error) {
      dropWatcher(normalizePath(folder));
      for (const task of tasks) {
        if (normalizePath(task.trigger.path) === normalizePath(folder)) await pauseUnavailable(state, task);
      }
      issues.push(error);
    }
  }
  if (issues.length) throw issues[0];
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

module.exports = { activateSchedule, syncWatchers, stop, reset, _watchers: watchers };
