const PENDING_DELETES_KEY = 'antares:canvas:pending-deletes';
const PENDING_PUSHES_KEY = 'antares:canvas:pending-pushes';
const localDeletesInFlight = new Set<string>();
let deleteIndex: { raw: string; ids: string[]; members: ReadonlySet<string> } = {
  raw: '[]', ids: [], members: new Set(),
};

type PendingCanvasPush = {
  id: string;
  options?: { forceResurrect?: boolean };
  waitingForConflict?: true;
};

function readPendingCanvasDeletes() {
  const raw = localStorage.getItem(PENDING_DELETES_KEY) || '[]';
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

export function recordPendingCanvasDelete(id: string, localPending = false): void {
  localStorage.setItem(PENDING_DELETES_KEY, JSON.stringify([...new Set([...pendingCanvasDeletes(), id])]));
  if (localPending) localDeletesInFlight.add(id);
  else localDeletesInFlight.delete(id);
}

function readPushConflictState(item: object): true | undefined {
  return 'waitingForConflict' in item && item.waitingForConflict === true ? true : undefined;
}

export function pendingCanvasPushes(): PendingCanvasPush[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PENDING_PUSHES_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item: unknown): PendingCanvasPush[] => {
      if (!item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string') return [];
      const push: PendingCanvasPush = { id: item.id, waitingForConflict: readPushConflictState(item) };
      if (!('options' in item) || item.options === undefined) return [push];
      const options = item.options;
      if (!options || typeof options !== 'object') return [];
      if (!('forceResurrect' in options)) return [push];
      if (typeof options.forceResurrect !== 'boolean') return [];
      return [{ ...push, options: { forceResurrect: options.forceResurrect } }];
    });
  } catch {
    return [];
  }
}

function persistPendingCanvasPushes(pending: PendingCanvasPush[]): void {
  try {
    if (pending.length) localStorage.setItem(PENDING_PUSHES_KEY, JSON.stringify(pending));
    else localStorage.removeItem(PENDING_PUSHES_KEY);
  } catch {}
}

export function recordPendingCanvasPush(push: PendingCanvasPush): void {
  persistPendingCanvasPushes([...pendingCanvasPushes().filter((item) => item.id !== push.id), push]);
}

export function clearPendingCanvasPush(id: string): void {
  persistPendingCanvasPushes(pendingCanvasPushes().filter((item) => item.id !== id));
}

export function clearPendingCanvasDelete(id: string): void {
  const remaining = pendingCanvasDeletes().filter((pending) => pending !== id);
  if (remaining.length) localStorage.setItem(PENDING_DELETES_KEY, JSON.stringify(remaining));
  else localStorage.removeItem(PENDING_DELETES_KEY);
  localDeletesInFlight.delete(id);
}
