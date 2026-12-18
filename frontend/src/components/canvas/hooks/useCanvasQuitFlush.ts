import { useEffect, useRef, type MutableRefObject } from 'react';
import { api, onNotify } from '../../../api';
import { acknowledgeCanvasFlush, registerCanvasFlushOwner } from '../../../utils/ackCanvasFlush';
import { reportFrontendEvent } from '../../../utils/observability';
import type { CanvasHistoryHandle } from './useCanvasHistory';
import type { useCanvasDocumentWrites } from './useCanvasDocumentWrites';
import type { CanvasDocument } from '../types';
import {
  collectImageRefsFromHistory,
  collectImageRefsFromLayers,
  pinImageRefs,
  serializeDocumentImages,
  serializeHistorySteps,
} from '../utils/imageBlobStore';

interface UseCanvasQuitFlushOptions {
  history: CanvasHistoryHandle;
  editingLayerId: string | null;
  commitInlineEdit: () => void;
  commitPageLayersGesture: () => void;
  onPanelCommitLive: () => void;
  onSave: (options?: { silent?: boolean }) => Promise<boolean>;
  trackDocumentWrite: ReturnType<typeof useCanvasDocumentWrites>['trackDocumentWrite'];
  panelBaselineRef: MutableRefObject<CanvasDocument | null>;
  gestureBaselineRef: MutableRefObject<CanvasDocument | null>;
  renameBaselineRef: MutableRefObject<CanvasDocument | null>;
  isOpenDirty: () => boolean;
}

async function saveQuitFallback(history: CanvasHistoryHandle): Promise<boolean> {
  const document = history.documentRef.current;
  const revision = history.revisionRef.current;
  const { past, future } = history;
  const unpin = pinImageRefs([
    ...collectImageRefsFromLayers(document.layers),
    ...collectImageRefsFromHistory(past),
    ...collectImageRefsFromHistory(future),
  ]);
  try {
    const serialized = await serializeDocumentImages(document);
    const [serializedPast, serializedFuture] = await Promise.all([
      serializeHistorySteps(past),
      serializeHistorySteps(future),
    ]);
    const results = await Promise.allSettled([
      api.canvasSave(serialized, { slim: true }),
      api.canvasSaveHistory(document.id, serializedPast, serializedFuture),
    ]);
    if (results.some((result) => result.status === 'rejected')) return false;
    if (history.documentRef.current.id !== document.id || history.revisionRef.current !== revision) return false;
    history.markSaved();
    return true;
  } finally {
    unpin();
  }
}

function reportFlushFailure(reason: string) {
  reportFrontendEvent({ event: 'canvas.quit_flush', level: 'ERROR', outcome: 'failed', reason });
  return false;
}

export function useCanvasQuitFlush({
  history,
  editingLayerId,
  commitInlineEdit,
  commitPageLayersGesture,
  onPanelCommitLive,
  onSave,
  trackDocumentWrite,
  panelBaselineRef,
  gestureBaselineRef,
  renameBaselineRef,
  isOpenDirty,
}: UseCanvasQuitFlushOptions): void {
  const flushRef = useRef<() => Promise<boolean>>(async () => true);
  const isOpenDirtyRef = useRef(isOpenDirty);
  isOpenDirtyRef.current = isOpenDirty;

  useEffect(() => {
    flushRef.current = async () => {
      const startedAt = Date.now();
      type FlushFailure =
        | 'onSave_failed'
        | 'canvas_save_failed'
        | 'panel_commit_failed'
        | 'gesture_commit_failed'
        | 'inline_edit_failed'
        | 'rename_commit_failed';
      let flushFailed: FlushFailure | undefined;
      let commitFailed: FlushFailure | undefined;
      try {
        if (panelBaselineRef.current) onPanelCommitLive();
      } catch {
        commitFailed = 'panel_commit_failed';
      }
      try {
        if (gestureBaselineRef.current) commitPageLayersGesture();
      } catch {
        commitFailed ??= 'gesture_commit_failed';
      }
      try {
        if (editingLayerId) commitInlineEdit();
      } catch {
        commitFailed ??= 'inline_edit_failed';
      }
      try {
        const baseline = renameBaselineRef.current;
        if (baseline) {
          renameBaselineRef.current = null;
          if (baseline.name !== history.document.name) {
            history.commitFromBaseline(baseline);
          }
        }
      } catch {
        commitFailed ??= 'rename_commit_failed';
      }
      flushFailed = commitFailed;

      if (isOpenDirtyRef.current()) {
        let saveOk: boolean;
        try {
          saveOk = await onSave({ silent: true });
        } catch {
          saveOk = false;
        }
        if (!saveOk) flushFailed ??= 'onSave_failed';

        if (history.hasUnsavedEditsRef.current) {
          const saved = await trackDocumentWrite(history.documentRef.current.id, () => saveQuitFallback(history));
          flushFailed = saved ? commitFailed : 'canvas_save_failed';
        }
      }
      reportFrontendEvent({
        event: 'canvas.quit_flush',
        level: flushFailed ? 'ERROR' : 'INFO',
        outcome: flushFailed ? 'failed' : 'success',
        durationMs: Date.now() - startedAt,
        reason: flushFailed,
      });
      return !flushFailed;
    };
  }, [
    commitInlineEdit,
    commitPageLayersGesture,
    editingLayerId,
    history,
    onPanelCommitLive,
    onSave,
    trackDocumentWrite,
    panelBaselineRef,
    gestureBaselineRef,
    renameBaselineRef,
  ]);

  useEffect(() => {
    const release = registerCanvasFlushOwner();
    const unsubscribe = onNotify(async (method) => {
      if (method !== 'app.flush-canvas-before-quit') return;
      const saved = await flushRef.current().catch(() => reportFlushFailure('canvas_flush_failed'));
      try {
        await acknowledgeCanvasFlush(saved);
      } catch {
        reportFlushFailure('canvas_ack_failed');
      }
    });
    return () => {
      unsubscribe();
      release();
    };
  }, []);
}
