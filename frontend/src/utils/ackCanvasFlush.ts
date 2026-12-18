function requireAcceptedFlush(response: unknown): void {
  if (!response || typeof response !== 'object' || !('ok' in response) || response.ok !== true) {
    throw new Error('Electron no aceptó la confirmación de guardado de Canvas.');
  }
}

export async function acknowledgeCanvasFlush(saved?: boolean): Promise<void> {
  requireAcceptedFlush(await window.electronAPI?.canvasFlushAck?.(saved));
}

let canvasFlushOwners = 0;

export function registerCanvasFlushOwner(): () => void {
  canvasFlushOwners += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    canvasFlushOwners -= 1;
  };
}

export function hasCanvasFlushOwner(): boolean {
  return canvasFlushOwners > 0;
}
