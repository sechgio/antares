import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi, beforeEach } from 'vitest';
import { useRef } from 'react';
import type { SyncConflict, SyncResult } from '../sync/syncCompare';
import { useCanvasSync } from '../hooks/useCanvasSync';
import { createEmptyDocument } from '../types';

const { syncCanvasDocuments, pullCanvasDocument } = vi.hoisted(() => ({
  syncCanvasDocuments: vi.fn(),
  pullCanvasDocument: vi.fn(),
}));
const canvasGet = vi.fn<(id: unknown) => Promise<unknown>>();

const realtimeMock = vi.hoisted(() => {
  const state: {
    savedHandler?: (event: unknown) => void;
    presenceHandler?: (collaborators: unknown[]) => void;
    statusHandler?: (status: string) => void;
  } = {};
  const subscription = {
    updatePresence: vi.fn(async () => true),
    close: vi.fn(async () => {}),
  };
  const subscribeCanvasDocument = vi.fn((_documentId: string, _presence: unknown, handlers: {
    onSaved: (event: unknown) => void;
    onPresence: (collaborators: unknown[]) => void;
    onStatus: (status: string) => void;
  }) => {
    state.savedHandler = handlers.onSaved;
    state.presenceHandler = handlers.onPresence;
    state.statusHandler = handlers.onStatus;
    handlers.onStatus('live');
    return subscription;
  });
  return {
    state,
    subscription,
    getCanvasPresenceIdentity: vi.fn(async () => ({
      userId: 'user-1',
      displayName: 'Ana',
      mode: 'viewing' as const,
    })),
    subscribeCanvasDocument,
  };
});

vi.mock('../sync/canvasCloudSync', () => ({
  syncCanvasDocuments,
  pullCanvasDocument,
}));

vi.mock('../sync/canvasRealtime', () => ({
  getCanvasPresenceIdentity: realtimeMock.getCanvasPresenceIdentity,
  subscribeCanvasDocument: realtimeMock.subscribeCanvasDocument,
}));

vi.mock('../utils/imageBlobStore', () => ({
  hydrateDocumentImages: vi.fn(async (doc: unknown) => doc),
  serializeDocumentImages: vi.fn(async (doc: unknown) => doc),
  clearBlobStore: vi.fn(),
  releaseImageBlob: vi.fn(),
  getBlobUrl: vi.fn((v: string) => v),
  getThumbnailUrl: vi.fn((v: string) => v),
}));

describe('useCanvasSync conflict handling', () => {
  beforeAll(async () => {
    await import('../sync/canvasCloudSync');
  });

  beforeEach(() => {
    syncCanvasDocuments.mockReset();
    pullCanvasDocument.mockReset();
    canvasGet.mockReset();
    const bridge = window.electronAPI;
    if (!bridge) throw new Error('Falta el puente IPC de pruebas');
    const { invoke } = bridge;
    const bridgeInvoke = vi.spyOn(bridge, 'invoke').mockImplementation((method, params) =>
      method === 'canvas_get' ? canvasGet(params?.id) : invoke(method, params),
    );
    realtimeMock.getCanvasPresenceIdentity.mockClear();
    realtimeMock.subscribeCanvasDocument.mockClear();
    realtimeMock.subscription.updatePresence.mockClear();
    realtimeMock.subscription.close.mockClear();
    realtimeMock.state.savedHandler = undefined;
    realtimeMock.state.presenceHandler = undefined;
    realtimeMock.state.statusHandler = undefined;
    pullCanvasDocument.mockResolvedValue({ kind: 'unchanged' });
    return () => { bridgeInvoke.mockRestore(); };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('refreshes successful pulls and reports a partial pull error', async () => {
    syncCanvasDocuments.mockResolvedValue({ pulled: 4, pushed: 0, deletedLocal: 0, skipped: false, pushErrors: 0, pullErrors: 1 });
    const refreshList = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => {
      const historyDocRef = useRef(createEmptyDocument('Local'));
      return useCanvasSync({ historyDocRef, isOpenDirty: () => false, refreshList, replaceDocument: vi.fn() });
    });
    await act(async () => { await result.current.runCloudSync(); });
    expect(refreshList).toHaveBeenCalled();
    expect(result.current.syncStatus).toBe('error');
    expect(result.current.syncing).toBe(false);
  });

  it('finishes syncing without waiting for conflict resolution', async () => {
    const localDoc = createEmptyDocument('Local');
    localDoc.id = 'doc-1';
    localDoc.updatedAt = '2026-07-31T10:00:00.000Z';
    const remoteDoc = { ...localDoc, name: 'Remote', updatedAt: '2026-07-31T11:00:00.000Z' };
    const conflict: SyncConflict = {
      localDoc,
      remoteDoc,
      localUpdatedAt: localDoc.updatedAt!,
      remoteUpdatedAt: remoteDoc.updatedAt!,
    };

    syncCanvasDocuments.mockResolvedValue({
      pulled: 0,
      pushed: 0,
      deletedLocal: 0,
      skipped: false,
      pushErrors: 0,
      conflict,
    });

    const onConflict = vi.fn();
    const refreshList = vi.fn().mockResolvedValue(undefined);
    const replaceDocument = vi.fn();

    const { result } = renderHook(() => {
      const historyDocRef = useRef(localDoc);
      const openDirtyRef = useRef(true);
      return useCanvasSync({
        historyDocRef,
        isOpenDirty: () => openDirtyRef.current,
        refreshList,
        replaceDocument,
        onConflict,
      });
    });

    await act(async () => {
      await result.current.runCloudSync();
    });

    await waitFor(() => {
      expect(onConflict).toHaveBeenCalledWith(conflict);
    });
    await waitFor(() => {
      expect(result.current.syncing).toBe(false);
    });
    expect(replaceDocument).not.toHaveBeenCalled();
    expect(syncCanvasDocuments).toHaveBeenCalledWith(
      expect.objectContaining({
        openDocumentId: 'doc-1',
        openDocument: localDoc,
        openDirty: true,
      }),
    );
  });

  it('surfaces conflict when reloadOpenId is set but doc dirtied mid-sync', async () => {
    const localDoc = createEmptyDocument('Local');
    localDoc.id = 'doc-1';
    localDoc.updatedAt = '2026-07-31T10:00:00.000Z';
    const remoteDoc = { ...localDoc, name: 'Remote', updatedAt: '2026-07-31T11:00:00.000Z' };

    const openDirtyRef = { current: false };
    syncCanvasDocuments.mockImplementation(async () => {
      openDirtyRef.current = true;
      return {
        pulled: 1,
        pushed: 0,
        deletedLocal: 0,
        skipped: false,
        pushErrors: 0,
        reloadOpenId: 'doc-1',
      };
    });
    canvasGet.mockResolvedValue({ document: remoteDoc });

    const onConflict = vi.fn();
    const replaceDocument = vi.fn();

    const { result } = renderHook(() => {
      const historyDocRef = useRef(localDoc);
      return useCanvasSync({
        historyDocRef,
        isOpenDirty: () => openDirtyRef.current,
        refreshList: vi.fn().mockResolvedValue(undefined),
        replaceDocument,
        onConflict,
      });
    });

    await act(async () => {
      await result.current.runCloudSync();
    });

    await waitFor(() => {
      expect(onConflict).toHaveBeenCalledWith(
        expect.objectContaining({
          localDoc,
          remoteDoc: expect.objectContaining({ name: 'Remote' }),
          remoteUpdatedAt: remoteDoc.updatedAt,
        }),
      );
    });
    expect(replaceDocument).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(result.current.syncing).toBe(false);
    });
  });

  it('clears syncing when followUp result is skipped', async () => {
    const localDoc = createEmptyDocument('Local');
    localDoc.id = 'doc-1';

    let followUp: ((r: unknown) => void) | undefined;
    syncCanvasDocuments.mockImplementation(async (opts: { followUp?: (r: unknown) => void }) => {
      followUp = opts.followUp;
      return {
        pulled: 0,
        pushed: 0,
        deletedLocal: 0,
        skipped: true,
        reason: 'sync-in-flight',
        pushErrors: 0,
      };
    });

    const { result } = renderHook(() => {
      const historyDocRef = useRef(localDoc);
      const openDirtyRef = useRef(false);
      return useCanvasSync({
        historyDocRef,
        isOpenDirty: () => openDirtyRef.current,
        refreshList: vi.fn().mockResolvedValue(undefined),
        replaceDocument: vi.fn(),
      });
    });

    await act(async () => {
      void result.current.runCloudSync();
    });

    await waitFor(() => {
      expect(result.current.syncing).toBe(true);
    });

    await act(async () => {
      followUp?.({
        pulled: 0,
        pushed: 0,
        deletedLocal: 0,
        skipped: true,
        reason: 'no-session',
        pushErrors: 0,
      });
    });

    await waitFor(() => {
      expect(result.current.syncing).toBe(false);
      expect(result.current.syncStatus).toBe('idle');
    });
  });

  it('keeps syncing status until coalesced followUp finishes', async () => {
    const localDoc = createEmptyDocument('Local');
    localDoc.id = 'doc-1';

    let followUp: ((r: unknown) => void) | undefined;
    syncCanvasDocuments.mockImplementation(async (opts: { followUp?: (r: unknown) => void }) => {
      followUp = opts.followUp;
      return {
        pulled: 0,
        pushed: 0,
        deletedLocal: 0,
        skipped: true,
        reason: 'sync-in-flight',
        pushErrors: 0,
      };
    });

    const refreshList = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => {
      const historyDocRef = useRef(localDoc);
      const openDirtyRef = useRef(false);
      return useCanvasSync({
        historyDocRef,
        isOpenDirty: () => openDirtyRef.current,
        refreshList,
        replaceDocument: vi.fn(),
      });
    });

    await act(async () => {
      void result.current.runCloudSync();
    });

    await waitFor(() => {
      expect(result.current.syncStatus).toBe('syncing');
      expect(result.current.syncing).toBe(true);
    });

    await act(async () => {
      followUp?.({
        pulled: 0,
        pushed: 0,
        deletedLocal: 0,
        skipped: false,
        pushErrors: 0,
      });
    });

    await waitFor(() => {
      expect(result.current.syncStatus).toBe('synced');
      expect(result.current.syncing).toBe(false);
    });
  });

  it('registers focus listener only when active', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const localDoc = createEmptyDocument('Local');
    localDoc.id = 'doc-1';

    const { rerender, unmount } = renderHook(
      ({ active }: { active: boolean }) => {
        const historyDocRef = useRef(localDoc);
        const openDirtyRef = useRef(false);
        return useCanvasSync({
          historyDocRef,
          isOpenDirty: () => openDirtyRef.current,
          refreshList: vi.fn(),
          replaceDocument: vi.fn(),
          active,
        });
      },
      { initialProps: { active: true } },
    );

    expect(addSpy).toHaveBeenCalledWith('focus', expect.any(Function));
    const focusHandler = addSpy.mock.calls.find((c) => c[0] === 'focus')?.[1];

    addSpy.mockClear();
    rerender({ active: false });
    expect(removeSpy).toHaveBeenCalledWith('focus', focusHandler);
    expect(addSpy.mock.calls.some((c) => c[0] === 'focus')).toBe(false);

    unmount();
    addSpy.mockRestore();
    removeSpy.mockRestore();
  });

  it('does not open a Realtime channel before the document is ready', async () => {
    const localDoc = createEmptyDocument('Local');
    localDoc.id = 'doc-1';

    const { rerender } = renderHook(
      ({ ready }: { ready: boolean }) => {
        const historyDocRef = useRef(localDoc);
        const openDirtyRef = useRef(false);
        return useCanvasSync({
          historyDocRef,
          isOpenDirty: () => openDirtyRef.current,
          refreshList: vi.fn().mockResolvedValue(undefined),
          replaceDocument: vi.fn(),
          documentId: 'doc-1',
          documentReady: ready,
        });
      },
      { initialProps: { ready: false } },
    );

    await Promise.resolve();
    expect(realtimeMock.subscribeCanvasDocument).not.toHaveBeenCalled();
    rerender({ ready: true });
    await waitFor(() => expect(realtimeMock.subscribeCanvasDocument).toHaveBeenCalledWith(
      'doc-1',
      expect.objectContaining({ userId: 'user-1', mode: 'viewing' }),
      expect.any(Object),
    ));
  });

  it('coalesces saved events and applies one clean remote snapshot', async () => {
    vi.useFakeTimers();
    const localDoc = createEmptyDocument('Local');
    localDoc.id = 'doc-1';
    const remoteDoc = { ...localDoc, name: 'Remote', updatedAt: '2026-08-31T12:00:00.000Z' };
    const replaceDocument = vi.fn();
    const onRemoteDocumentApplied = vi.fn();
    pullCanvasDocument.mockResolvedValue({
      kind: 'applied',
      document: remoteDoc,
      remoteUpdatedAt: remoteDoc.updatedAt,
    });

    renderHook(() => {
      const historyDocRef = useRef(localDoc);
      const openDirtyRef = useRef(false);
      return useCanvasSync({
        historyDocRef,
        isOpenDirty: () => openDirtyRef.current,
        refreshList: vi.fn().mockResolvedValue(undefined),
        replaceDocument,
        documentId: 'doc-1',
        documentReady: true,
        onRemoteDocumentApplied,
      });
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(realtimeMock.state.savedHandler).toBeDefined();
    act(() => {
      realtimeMock.state.savedHandler?.({
        type: 'document_saved',
        documentId: 'doc-1',
        updatedAt: '2026-08-31T11:00:00.000Z',
        updatedBy: 'user-2',
      });
      realtimeMock.state.savedHandler?.({
        type: 'document_saved',
        documentId: 'doc-1',
        updatedAt: '2026-08-31T12:00:00.000Z',
        updatedBy: 'user-3',
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    expect(pullCanvasDocument).toHaveBeenCalledTimes(1);
    expect(pullCanvasDocument).toHaveBeenCalledWith('doc-1', {
      localDocument: localDoc,
      openDirty: false,
      getOpenState: expect.any(Function),
    });
    expect(replaceDocument).toHaveBeenCalledWith(remoteDoc);
    expect(onRemoteDocumentApplied).toHaveBeenCalledWith(remoteDoc);
  });

  it('keeps a dirty editor in conflict when a remote snapshot arrives', async () => {
    const localDoc = createEmptyDocument('Local');
    localDoc.id = 'doc-1';
    const remoteDoc = { ...localDoc, name: 'Remote', updatedAt: '2026-08-31T12:00:00.000Z' };
    const onConflict = vi.fn();
    pullCanvasDocument.mockResolvedValue({
      kind: 'conflict',
      conflict: {
        localDoc,
        remoteDoc,
        localUpdatedAt: localDoc.updatedAt || '',
        remoteUpdatedAt: remoteDoc.updatedAt || '',
      },
    });

    renderHook(() => {
      const historyDocRef = useRef(localDoc);
      const openDirtyRef = useRef(true);
      return useCanvasSync({
        historyDocRef,
        isOpenDirty: () => openDirtyRef.current,
        refreshList: vi.fn().mockResolvedValue(undefined),
        replaceDocument: vi.fn(),
        onConflict,
        documentId: 'doc-1',
        documentReady: true,
        openDirty: true,
      });
    });

    await waitFor(() => expect(realtimeMock.state.savedHandler).toBeDefined());
    realtimeMock.state.savedHandler?.({
      type: 'document_saved',
      documentId: 'doc-1',
      updatedAt: '2026-08-31T12:00:00.000Z',
      updatedBy: 'user-2',
    });
    await waitFor(() => expect(onConflict).toHaveBeenCalledWith(expect.objectContaining({ remoteDoc })));
  });

  it('ignores Realtime invalidations during the guarded bootstrap', async () => {
    const localDoc = createEmptyDocument('Local');
    localDoc.id = 'doc-1';
    pullCanvasDocument.mockResolvedValue({ kind: 'unchanged' });

    renderHook(() => {
      const historyDocRef = useRef(localDoc);
      const openDirtyRef = useRef(false);
      return useCanvasSync({
        historyDocRef,
        isOpenDirty: () => openDirtyRef.current,
        refreshList: vi.fn().mockResolvedValue(undefined),
        replaceDocument: vi.fn(),
        documentId: 'doc-1',
        documentReady: true,
        initialGuarded: true,
      });
    });

    await waitFor(() => expect(realtimeMock.state.savedHandler).toBeDefined());
    realtimeMock.state.savedHandler?.({
      type: 'document_saved',
      documentId: 'doc-1',
      updatedAt: '2026-08-31T12:00:00.000Z',
      updatedBy: 'user-2',
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(pullCanvasDocument).not.toHaveBeenCalled();
  });

  it('updates Presence from editing to viewing without recreating the channel', async () => {
    const localDoc = createEmptyDocument('Local');
    localDoc.id = 'doc-1';
    const { rerender } = renderHook(
      ({ dirty }: { dirty: boolean }) => {
        const historyDocRef = useRef(localDoc);
        const openDirtyRef = useRef(dirty);
        openDirtyRef.current = dirty;
        return useCanvasSync({
          historyDocRef,
          isOpenDirty: () => openDirtyRef.current,
          refreshList: vi.fn().mockResolvedValue(undefined),
          replaceDocument: vi.fn(),
          documentId: 'doc-1',
          documentReady: true,
          openDirty: dirty,
        });
      },
      { initialProps: { dirty: true } },
    );

    await waitFor(() => expect(realtimeMock.subscribeCanvasDocument).toHaveBeenCalled());
    rerender({ dirty: false });
    await waitFor(() => expect(realtimeMock.subscription.updatePresence).toHaveBeenCalledWith({
      userId: 'user-1',
      displayName: 'Ana',
      mode: 'viewing',
    }));
    expect(realtimeMock.subscribeCanvasDocument).toHaveBeenCalledTimes(1);
  });

  function renderPresence() {
    const doc = createEmptyDocument('Local');
    return renderHook(({ id, dirty }) => useCanvasSync({
      historyDocRef: useRef(doc),
      isOpenDirty: () => dirty,
      refreshList: vi.fn(),
      replaceDocument: vi.fn(),
      documentId: id,
    }), { initialProps: { id: 'doc-1', dirty: false } });
  }

  it('ignores a failed presence update from a document that has already closed', async () => {
    let finish!: (updated: boolean) => void;
    realtimeMock.subscription.updatePresence.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { rerender, result } = renderPresence();
    await waitFor(() => expect(result.current.realtimeStatus).toBe('live'));
    rerender({ id: 'doc-1', dirty: true });
    expect(realtimeMock.subscription.updatePresence).toHaveBeenCalledOnce();
    rerender({ id: 'doc-2', dirty: false });
    await waitFor(() => expect(result.current.realtimeStatus).toBe('live'));
    expect(realtimeMock.subscription.close).toHaveBeenCalledOnce();
    await act(async () => finish(false));
    expect(result.current.realtimeStatus).toBe('live');
  });

  it('keeps the presence error through a successful pull until the mode is retried', async () => {
    vi.useFakeTimers();
    realtimeMock.subscription.updatePresence.mockResolvedValueOnce(false);
    const { rerender, result } = renderPresence();
    await act(async () => {});
    rerender({ id: 'doc-1', dirty: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(pullCanvasDocument).toHaveBeenCalledOnce();
    expect(result.current.realtimeStatus).toBe('error');
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(realtimeMock.subscription.updatePresence).toHaveBeenCalledTimes(2);
    expect(realtimeMock.subscription.updatePresence).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'editing' }));
    expect(result.current.realtimeStatus).toBe('live');
  });

  it('pulls once after the initial guarded bootstrap sees a live channel', async () => {
    vi.useFakeTimers();
    const localDoc = createEmptyDocument('Local');
    localDoc.id = 'doc-1';
    syncCanvasDocuments.mockResolvedValue({
      pulled: 0,
      pushed: 0,
      deletedLocal: 0,
      skipped: false,
      pushErrors: 0,
    });

    const { result } = renderHook(() => {
      const historyDocRef = useRef(localDoc);
      const openDirtyRef = useRef(false);
      return useCanvasSync({
        historyDocRef,
        isOpenDirty: () => openDirtyRef.current,
        refreshList: vi.fn().mockResolvedValue(undefined),
        replaceDocument: vi.fn(),
        documentId: 'doc-1',
        documentReady: true,
        initialGuarded: true,
      });
    });

    await act(async () => {
      await Promise.resolve();
      await result.current.runCloudSync(true);
      await vi.advanceTimersByTimeAsync(350);
    });

    expect(pullCanvasDocument).toHaveBeenCalledTimes(1);
    expect(pullCanvasDocument).toHaveBeenCalledWith('doc-1', expect.any(Object));
  });

  it('pulls once after a Realtime reconnect', async () => {
    vi.useFakeTimers();
    const localDoc = createEmptyDocument('Local');
    localDoc.id = 'doc-1';

    renderHook(() => {
      const historyDocRef = useRef(localDoc);
      const openDirtyRef = useRef(false);
      return useCanvasSync({
        historyDocRef,
        isOpenDirty: () => openDirtyRef.current,
        refreshList: vi.fn().mockResolvedValue(undefined),
        replaceDocument: vi.fn(),
        documentId: 'doc-1',
        documentReady: true,
      });
    });

    await act(async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(pullCanvasDocument).toHaveBeenCalledTimes(1);

    act(() => realtimeMock.state.statusHandler?.('error'));
    act(() => realtimeMock.state.statusHandler?.('live'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    expect(pullCanvasDocument).toHaveBeenCalledTimes(2);
  });

  it('does not deliver a stale pull conflict to the next document', async () => {
    const localDoc = createEmptyDocument('Local A');
    localDoc.id = 'doc-a';
    const nextDoc = createEmptyDocument('Local B');
    nextDoc.id = 'doc-b';
    let resolvePull!: (result: unknown) => void;
    pullCanvasDocument.mockImplementation(() => new Promise((resolve) => {
      resolvePull = resolve;
    }));
    const onConflict = vi.fn();

    const { rerender } = renderHook(
      ({ documentId, document }: { documentId: string; document: typeof localDoc }) => {
        const historyDocRef = useRef(document);
        const openDirtyRef = useRef(true);
        return useCanvasSync({
          historyDocRef,
          isOpenDirty: () => openDirtyRef.current,
          refreshList: vi.fn().mockResolvedValue(undefined),
          replaceDocument: vi.fn(),
          onConflict,
          documentId,
          documentReady: true,
          openDirty: true,
        });
      },
      { initialProps: { documentId: 'doc-a', document: localDoc } },
    );

    await waitFor(() => expect(realtimeMock.state.savedHandler).toBeDefined());
    realtimeMock.state.savedHandler?.({
      type: 'document_saved',
      documentId: 'doc-a',
      updatedAt: '2026-08-31T12:00:00.000Z',
      updatedBy: 'user-2',
    });
    await new Promise((resolve) => setTimeout(resolve, 400));

    rerender({ documentId: 'doc-b', document: nextDoc });
    resolvePull({
      kind: 'conflict',
      conflict: {
        localDoc,
        remoteDoc: { ...localDoc, name: 'Remote' },
        localUpdatedAt: localDoc.updatedAt || '',
        remoteUpdatedAt: '2026-08-31T12:00:00.000Z',
      },
    });
    await waitFor(() => expect(pullCanvasDocument).toHaveBeenCalled());

    expect(onConflict).not.toHaveBeenCalled();
  });

  it('retries a failed targeted pull without replacing the editor', async () => {
    vi.useFakeTimers();
    const localDoc = createEmptyDocument('Local');
    localDoc.id = 'doc-1';
    pullCanvasDocument
      .mockRejectedValueOnce(new Error('temporary network failure'))
      .mockResolvedValueOnce({ kind: 'unchanged' });

    renderHook(() => {
      const historyDocRef = useRef(localDoc);
      const openDirtyRef = useRef(false);
      return useCanvasSync({
        historyDocRef,
        isOpenDirty: () => openDirtyRef.current,
        refreshList: vi.fn().mockResolvedValue(undefined),
        replaceDocument: vi.fn(),
        documentId: 'doc-1',
        documentReady: true,
      });
    });

    await act(async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(350);
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(pullCanvasDocument).toHaveBeenCalledTimes(2);
  });

  it('drops a reloadOpenId meant for a doc that was switched mid-sync', async () => {
    const docA = createEmptyDocument('Local A');
    docA.id = 'doc-a';
    const docB = createEmptyDocument('Local B');
    docB.id = 'doc-b';
    const historyDocRef = { current: docA };
    const openDirtyRef = { current: false };
    const replaceDocument = vi.fn();

    syncCanvasDocuments.mockImplementation(async () => {
      historyDocRef.current = docB;
      return {
        pulled: 1,
        pushed: 0,
        deletedLocal: 0,
        skipped: false,
        pushErrors: 0,
        reloadOpenId: 'doc-a',
      };
    });

    const { result } = renderHook(() => useCanvasSync({
      historyDocRef,
      isOpenDirty: () => openDirtyRef.current,
      refreshList: vi.fn().mockResolvedValue(undefined),
      replaceDocument,
    }));

    await act(async () => {
      await result.current.runCloudSync();
    });

    expect(replaceDocument).not.toHaveBeenCalled();
    expect(canvasGet).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(result.current.syncing).toBe(false);
    });
  });

  it('drops a sync conflict meant for a doc that was switched mid-sync', async () => {
    const docA = createEmptyDocument('Local A');
    docA.id = 'doc-a';
    docA.updatedAt = '2026-07-31T10:00:00.000Z';
    const docB = createEmptyDocument('Local B');
    docB.id = 'doc-b';
    const remoteA = { ...docA, name: 'Remote A', updatedAt: '2026-07-31T11:00:00.000Z' };
    const historyDocRef = { current: docA };
    const openDirtyRef = { current: true };
    const replaceDocument = vi.fn();
    const onConflict = vi.fn();

    let resolveSync!: (value: SyncResult) => void;
    syncCanvasDocuments.mockImplementation(
      () => new Promise<SyncResult>((resolve) => { resolveSync = resolve; }),
    );

    const { result } = renderHook(() => useCanvasSync({
      historyDocRef,
      isOpenDirty: () => openDirtyRef.current,
      refreshList: vi.fn().mockResolvedValue(undefined),
      replaceDocument,
      onConflict,
    }));

    let pending!: Promise<void>;
    await act(async () => {
      pending = result.current.runCloudSync();
    });
    historyDocRef.current = docB;
    await act(async () => {
      resolveSync({
        pulled: 0,
        pushed: 0,
        deletedLocal: 0,
        skipped: false,
        pushErrors: 0,
        conflict: {
          localDoc: docA,
          remoteDoc: remoteA,
          localUpdatedAt: docA.updatedAt,
          remoteUpdatedAt: remoteA.updatedAt,
        },
      });
      await pending;
    });

    expect(onConflict).not.toHaveBeenCalled();
    expect(replaceDocument).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(result.current.syncing).toBe(false);
    });
  });

  it('delivers a sync conflict while the owning document is still open', async () => {
    const docA = createEmptyDocument('Local A');
    docA.id = 'doc-a';
    docA.updatedAt = '2026-07-31T10:00:00.000Z';
    const remoteA = { ...docA, name: 'Remote A', updatedAt: '2026-07-31T11:00:00.000Z' };
    const historyDocRef = { current: docA };
    const openDirtyRef = { current: true };
    const onConflict = vi.fn();

    syncCanvasDocuments.mockResolvedValue({
      pulled: 0,
      pushed: 0,
      deletedLocal: 0,
      skipped: false,
      pushErrors: 0,
      conflict: {
        localDoc: docA,
        remoteDoc: remoteA,
        localUpdatedAt: docA.updatedAt,
        remoteUpdatedAt: remoteA.updatedAt,
      },
    });

    const { result } = renderHook(() => useCanvasSync({
      historyDocRef,
      isOpenDirty: () => openDirtyRef.current,
      refreshList: vi.fn().mockResolvedValue(undefined),
      replaceDocument: vi.fn(),
      onConflict,
    }));

    await act(async () => {
      await result.current.runCloudSync();
    });

    expect(onConflict).toHaveBeenCalledWith(
      expect.objectContaining({ localDoc: docA, remoteDoc: remoteA }),
    );
  });

  it('surfaces conflict when the doc dirties while the remote snapshot loads', async () => {
    const localDoc = createEmptyDocument('Local');
    localDoc.id = 'doc-1';
    localDoc.updatedAt = '2026-07-31T10:00:00.000Z';
    const remoteDoc = { ...localDoc, name: 'Remote', updatedAt: '2026-07-31T11:00:00.000Z' };
    const historyDocRef = { current: localDoc };
    const openDirtyRef = { current: false };
    const replaceDocument = vi.fn();
    const onConflict = vi.fn();

    syncCanvasDocuments.mockResolvedValue({
      pulled: 1,
      pushed: 0,
      deletedLocal: 0,
      skipped: false,
      pushErrors: 0,
      reloadOpenId: 'doc-1',
    });
    let resolveGet!: (value: unknown) => void;
    canvasGet.mockImplementation(
      () => new Promise((resolve) => { resolveGet = resolve; }),
    );

    const { result } = renderHook(() => useCanvasSync({
      historyDocRef,
      isOpenDirty: () => openDirtyRef.current,
      refreshList: vi.fn().mockResolvedValue(undefined),
      replaceDocument,
      onConflict,
    }));

    let syncDone: Promise<void> | undefined;
    act(() => {
      syncDone = result.current.runCloudSync();
    });
    await waitFor(() => expect(canvasGet).toHaveBeenCalledWith('doc-1'));

    act(() => {
      openDirtyRef.current = true;
    });
    await act(async () => {
      resolveGet({ document: remoteDoc });
      await syncDone;
    });

    expect(replaceDocument).not.toHaveBeenCalled();
    expect(onConflict).toHaveBeenCalledWith(
      expect.objectContaining({
        localDoc,
        remoteDoc: expect.objectContaining({ name: 'Remote' }),
      }),
    );
  });
});
