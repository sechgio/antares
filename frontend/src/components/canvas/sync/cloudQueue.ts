import type { CanvasDocument } from '../types';
import { recordPendingCanvasDelete, recordPendingCanvasPush, type CanvasPushOptions } from './pendingCloudOperations';

export async function queueCanvasCloudPush(
  doc: CanvasDocument,
  options?: CanvasPushOptions,
): Promise<void> {
  recordPendingCanvasPush({ id: doc.id, options });
  return import('./canvasCloudSync').then((m) => m.queueCanvasCloudPush(doc, options));
}

export function queueCanvasCloudDelete(id: string): Promise<void> {
  recordPendingCanvasDelete(id);
  return import('./canvasCloudSync').then((m) => m.queueCanvasCloudDelete(id));
}

export function discardCanvasCloudPush(id: string, isCurrent: () => boolean): Promise<void> {
  return import('./canvasCloudSync').then((m) => {
    if (isCurrent()) m.discardCanvasCloudPush(id);
  });
}
