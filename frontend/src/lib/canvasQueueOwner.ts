const LOCAL_OWNER = '__local__';
const OWNER_PREFIX = 'antares:canvas:pending-owner:';
let currentUser: string | null = null;

function ownershipError(message: string): Error {
  const error = new Error(message);
  error.name = 'CanvasOwnershipError';
  return error;
}

export function isCanvasOwnershipError(error: unknown): boolean {
  return error instanceof Error && error.name === 'CanvasOwnershipError';
}

export function setCanvasQueueUser(userId: string | null): void {
  currentUser = userId;
  if (!userId) return;
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index);
    if (!key || !key.startsWith(OWNER_PREFIX) || localStorage.getItem(key) !== LOCAL_OWNER) continue;
    try {
      localStorage.setItem(key, userId);
    } catch {
      console.warn('No se pudo asociar una operación pendiente de Canvas a la cuenta actual.');
    }
  }
}

function ownerKey(id: string): string {
  return OWNER_PREFIX + id;
}

export function assertCanvasOperationOwner(id: string, userId: string, pending = true): void {
  const owner = localStorage.getItem(ownerKey(id));
  if (owner === LOCAL_OWNER) {
    if (pending) {
      throw ownershipError('No se conoce la cuenta de esta operación de Canvas. Se conserva localmente sin sincronizar.');
    }
  } else if (pending && !owner) {
    throw ownershipError('No se conoce la cuenta de esta operación de Canvas. Se conserva localmente sin sincronizar.');
  }
  if ((owner && owner !== LOCAL_OWNER && owner !== userId) || (currentUser && currentUser !== userId)) {
    throw ownershipError('La operación pendiente de Canvas pertenece a otra cuenta.');
  }
}

export function bindCanvasOperation(id: string, alreadyPending: boolean): void {
  const owner = localStorage.getItem(ownerKey(id));
  if (owner === LOCAL_OWNER) {
    if (currentUser) localStorage.setItem(ownerKey(id), currentUser);
    return;
  }
  if (owner !== null) {
    if (currentUser) assertCanvasOperationOwner(id, currentUser);
    return;
  }
  if (alreadyPending) return;
  localStorage.setItem(ownerKey(id), currentUser ?? LOCAL_OWNER);
}

export function releaseCanvasOperation(id: string): void {
  localStorage.removeItem(ownerKey(id));
}
