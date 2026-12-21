let currentUser: string | null = null;

export function setCanvasQueueUser(userId: string | null): void {
  currentUser = userId;
}

function ownerKey(id: string): string {
  return 'antares:canvas:pending-owner:' + id;
}

export function assertCanvasOperationOwner(id: string, userId: string, pending = true): void {
  const owner = localStorage.getItem(ownerKey(id));
  if (pending && !owner) {
    throw new Error('No se conoce la cuenta de esta operación de Canvas. Se conserva localmente sin sincronizar.');
  }
  if ((owner && owner !== userId) || (currentUser && currentUser !== userId)) {
    throw new Error('La operación pendiente de Canvas pertenece a otra cuenta.');
  }
}

export function bindCanvasOperation(id: string, alreadyPending: boolean): void {
  if (alreadyPending || localStorage.getItem(ownerKey(id)) !== null) {
    if (currentUser) assertCanvasOperationOwner(id, currentUser);
    return;
  }
  if (currentUser) localStorage.setItem(ownerKey(id), currentUser);
}

export function releaseCanvasOperation(id: string): void {
  localStorage.removeItem(ownerKey(id));
}
