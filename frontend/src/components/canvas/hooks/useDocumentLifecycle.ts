import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { api, apiRetryAfterMs } from '../../../api';
import { queueCanvasCloudDelete, queueCanvasCloudPush } from '../sync/cloudQueue';
import { recordPendingCanvasDelete } from '../sync/pendingCloudOperations';
import { isNewer } from '../sync/syncCompare';
import { normalizeDocument, type CanvasDocument, type CanvasDocumentSummary } from '../types';
import {
  applySavedDocumentKeepingImages,
  collectImageRefsFromHistory,
  collectImageRefsFromLayers,
  hydrateDocumentImages,
  hydrateHistorySteps,
  pinImageRefs,
  serializeDocumentImages,
  serializeHistorySteps,
} from '../utils/imageBlobStore';
import type { CanvasHistoryHandle } from './useCanvasHistory';
import { useCanvasDocumentWrites } from './useCanvasDocumentWrites';
import { reportFrontendError, reportFrontendEvent } from '../../../utils/observability';
import { errorMessage } from '@/utils/errors';

function logCloudPersistFailure(): void {
  reportFrontendEvent({
    event: 'canvas.push',
    level: 'WARN',
    outcome: 'failed',
    reason: 'cloud_push_failed',
    view: 'canvas',
  });
}

interface DocumentSnapshot {
  documentId: string;
  revision: number;
}

const HISTORY_PERSIST_DELAY_MS = 500;
const HISTORY_PERSIST_RETRY_DELAY_MS = 1_500;
const HISTORY_PERSIST_MAX_RETRIES = 2;

interface UseDocumentLifecycleOptions {
  history: CanvasHistoryHandle;
  refreshList: () => Promise<void>;
  flashStatus: (message: string, ms?: number) => void;
  setStatus: (message: string | null) => void;
  setSelectedIds: (ids: string[]) => void;
  setPageIndex: (index: number) => void;
  setDocs: (docs: CanvasDocumentSummary[]) => void;
  resetViewportPan: () => void;

  dismissedRemoteAtRef: MutableRefObject<string | null>;

  historyReadyRef: MutableRefObject<boolean>;

  restoreGenerationRef: MutableRefObject<number>;
}


export function useDocumentLifecycle({
  history,
  refreshList,
  flashStatus,
  setStatus,
  setSelectedIds,
  setPageIndex,
  setDocs,
  resetViewportPan,
  dismissedRemoteAtRef,
  historyReadyRef,
  restoreGenerationRef,
}: UseDocumentLifecycleOptions) {
  const captureCurrentSnapshot = useCallback(
    (): DocumentSnapshot => ({
      documentId: history.documentRef.current.id,
      revision: history.revisionRef.current,
    }),
    [history.documentRef, history.revisionRef],
  );
  const isCurrentSnapshot = useCallback(
    ({ documentId, revision }: DocumentSnapshot) =>
      history.documentRef.current.id === documentId && history.revisionRef.current === revision,
    [history.documentRef, history.revisionRef],
  );


  const docSwitchLockRef = useRef(false);
  const withDocSwitchLock = useCallback(async (fn: () => Promise<void>) => {
    if (docSwitchLockRef.current) return;
    docSwitchLockRef.current = true;
    try {
      await fn();
    } finally {
      docSwitchLockRef.current = false;
    }
  }, []);

  const lastSavedHistorySigRef = useRef('');
  const lastSaveRetryAfterMsRef = useRef<number | null>(null);
  const { beginDeletion, trackDocumentWrite, writeHistoryOnce } = useCanvasDocumentWrites();

  const markHistoryPersisted = useCallback(
    (docId: string) => {

      lastSavedHistorySigRef.current = `${docId}:${history.revisionRef.current}`;
    },
    [history.revisionRef],
  );

  const persistHistoryStacks = useCallback(
    async (docId: string, past: typeof history.past, future: typeof history.future) => {
      const unpin = pinImageRefs([
        ...collectImageRefsFromHistory(past),
        ...collectImageRefsFromHistory(future),
      ]);
      try {
        const [serializedPast, serializedFuture] = await Promise.all([
          serializeHistorySteps(past),
          serializeHistorySteps(future),
        ]);
        await api.canvasSaveHistory(docId, serializedPast, serializedFuture);
      } finally {
        unpin();
      }
    },
    [],
  );

  const warnHistoryPersistFailed = useCallback((err: unknown) => {
    reportFrontendEvent({
      event: 'storage.local',
      level: 'WARN',
      outcome: 'degraded',
      reason: 'history_persist_failed',
      view: 'canvas',
    });
    reportFrontendError({
      kind: 'storage_error',
      view: 'canvas.history',
      name: err instanceof Error ? err.name : 'StorageError',
      message: errorMessage(err, String(err)),
    });
  }, []);

  const hydratePersistedHistory = useCallback(
    async (past: typeof history.past, future: typeof history.future) =>
      Promise.all([hydrateHistorySteps(past), hydrateHistorySteps(future)]),
    [],
  );


  const saveCurrentDocument = useCallback(async (): Promise<{
    current: boolean;
    saved: CanvasDocument;
    histPersistOk: boolean;
    document: CanvasDocument;
    past: typeof history.past;
    future: typeof history.future;
  }> => {
    const document = history.documentRef.current;
    const past = history.past;
    const future = history.future;
    const snapshot = captureCurrentSnapshot();
    const unpin = pinImageRefs([
      ...collectImageRefsFromLayers(document.layers),
      ...collectImageRefsFromHistory(past),
      ...collectImageRefsFromHistory(future),
    ]);
    try {
      const serialized = await serializeDocumentImages(document);
      const signature = `${snapshot.documentId}:${snapshot.revision}`;
      const historyAlreadyPersisted = lastSavedHistorySigRef.current === signature;
      const [saveResult, historyResult] = await Promise.allSettled([
        api.canvasSave(serialized, { slim: true }),
        historyAlreadyPersisted
          ? Promise.resolve(true)
          : writeHistoryOnce(signature, () => persistHistoryStacks(document.id, past, future))
              .then(() => true)
              .catch((err) => {
                warnHistoryPersistFailed(err);
                return false;
              }),
      ]);
      if (saveResult.status === 'rejected') throw saveResult.reason;
      if (historyResult.status === 'rejected') throw historyResult.reason;
      const savedRes = saveResult.value;
      const histPersistOk = historyResult.value;
      const saved = normalizeDocument({ ...serialized, ...savedRes.document });
      const current = isCurrentSnapshot(snapshot);
      if (current) {
        void Promise.resolve(queueCanvasCloudPush(saved)).catch(logCloudPersistFailure);
        if (histPersistOk) markHistoryPersisted(document.id);
      }
      return { current, saved, histPersistOk, document, past, future };
    } finally {
      unpin();
    }
  }, [captureCurrentSnapshot, history.documentRef, history.future, history.past, isCurrentSnapshot, markHistoryPersisted, persistHistoryStacks, warnHistoryPersistFailed, writeHistoryOnce]);


  const openDocumentWithHistory = useCallback(
    async (id: string, source?: DocumentSnapshot): Promise<boolean> => {
      const [getRes, hist] = await Promise.all([api.canvasGet(id), api.canvasGetHistory(id)]);
      const doc = normalizeDocument(getRes.document as CanvasDocument);
      const hydrated = await hydrateDocumentImages(doc);
      if (source && !isCurrentSnapshot(source)) return false;
      const restoreGeneration = ++restoreGenerationRef.current;
      historyReadyRef.current = false;
      history.replaceDocument(hydrated);
      const target = captureCurrentSnapshot();
      try {
        if (hist.past?.length || hist.future?.length) {
          const [past, future] = await hydratePersistedHistory(hist.past, hist.future);
          if (
            restoreGenerationRef.current === restoreGeneration &&
            isCurrentSnapshot(target)
          ) {
            history.restoreHistory(past, future);
          }
        }
      } catch (err) {
        reportFrontendEvent({
          event: 'storage.local',
          level: 'WARN',
          outcome: 'degraded',
          reason: 'history_restore_failed',
          view: 'canvas',
        });
      } finally {
        if (restoreGenerationRef.current === restoreGeneration) {
          historyReadyRef.current = true;
        }
      }
      return true;
    },
    [captureCurrentSnapshot, history, historyReadyRef, hydratePersistedHistory, isCurrentSnapshot, restoreGenerationRef],
  );


  useEffect(() => {
    if (!historyReadyRef.current) return;
    if (history.isPersisted() && !history.past.length && !history.future.length) return;
    const docId = history.document.id;
    if (!docId) return;
    const sig = `${docId}:${history.revision}`;
    if (lastSavedHistorySigRef.current === sig) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const persist = (attempt: number): void => {
      if (cancelled || lastSavedHistorySigRef.current === sig) return;
      const pending = trackDocumentWrite(docId, () =>
        writeHistoryOnce(sig, () => persistHistoryStacks(docId, history.past, history.future)));
      pending
        ?.then(() => {
          if (cancelled) return;
          const currentSig = `${history.documentRef.current.id}:${history.revisionRef.current}`;
          if (currentSig === sig) lastSavedHistorySigRef.current = sig;
        })
        .catch((err) => {
          warnHistoryPersistFailed(err);
          if (!cancelled && attempt < HISTORY_PERSIST_MAX_RETRIES) {
            const delay = Math.max(HISTORY_PERSIST_RETRY_DELAY_MS, apiRetryAfterMs(err) ?? 0);
            retryTimer = setTimeout(() => persist(attempt + 1), delay);
          }
        });
    };
    timer = setTimeout(() => persist(0), HISTORY_PERSIST_DELAY_MS);
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (retryTimer !== undefined) clearTimeout(retryTimer);
    };
  }, [
    history.document.id,
    history.isPersisted,
    history.documentRef,
    history.past,
    history.future,
    history.revision,
    history.revisionRef,
    historyReadyRef,
    persistHistoryStacks,
    trackDocumentWrite,
    warnHistoryPersistFailed,
    writeHistoryOnce,
  ]);

  const save = useCallback(
    async (opts?: { silent?: boolean }): Promise<boolean> => {
      lastSaveRetryAfterMsRef.current = null;
      try {
        const { current, saved, histPersistOk, document, past, future } = await saveCurrentDocument();
        if (!current) return false;


        const forEditor = applySavedDocumentKeepingImages(document, saved);
        history.replaceDocument(forEditor);
        history.restoreHistory(past, future, histPersistOk);
        history.markSaved();

        const dismissed = dismissedRemoteAtRef.current;
        if (!dismissed || (saved.updatedAt && isNewer(saved.updatedAt, dismissed))) {
          dismissedRemoteAtRef.current = null;
        }
        await refreshList();
        if (histPersistOk) markHistoryPersisted(document.id);
        if (!opts?.silent) flashStatus('Guardado');
        return true;
      } catch (err) {
        lastSaveRetryAfterMsRef.current = apiRetryAfterMs(err);
        if (!opts?.silent) flashStatus(errorMessage(err, 'Error al guardar'));
        return false;
      }
    },
    [applySavedDocumentKeepingImages, dismissedRemoteAtRef, flashStatus, history, isNewer, lastSaveRetryAfterMsRef, markHistoryPersisted, refreshList, saveCurrentDocument],
  );

  const onSave = useCallback(
    (opts?: Parameters<typeof save>[0]) =>
      trackDocumentWrite(history.documentRef.current.id, () => save(opts)) ?? Promise.resolve(false),
    [history.documentRef, save, trackDocumentWrite],
  );

  const onOpenDoc = useCallback(
    async (id: string) => {
      if (!id || id === history.document.id) return;
      await withDocSwitchLock(async () => {
        try {
          if (!history.isPersisted() && !(await saveCurrentDocument()).current) {
            setStatus('Se hicieron cambios mientras se guardaba. Repite la acción para cambiar de documento.');
            return;
          }
          const source = captureCurrentSnapshot();
          if (!(await openDocumentWithHistory(id, source))) {
            setStatus('Se hicieron cambios mientras se cargaba. Repite la acción para cambiar de documento.');
            return;
          }
          setSelectedIds([]);
          setPageIndex(0);
          resetViewportPan();
          await refreshList();
        } catch (err) {
          setStatus(errorMessage(err, 'Error al abrir'));
        }
      });
    },
    [
      history,
      withDocSwitchLock,
      captureCurrentSnapshot,
      saveCurrentDocument,
      openDocumentWithHistory,
      refreshList,
      setStatus,
      setSelectedIds,
      setPageIndex,
      resetViewportPan,
    ],
  );

  const onNew = useCallback(
    async (mutate?: (doc: CanvasDocument) => CanvasDocument) => {
      await withDocSwitchLock(async () => {
        try {
          if (!history.isPersisted() && !(await saveCurrentDocument()).current) {
            setStatus('Se hicieron cambios mientras se guardaba. Repite la acción para crear un documento.');
            return;
          }
          const source = captureCurrentSnapshot();
          const res = await api.canvasCreate('Sin título');
          const doc = normalizeDocument(res.document as CanvasDocument);
          let hydrated = await hydrateDocumentImages(doc);
          if (mutate) hydrated = normalizeDocument(mutate(hydrated));
          if (!isCurrentSnapshot(source)) {
            setStatus('Se hicieron cambios mientras se creaba. Repite la acción para crear un documento.');
            return;
          }
          history.replaceDocument(hydrated, Boolean(mutate));
          setSelectedIds([]);
          setPageIndex(0);
          resetViewportPan();
          await refreshList();
          void Promise.resolve(queueCanvasCloudPush(hydrated)).catch(logCloudPersistFailure);
        } catch (err) {
          setStatus(errorMessage(err, 'Error al crear'));
        }
      });
    },
    [
      history,
      withDocSwitchLock,
      captureCurrentSnapshot,
      isCurrentSnapshot,
      saveCurrentDocument,
      refreshList,
      setStatus,
      setSelectedIds,
      setPageIndex,
      resetViewportPan,
    ],
  );

  const onDuplicate = useCallback(
    async () => {
      await withDocSwitchLock(async () => {
        try {
          if (!history.isPersisted() && !(await saveCurrentDocument()).current) {
            setStatus('Se hicieron cambios mientras se guardaba. Repite la acción para duplicar el documento.');
            return;
          }
          const source = captureCurrentSnapshot();
          const res = await api.canvasDuplicate(source.documentId);
          const dup = normalizeDocument(res.document as CanvasDocument);
          const hydrated = await hydrateDocumentImages(dup);
          if (!isCurrentSnapshot(source)) {
            setStatus('Se hicieron cambios mientras se duplicaba. Repite la acción para duplicar el documento.');
            return;
          }
          history.replaceDocument(hydrated);
          setSelectedIds([]);
          setPageIndex(0);
          await refreshList();
          flashStatus('Duplicado');
          void Promise.resolve(queueCanvasCloudPush(dup)).catch(logCloudPersistFailure);
        } catch (err) {
          setStatus(errorMessage(err, 'Error al duplicar'));
        }
      });
    },
    [
      history,
      withDocSwitchLock,
      captureCurrentSnapshot,
      isCurrentSnapshot,
      saveCurrentDocument,
      refreshList,
      flashStatus,
      setStatus,
      setSelectedIds,
      setPageIndex,
    ],
  );

  const onDeleteDoc = useCallback(
    async () => {
      await withDocSwitchLock(async () => {
        const deletedId = history.documentRef.current.id;
        const { settledWrites, release } = beginDeletion(deletedId);
        try {
          recordPendingCanvasDelete(deletedId, true);
          if (settledWrites) await settledWrites;
          try {
            await api.canvasDelete(deletedId);
          } finally {
            void Promise.resolve(queueCanvasCloudDelete(deletedId)).catch(logCloudPersistFailure);
          }
          const list = await api.canvasList();
          if (list.documents.length) {
            await openDocumentWithHistory(list.documents[0].id);
            setDocs(list.documents);
          } else {
            const created = await api.canvasCreate('Sin título');
            const doc = normalizeDocument(created.document as CanvasDocument);
            history.replaceDocument(await hydrateDocumentImages(doc));
            setDocs([{ id: doc.id, name: doc.name, updatedAt: doc.updatedAt }]);
            void Promise.resolve(queueCanvasCloudPush(doc)).catch(logCloudPersistFailure);
          }
          setSelectedIds([]);
          setPageIndex(0);
          resetViewportPan();
          flashStatus('Documento eliminado');
        } catch (err) {
          setStatus(errorMessage(err, 'Error al eliminar'));
        } finally {
          release();
        }
      });
    },
    [
      history,
      beginDeletion,
      withDocSwitchLock,
      openDocumentWithHistory,
      refreshList,
      flashStatus,
      setStatus,
      setSelectedIds,
      setPageIndex,
      setDocs,
      resetViewportPan,
    ],
  );

  return { onSave, onOpenDoc, onNew, onDuplicate, onDeleteDoc, lastSaveRetryAfterMsRef, trackDocumentWrite };
}
