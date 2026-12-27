import { bindCanvasOperation, isCanvasOwnershipError, releaseCanvasOperation } from '../../../lib/canvasQueueOwner';
import { reportFrontendError } from '../../../utils/observability';
import { notifyPushHealth } from './pushHealth';

const PENDING_DELETES_KEY = 'antares:canvas:pending-deletes';
const PENDING_PUSHES_KEY = 'antares:canvas:pending-pushes';
const localDeletesInFlight = new Set<string>();
let deleteIndex: { raw: string; ids: string[]; members: ReadonlySet<string> } = {
  raw: '[]', ids: [], members: new Set(),
};

export type CanvasPushOptions = { forceResurrect?: boolean };

type PendingCanvasPush = {
  id: string;
  options?: CanvasPushOptions;
  waitingForConflict?: true;
};

function readPendingCanvasDeletes() {
  const raw = localStorage.getItem(PENDING_DELETES_KEY) ?? '[]';
  if (raw === deleteIndex.raw) return deleteIndex;
  const ids: unknown = JSON.parse(raw);
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
    throw new Error('El registro de borrados pendientes de Canvas es inválido');
  }
  deleteIndex = { raw, ids, members: new Set(ids) };
  return deleteIndex;
}

export function pendingCanvasDeleteIds(): ReadonlySet<string> {
  return readPendingCanvasDeletes().members;
}

export function pendingCanvasDeletes(readyOnly = false): string[] {
  const { ids } = readPendingCanvasDeletes();
  return readyOnly ? ids.filter((id) => !localDeletesInFlight.has(id)) : ids.slice();
}

function bindPendingOperation(id: string, pushes: PendingCanvasPush[]): void {
  bindCanvasOperation(id, pendingCanvasDeleteIds().has(id) || pushes.some((item) => item.id === id));
}

export function recordPendingCanvasDelete(id: string, localPending = false): void {
  const ids = pendingCanvasDeletes();
  const pushes = pendingCanvasPushes();
  savePendingWrite(() => {
    bindPendingOperation(id, pushes);
    localStorage.setItem(PENDING_DELETES_KEY, JSON.stringify([...new Set([...ids, id])]));
  });
  if (localPending) localDeletesInFlight.add(id);
  else localDeletesInFlight.delete(id);
}

function readPushConflictState(item: object): true | undefined {
  return 'waitingForConflict' in item && item.waitingForConflict === true ? true : undefined;
}

export function pendingCanvasPushes(): PendingCanvasPush[] {
  const queue = readCanvasPushQueue();
  if (!queue) throw new Error('No se puede consultar la cola local de Canvas.');
  return queue;
}

function reportQueueFailure() {
  notifyPushHealth(true);
  reportFrontendError({ kind: 'storage_error', view: 'canvas.push', name: 'PendingQueueUnavailable' });
}

function savePendingWrite(action: () => void): void {
  try {
    action();
  } catch (error) {
    if (isCanvasOwnershipError(error)) throw error;
    reportQueueFailure();
    throw new Error('No se pudo guardar la cola de sincronización de Canvas.');
  }
}

export function readCanvasPushQueue(): PendingCanvasPush[] | null {
  let raw;
  try {
    raw = localStorage.getItem(PENDING_PUSHES_KEY);
  } catch {
    reportQueueFailure();
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(parsed)) throw new Error('Cola inválida');
    return parsed.map(parsePendingPush);
  } catch {
    reportQueueFailure();
    throw new Error('La cola de sincronización de Canvas tiene un formato inválido. Se conserva la copia original.');
  }
}

function parsePendingPush(item: unknown): PendingCanvasPush {
  if (!item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string' || !item.id.trim()) {
    throw new Error('Falta el identificador del documento.');
  }
  const push: PendingCanvasPush = { id: item.id, waitingForConflict: readPushConflictState(item) };
  if (!('options' in item)) return push;
  const options = item.options;
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('Opciones inválidas');
  if (!('forceResurrect' in options)) return push;
  if (typeof options.forceResurrect !== 'boolean') throw new Error('Opción de restauración inválida');
  return { ...push, options: { forceResurrect: options.forceResurrect } };
}

function updatePendingCanvasPushes(id: string, push?: PendingCanvasPush): void {
  const queue = pendingCanvasPushes();
  const pending = queue.filter((item) => item.id !== id);
  if (push) pending.push(push);
  savePendingWrite(() => {
    if (push) bindPendingOperation(id, queue);
    if (pending.length) localStorage.setItem(PENDING_PUSHES_KEY, JSON.stringify(pending));
    else localStorage.removeItem(PENDING_PUSHES_KEY);
  });
}

export function recordPendingCanvasPush(push: PendingCanvasPush): void {
  updatePendingCanvasPushes(push.id, push);
}

function releaseIfIdle(id: string): void {
  const pushes = readCanvasPushQueue();
  if (pushes && !pushes.some((item) => item.id === id) && !pendingCanvasDeleteIds().has(id)) {
    releaseCanvasOperation(id);
  }
}

export function clearPendingCanvasPush(id: string): void {
  updatePendingCanvasPushes(id);
  releaseIfIdle(id);
}

export function clearPendingCanvasDelete(id: string): void {
  const remaining = pendingCanvasDeletes().filter((pending) => pending !== id);
  if (remaining.length) localStorage.setItem(PENDING_DELETES_KEY, JSON.stringify(remaining));
  else localStorage.removeItem(PENDING_DELETES_KEY);
  localDeletesInFlight.delete(id);
  releaseIfIdle(id);
}
