import { act, renderHook, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyDocument, type CanvasDocument } from '../types';
import { createLayer } from '../constants';
import { MAX_HISTORY, useCanvasHistory } from '../hooks/useCanvasHistory';
import { useDocumentLifecycle } from '../hooks/useDocumentLifecycle';
import { useCanvasBootstrap } from '../hooks/useCanvasBootstrap';

vi.mock('../../../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api')>();
  return {
    ...actual,
    api: {
      canvasList: vi.fn(),
      canvasBootstrap: vi.fn(),
      canvasGet: vi.fn(),
      canvasSave: vi.fn(),
      canvasCreate: vi.fn(),
      canvasDelete: vi.fn(),
      canvasDuplicate: vi.fn(),
      canvasGetHistory: vi.fn(),
      canvasSaveHistory: vi.fn(),
    },
  };
});

vi.mock('../sync/cloudQueue', () => ({
  queueCanvasCloudPush: vi.fn(),
  queueCanvasCloudDelete: vi.fn(),
}));

vi.mock('../sync/pendingCloudOperations', () => ({
  recordPendingCanvasDelete: vi.fn(),
}));

vi.mock('../../../utils/observability', () => ({
  reportFrontendEvent: vi.fn(),
  reportFrontendError: vi.fn(),
}));

vi.mock('../utils/imageBlobStore', () => ({
  serializeDocumentImages: vi.fn(async (doc: CanvasDocument) => doc),
  hydrateDocumentImages: vi.fn(async (doc: CanvasDocument) => doc),
  serializeHistorySteps: vi.fn(async (steps: unknown[]) => steps),
  hydrateHistorySteps: vi.fn(async (steps: unknown[]) => steps),
  applySavedDocumentKeepingImages: vi.fn((_editor: CanvasDocument, saved: CanvasDocument) => saved),
  pinImageRefs: vi.fn(() => () => {}),
  collectImageRefsFromLayers: vi.fn(() => new Set<string>()),
  collectImageRefsFromHistory: vi.fn(() => new Set<string>()),
}));

import { api } from '../../../api';
import { reportFrontendEvent } from '../../../utils/observability';
import { queueCanvasCloudDelete, queueCanvasCloudPush } from '../sync/cloudQueue';
import { recordPendingCanvasDelete } from '../sync/pendingCloudOperations';
import { hydrateHistorySteps, serializeDocumentImages, serializeHistorySteps } from '../utils/imageBlobStore';

function makeDoc(id: string, name = id): CanvasDocument {
  const doc = createEmptyDocument(name);
  doc.id = id;
  doc.updatedAt = '2026-07-31T10:00:00.000Z';
  return doc;
}

interface HarnessMocks {
  refreshList: ReturnType<typeof vi.fn>;
  flashStatus: ReturnType<typeof vi.fn>;
  setStatus: ReturnType<typeof vi.fn>;
  setSelectedIds: ReturnType<typeof vi.fn>;
  setPageIndex: ReturnType<typeof vi.fn>;
  setDocs: ReturnType<typeof vi.fn>;
  resetViewportPan: ReturnType<typeof vi.fn>;
}

function renderLifecycle(initial = makeDoc('doc-a', 'Alpha')) {
  const mocks: HarnessMocks = {
    refreshList: vi.fn(async () => {}),
    flashStatus: vi.fn(),
    setStatus: vi.fn(),
    setSelectedIds: vi.fn(),
    setPageIndex: vi.fn(),
    setDocs: vi.fn(),
    resetViewportPan: vi.fn(),
  };
  const utils = renderHook(() => {
    const history = useCanvasHistory(initial);
    const dismissedRemoteAtRef = useRef<string | null>(null);
    const historyReadyRef = useRef(true);
    const restoreGenerationRef = useRef(0);
    const lifecycle = useDocumentLifecycle({
      history,
      ...mocks,
      dismissedRemoteAtRef,
      historyReadyRef,
      restoreGenerationRef,
    });
    return { history, dismissedRemoteAtRef, historyReadyRef, restoreGenerationRef, ...lifecycle };
  });
  return { ...utils, mocks };
}

describe('useDocumentLifecycle', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.canvasSave).mockImplementation(async (doc: CanvasDocument) => ({ document: doc }));
    vi.mocked(api.canvasGetHistory).mockResolvedValue({ past: [], future: [] });
    vi.mocked(api.canvasSaveHistory).mockResolvedValue({ success: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('open: canvasSave(A) before canvasGet(B), restores history for B and resets UI', async () => {
    const callOrder: string[] = [];
    vi.mocked(api.canvasSave).mockImplementation(async (doc: CanvasDocument) => {
      callOrder.push(`save:${doc.id}`);
      return { document: doc };
    });
    vi.mocked(api.canvasGet).mockImplementation(async (id: string) => {
      callOrder.push(`get:${id}`);
      return { document: makeDoc(id, id) };
    });

    const { result, mocks } = renderLifecycle();
    await act(async () => {
      await result.current.onOpenDoc('doc-b');
    });

    expect(callOrder[0]).toBe('save:doc-a');
    expect(callOrder[1]).toBe('get:doc-b');
    expect(api.canvasGetHistory).toHaveBeenCalledWith('doc-b');
    expect(result.current.history.document.id).toBe('doc-b');
    expect(queueCanvasCloudPush).toHaveBeenCalledTimes(1);
    expect(mocks.setSelectedIds).toHaveBeenCalledWith([]);
    expect(mocks.setPageIndex).toHaveBeenCalledWith(0);
    expect(mocks.resetViewportPan).toHaveBeenCalled();
    expect(mocks.refreshList).toHaveBeenCalled();
  });

  it('open: no-op when id equals the open document', async () => {
    const { result } = renderLifecycle();
    await act(async () => {
      await result.current.onOpenDoc('doc-a');
    });
    expect(api.canvasSave).not.toHaveBeenCalled();
    expect(api.canvasGet).not.toHaveBeenCalled();
  });

  it('new: canvasSave(A) before canvasCreate, pushes saved doc and the new one', async () => {
    const callOrder: string[] = [];
    vi.mocked(api.canvasSave).mockImplementation(async (doc: CanvasDocument) => {
      callOrder.push(`save:${doc.id}`);
      return { document: doc };
    });
    vi.mocked(api.canvasCreate).mockImplementation(async () => {
      callOrder.push('create');
      return { document: makeDoc('doc-new', 'Sin título') };
    });

    const { result, mocks } = renderLifecycle();
    await act(async () => {
      await result.current.onNew();
    });

    expect(callOrder[0]).toBe('save:doc-a');
    expect(callOrder[1]).toBe('create');
    expect(result.current.history.document.id).toBe('doc-new');
    expect(queueCanvasCloudPush).toHaveBeenCalledTimes(2);
    expect(mocks.resetViewportPan).toHaveBeenCalled();
    expect(mocks.setPageIndex).toHaveBeenCalledWith(0);
  });

  it('new with mutate: template content lands in the NEW document (not the open one)', async () => {
    vi.mocked(api.canvasCreate).mockResolvedValue({ document: makeDoc('doc-tpl', 'Sin título') });
    const { result } = renderLifecycle();
    await act(async () => {
      await result.current.onNew((doc) => ({
        ...doc,
        name: 'Certificado',
        layers: [...doc.layers, createLayer('rect', { id: 'tpl-rect', name: 'De plantilla' })],
      }));
    });

    const opened = result.current.history.document;
    expect(opened.id).toBe('doc-tpl');
    expect(opened.name).toBe('Certificado');
    expect(opened.layers.some((l) => l.id === 'tpl-rect')).toBe(true);
    expect(result.current.history.hasUnsavedEditsRef.current).toBe(true);
    const pushed = vi
      .mocked(queueCanvasCloudPush)
      .mock.calls.map(([d]) => d)
      .find((d) => d.id === 'doc-tpl');
    expect(pushed?.name).toBe('Certificado');
    await act(async () => { await result.current.onSave(); });
    expect(api.canvasSave).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'doc-tpl', name: 'Certificado' }), { slim: true });
    expect(result.current.history.hasUnsavedEditsRef.current).toBe(false);
  });

  it('skips a redundant write on switch but protects edits during memory pressure', async () => {
    const { result, mocks } = renderLifecycle(makeDoc('initial'));
    act(() => result.current.history.replaceDocument(makeDoc('doc-a')));
    vi.mocked(api.canvasSave).mockRejectedValue({ category: 'MEMORY_PRESSURE', message: 'Memoria baja' });
    vi.mocked(api.canvasCreate).mockResolvedValue({ document: makeDoc('doc-new') });
    await act(async () => { await result.current.onNew(); });
    expect(api.canvasSave).not.toHaveBeenCalled();
    expect(result.current.history.document.id).toBe('doc-new');
    act(() => result.current.history.setDocument({ ...result.current.history.document, name: 'Cambio' }));
    await act(async () => { await result.current.onOpenDoc('doc-a'); });
    expect(api.canvasSave).toHaveBeenCalledTimes(1);
    expect(api.canvasGet).not.toHaveBeenCalled();
    expect(result.current.history.document.name).toBe('Cambio');
    expect(result.current.history.hasUnsavedEditsRef.current).toBe(true);
    expect(mocks.setStatus).toHaveBeenCalled();
  });

  it('clears previous undo steps when replacing the same document with another version', async () => {
    vi.useFakeTimers();
    const { result } = renderLifecycle();
    act(() => result.current.history.replaceDocument(makeDoc('doc-a', 'Versión anterior')));
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(api.canvasSaveHistory).toHaveBeenCalledExactlyOnceWith('doc-a', [], []);
  });

  it('duplicate: saves first, duplicates, keeps viewport pan (no reset)', async () => {
    const callOrder: string[] = [];
    vi.mocked(api.canvasSave).mockImplementation(async (doc: CanvasDocument) => {
      callOrder.push(`save:${doc.id}`);
      return { document: doc };
    });
    vi.mocked(api.canvasDuplicate).mockImplementation(async () => {
      callOrder.push('duplicate');
      return { document: makeDoc('doc-dup', 'Alpha copia') };
    });

    const { result, mocks } = renderLifecycle();
    await act(async () => {
      await result.current.onDuplicate();
    });

    expect(callOrder[0]).toBe('save:doc-a');
    expect(callOrder[1]).toBe('duplicate');
    expect(result.current.history.document.id).toBe('doc-dup');
    expect(queueCanvasCloudPush).toHaveBeenCalledTimes(2);
    expect(mocks.resetViewportPan).not.toHaveBeenCalled();
    expect(mocks.setPageIndex).toHaveBeenCalledWith(0);
    expect(mocks.setSelectedIds).toHaveBeenCalledWith([]);
    expect(mocks.flashStatus).toHaveBeenCalledWith('Duplicado');
  });

  it('delete: no pre-save, canvasDelete + cloud delete, opens first remaining doc', async () => {
    vi.mocked(api.canvasList).mockResolvedValue({
      documents: [
        { id: 'doc-b', name: 'Beta', updatedAt: '2026-07-31T11:00:00.000Z' },
        { id: 'doc-c', name: 'Gamma', updatedAt: '2026-07-31T12:00:00.000Z' },
      ],
    });
    vi.mocked(api.canvasGet).mockImplementation(async (id: string) => ({
      document: makeDoc(id, id),
    }));

    const { result, mocks } = renderLifecycle();
    await act(async () => {
      await result.current.onDeleteDoc();
    });

    expect(api.canvasSave).not.toHaveBeenCalled();
    expect(api.canvasDelete).toHaveBeenCalledWith('doc-a');
    expect(recordPendingCanvasDelete).toHaveBeenCalledWith('doc-a', true);
    expect(vi.mocked(recordPendingCanvasDelete).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(api.canvasDelete).mock.invocationCallOrder[0]);
    expect(queueCanvasCloudDelete).toHaveBeenCalledWith('doc-a');
    expect(api.canvasGet).toHaveBeenCalledWith('doc-b');
    expect(api.canvasGetHistory).toHaveBeenCalledWith('doc-b');
    expect(result.current.history.document.id).toBe('doc-b');
    expect(mocks.setDocs).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: 'doc-b' })]),
    );
    expect(mocks.resetViewportPan).toHaveBeenCalled();
    expect(mocks.flashStatus).toHaveBeenCalledWith('Documento eliminado');
  });

  it('delete: waits for a save preparing its document before removing it', async () => {
    const document = makeDoc('doc-a', 'Alpha');
    const serialization = Promise.withResolvers<CanvasDocument>();
    vi.mocked(serializeDocumentImages).mockReturnValueOnce(serialization.promise);
    vi.mocked(api.canvasDelete).mockResolvedValue({ success: true, deleted_id: document.id });
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [] });
    vi.mocked(api.canvasCreate).mockResolvedValue({ document: makeDoc('doc-new') });
    const { result } = renderLifecycle(document);

    await act(async () => {
      const save = result.current.onSave({ silent: true });
      const deletion = result.current.onDeleteDoc();
      const deletedBeforeSerialization = vi.mocked(api.canvasDelete).mock.calls.length;
      expect(recordPendingCanvasDelete).toHaveBeenCalledWith(document.id, true);
      expect(await result.current.onSave({ silent: true })).toBe(false);
      serialization.resolve(document);
      await Promise.all([save, deletion]);
      expect(deletedBeforeSerialization).toBe(0);
    });

    expect(api.canvasSave).toHaveBeenCalledExactlyOnceWith(document, { slim: true });
    expect(api.canvasDelete).toHaveBeenCalledExactlyOnceWith(document.id);
    expect(vi.mocked(api.canvasSave).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(api.canvasDelete).mock.invocationCallOrder[0]);
    expect(result.current.history.document.id).toBe('doc-new');
  });

  it('delete: drains an already-started history write before deleting its sidecar', async () => {
    vi.useFakeTimers();
    const document = makeDoc('doc-a');
    const history = Promise.withResolvers<Awaited<ReturnType<typeof serializeHistorySteps>>>();
    vi.mocked(serializeHistorySteps).mockReturnValueOnce(history.promise);
    vi.mocked(api.canvasDelete).mockResolvedValue({ success: true, deleted_id: document.id });
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [] });
    vi.mocked(api.canvasCreate).mockResolvedValue({ document: makeDoc('doc-new') });
    const { result } = renderLifecycle(document);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
      expect(serializeHistorySteps).toHaveBeenCalled();
      const deletion = result.current.onDeleteDoc();
      const deletedBeforeSerialization = vi.mocked(api.canvasDelete).mock.calls.length;
      history.resolve([]);
      await deletion;
      expect(deletedBeforeSerialization).toBe(0);
    });

    expect(api.canvasSaveHistory).toHaveBeenCalledExactlyOnceWith(document.id, [], []);
    expect(vi.mocked(api.canvasSaveHistory).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(api.canvasDelete).mock.invocationCallOrder[0]);
  });

  it('delete: drains the history IPC even if its paired document save fails', async () => {
    const history = Promise.withResolvers<Awaited<ReturnType<typeof api.canvasSaveHistory>>>();
    vi.mocked(api.canvasSave).mockRejectedValueOnce(new Error('file locked'));
    vi.mocked(api.canvasSaveHistory).mockReturnValueOnce(history.promise);
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [] });
    vi.mocked(api.canvasCreate).mockResolvedValue({ document: makeDoc('doc-new') });
    const { result } = renderLifecycle();

    await act(async () => {
      const save = result.current.onSave({ silent: true });
      await waitFor(() => expect(api.canvasSaveHistory).toHaveBeenCalled());
      const deletion = result.current.onDeleteDoc();
      const deletedWithHistoryPending = vi.mocked(api.canvasDelete).mock.calls.length;
      history.resolve({ success: true });
      expect(await save).toBe(false);
      await deletion;
      expect(deletedWithHistoryPending).toBe(0);
    });

    expect(api.canvasDelete).toHaveBeenCalledExactlyOnceWith('doc-a');
  });

  it('delete: reconciles the persisted intent when the local IPC result is uncertain', async () => {
    vi.mocked(api.canvasDelete).mockRejectedValueOnce(new Error('local delete failed'));
    const { result, mocks } = renderLifecycle();
    await act(async () => { await result.current.onDeleteDoc(); });
    expect(queueCanvasCloudDelete).toHaveBeenCalledWith('doc-a');
    expect(mocks.setStatus).toHaveBeenCalledWith('local delete failed');
    await act(async () => { expect(await result.current.onSave({ silent: true })).toBe(true); });
    expect(api.canvasSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'doc-a' }), { slim: true });
  });

  it('delete: creates a fresh doc when the list is empty and pushes it', async () => {
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [] });
    vi.mocked(api.canvasCreate).mockResolvedValue({ document: makeDoc('doc-new', 'Sin título') });

    const { result } = renderLifecycle();
    await act(async () => {
      await result.current.onDeleteDoc();
    });

    expect(api.canvasCreate).toHaveBeenCalledWith('Sin título');
    expect(queueCanvasCloudPush).toHaveBeenCalledTimes(1);
    expect(result.current.history.document.id).toBe('doc-new');
  });

  it('save: keeps editor images, marks saved, pushes cloud and refreshes the list', async () => {
    const { result, mocks } = renderLifecycle();
    await act(async () => {
      await result.current.onSave();
    });

    expect(api.canvasSave).toHaveBeenCalled();
    expect(queueCanvasCloudPush).toHaveBeenCalledTimes(1);
    expect(mocks.refreshList).toHaveBeenCalled();
    expect(mocks.flashStatus).toHaveBeenCalledWith('Guardado');
    expect(result.current.history.hasUnsavedEditsRef.current).toBe(false);
  });

  it('save: succeeds locally even when the cloud push fails', async () => {
    vi.mocked(queueCanvasCloudPush).mockRejectedValueOnce(new Error('cloud quota reached'));

    const { result, mocks } = renderLifecycle();
    await act(async () => {
      result.current.history.setDocument({ ...result.current.history.document, name: 'Pending cloud edit' });
      const saved = await result.current.onSave();
      expect(saved).toBe(true);
    });

    expect(result.current.history.hasUnsavedEditsRef.current).toBe(false);
    expect(mocks.flashStatus).toHaveBeenCalledWith('Guardado');
    expect(mocks.refreshList).toHaveBeenCalled();
  });

  it('lifecycle: consumes cloud push and delete failures without an unhandled rejection', async () => {
    vi.mocked(queueCanvasCloudPush).mockRejectedValue(new Error('cloud unavailable'));
    vi.mocked(queueCanvasCloudDelete).mockRejectedValue(new Error('cloud delete unavailable'));
    vi.mocked(api.canvasCreate).mockResolvedValue({ document: makeDoc('doc-new', 'Sin título') });
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [] });

    const { result } = renderLifecycle();
    await act(async () => {
      await result.current.onNew();
      await result.current.onDeleteDoc();
    });
    await waitFor(() => {
      expect(reportFrontendEvent).toHaveBeenCalledTimes(4);
    });
    expect(reportFrontendEvent).toHaveBeenCalledWith({
      event: 'canvas.push',
      level: 'WARN',
      outcome: 'failed',
      reason: 'cloud_push_failed',
      view: 'canvas',
    });
  });

  it('save: leaves newer edits dirty when a stale save response resolves', async () => {
    let resolveSave: (value: { document: CanvasDocument }) => void = () => {};
    vi.mocked(api.canvasSave).mockImplementation(
      () => new Promise((resolve) => {
        resolveSave = resolve;
      }),
    );

    const { result } = renderLifecycle();
    await act(async () => {
      result.current.history.setDocument({ ...result.current.history.document, name: 'First edit' });
    });
    const savedSnapshot = result.current.history.document;
    const save = result.current.onSave();
    await act(async () => {
      await Promise.resolve();
      result.current.history.setDocument({ ...savedSnapshot, name: 'Newer edit' });
    });

    await act(async () => {
      resolveSave({ document: savedSnapshot });
      await save;
    });

    expect(result.current.history.document.name).toBe('Newer edit');
    expect(result.current.history.hasUnsavedEditsRef.current).toBe(true);
  });

  it('persists a replacement undo stack when it remains at MAX_HISTORY', async () => {
    vi.useFakeTimers();
    const { result } = renderLifecycle();
    let next = result.current.history.document;

    await act(async () => {
      for (let index = 0; index < MAX_HISTORY; index += 1) {
        next = { ...next, name: `Edit ${index}` };
        result.current.history.setDocument(next);
      }
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
      await Promise.resolve();
    });
    expect(result.current.history.past).toHaveLength(MAX_HISTORY);
    vi.mocked(api.canvasSaveHistory).mockClear();

    await act(async () => {
      result.current.history.setDocument({ ...next, name: 'Replacement edit' });
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
      await Promise.resolve();
    });

    expect(api.canvasSaveHistory).toHaveBeenCalledWith(
      'doc-a',
      result.current.history.past,
      result.current.history.future,
    );
  });

  it('save: skips the history flight when the debounce already persisted this revision', async () => {
    vi.useFakeTimers();
    const { result } = renderLifecycle();

    await act(async () => {
      result.current.history.setDocument({ ...result.current.history.document, name: 'Edit A' });
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.canvasSaveHistory).toHaveBeenCalledTimes(1);
    vi.mocked(api.canvasSaveHistory).mockClear();

    await act(async () => {
      await result.current.onSave();
    });
    expect(api.canvasSave).toHaveBeenCalled();
    expect(api.canvasSaveHistory).not.toHaveBeenCalled();
  });

  it('save: persists history inside the save when the debounce has not flushed it yet', async () => {
    vi.useFakeTimers();
    const { result } = renderLifecycle();
    await act(async () => {
      result.current.history.setDocument({ ...result.current.history.document, name: 'Edit B' });
    });
    await act(async () => {
      await result.current.onSave();
    });
    expect(api.canvasSaveHistory).toHaveBeenCalledWith(
      'doc-a',
      result.current.history.past,
      result.current.history.future,
    );
  });

  it('respects the retry delay when history persistence hits memory pressure', async () => {
    vi.useFakeTimers();
    vi.mocked(api.canvasSaveHistory).mockRejectedValueOnce({
      category: 'MEMORY_PRESSURE', details: { retry_after_ms: 2500 },
    });
    renderLifecycle();
    await act(async () => { await vi.advanceTimersByTimeAsync(2999); });
    expect(api.canvasSaveHistory).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(api.canvasSaveHistory).toHaveBeenCalledTimes(2);
  });

  it('shares a pending history write and its retry window only for the same revision', async () => {
    vi.useFakeTimers();
    const pending = Promise.withResolvers<{ success: boolean }>();
    const pressure = { category: 'MEMORY_PRESSURE', details: { retry_after_ms: 2000 } };
    vi.mocked(api.canvasSaveHistory).mockReturnValueOnce(pending.promise);
    vi.mocked(api.canvasSave).mockRejectedValue(pressure);
    const { result } = renderLifecycle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
      const save = result.current.onSave();
      await vi.advanceTimersByTimeAsync(1);
      pending.reject(pressure);
      expect(await save).toBe(false);
      expect(await result.current.onSave()).toBe(false);
    });
    expect(api.canvasSaveHistory).toHaveBeenCalledTimes(1);
    act(() => result.current.history.setDocument({ ...result.current.history.document, name: 'Revisión nueva' }));
    await act(async () => { await result.current.onSave(); });
    expect(api.canvasSaveHistory).toHaveBeenCalledTimes(2);
  });

  it('retries history persistence after a transient failure for the same revision', async () => {
    vi.useFakeTimers();
    vi.mocked(api.canvasSaveHistory)
      .mockRejectedValueOnce(new Error('history disk busy'))
      .mockResolvedValue({ success: true });
    const { result } = renderLifecycle();

    await act(async () => {
      result.current.history.setDocument({ ...result.current.history.document, name: 'History retry' });
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.canvasSaveHistory).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(1500);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.canvasSaveHistory).toHaveBeenCalledTimes(2);
  });

  it('open: keeps the source document when it changes while loading the target', async () => {
    let resolveGet: (value: { document: CanvasDocument }) => void = () => {};
    vi.mocked(api.canvasGet).mockImplementation(
      () => new Promise((resolve) => {
        resolveGet = resolve;
      }),
    );

    const { result, mocks } = renderLifecycle();
    const open = result.current.onOpenDoc('doc-b');
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.canvasGet).toHaveBeenCalledWith('doc-b');
    await act(async () => {
      result.current.history.setDocument({ ...result.current.history.document, name: 'Edited while opening' });
      resolveGet({ document: makeDoc('doc-b', 'Beta') });
      await open;
    });

    expect(result.current.history.document).toMatchObject({ id: 'doc-a', name: 'Edited while opening' });
    expect(result.current.history.hasUnsavedEditsRef.current).toBe(true);
    expect(mocks.setStatus).toHaveBeenCalledWith(expect.stringContaining('Repite la acción'));
  });

  it('new: keeps the source document when it changes while creating', async () => {
    let resolveCreate: (value: { document: CanvasDocument }) => void = () => {};
    vi.mocked(api.canvasCreate).mockImplementation(
      () => new Promise((resolve) => {
        resolveCreate = resolve;
      }),
    );

    const { result, mocks } = renderLifecycle();
    const create = result.current.onNew();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.canvasCreate).toHaveBeenCalledWith('Sin título');
    await act(async () => {
      result.current.history.setDocument({ ...result.current.history.document, name: 'Edited while creating' });
      resolveCreate({ document: makeDoc('doc-new', 'Sin título') });
      await create;
    });

    expect(result.current.history.document).toMatchObject({ id: 'doc-a', name: 'Edited while creating' });
    expect(result.current.history.hasUnsavedEditsRef.current).toBe(true);
    expect(mocks.setStatus).toHaveBeenCalledWith(expect.stringContaining('Repite la acción'));
  });

  it('duplicate: keeps the source document when it changes while duplicating', async () => {
    let resolveDuplicate: (value: { document: CanvasDocument }) => void = () => {};
    vi.mocked(api.canvasDuplicate).mockImplementation(
      () => new Promise((resolve) => {
        resolveDuplicate = resolve;
      }),
    );

    const { result, mocks } = renderLifecycle();
    const duplicate = result.current.onDuplicate();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.canvasDuplicate).toHaveBeenCalledWith('doc-a');
    await act(async () => {
      result.current.history.setDocument({ ...result.current.history.document, name: 'Edited while duplicating' });
      resolveDuplicate({ document: makeDoc('doc-dup', 'Alpha copia') });
      await duplicate;
    });

    expect(result.current.history.document).toMatchObject({ id: 'doc-a', name: 'Edited while duplicating' });
    expect(result.current.history.hasUnsavedEditsRef.current).toBe(true);
    expect(mocks.setStatus).toHaveBeenCalledWith(expect.stringContaining('Repite la acción'));
  });

  it('open: ignores persisted history when the opened target changes during history hydration', async () => {
    const targetPast = [makeDoc('doc-b-history', 'Target history')];
    let resolveHistoryHydration: () => void = () => {};
    vi.mocked(api.canvasGet).mockResolvedValue({ document: makeDoc('doc-b', 'Beta') });
    vi.mocked(api.canvasGetHistory).mockResolvedValue({ past: targetPast, future: [] });
    vi.mocked(hydrateHistorySteps).mockImplementation(async (steps) => {
      if (steps === targetPast) {
        await new Promise<void>((resolve) => {
          resolveHistoryHydration = resolve;
        });
      }
      return steps;
    });

    const { result } = renderLifecycle();
    const open = result.current.onOpenDoc('doc-b');
    await waitFor(() => {
      expect(hydrateHistorySteps).toHaveBeenCalledWith(targetPast);
    });
    expect(result.current.history.document.id).toBe('doc-b');

    await act(async () => {
      result.current.history.setDocument({ ...result.current.history.document, name: 'Edited target' });
      resolveHistoryHydration();
      await open;
    });

    expect(result.current.history.document).toMatchObject({ id: 'doc-b', name: 'Edited target' });
    expect(result.current.history.past[0]).not.toBe(targetPast[0]);
    expect(result.current.history.hasUnsavedEditsRef.current).toBe(true);
  });

  it('keeps history unavailable while stale bootstrap A finishes during lifecycle B restoration', async () => {
    const bootstrapPast = [makeDoc('doc-a-history', 'Bootstrap history')];
    const targetPast = [makeDoc('doc-b-history', 'Target history')];
    let resolveBootstrapHydration: () => void = () => {};
    let resolveTargetHydration: () => void = () => {};
    vi.mocked(api.canvasBootstrap).mockResolvedValue({
      documents: [{ id: 'doc-a', name: 'Alpha', updatedAt: '2026-07-31T10:00:00.000Z' }],
      document: makeDoc('doc-a', 'Alpha'),
    });
    vi.mocked(api.canvasGet).mockImplementation(async (id: string) => ({
      document: makeDoc(id, id === 'doc-a' ? 'Alpha' : 'Beta'),
    }));
    vi.mocked(api.canvasGetHistory).mockImplementation(async (id: string) => ({
      past: id === 'doc-a' ? bootstrapPast : targetPast,
      future: [],
    }));
    vi.mocked(hydrateHistorySteps).mockImplementation(async (steps) => {
      if (steps === bootstrapPast) {
        await new Promise<void>((resolve) => {
          resolveBootstrapHydration = resolve;
        });
      }
      if (steps === targetPast) {
        await new Promise<void>((resolve) => {
          resolveTargetHydration = resolve;
        });
      }
      return steps;
    });

    const { result } = renderHook(() => {
      const history = useCanvasHistory(makeDoc('doc-a', 'Alpha'));
      const historyReadyRef = useRef(false);
      const restoreGenerationRef = useRef(0);
      useCanvasBootstrap({
        replaceDocument: history.replaceDocument,
        restoreHistory: history.restoreHistory,
        historyReadyRef,
        restoreGenerationRef,
        currentDocumentRef: history.documentRef,
        currentRevisionRef: history.revisionRef,
        setDocs: vi.fn(),
        setLoading: vi.fn(),
        runCloudSync: vi.fn(async () => {}),
      });
      const lifecycle = useDocumentLifecycle({
        history,
        refreshList: vi.fn(async () => {}),
        flashStatus: vi.fn(),
        setStatus: vi.fn(),
        setSelectedIds: vi.fn(),
        setPageIndex: vi.fn(),
        setDocs: vi.fn(),
        resetViewportPan: vi.fn(),
        dismissedRemoteAtRef: useRef<string | null>(null),
        historyReadyRef,
        restoreGenerationRef,
      });
      return { historyReadyRef, ...lifecycle };
    });

    await waitFor(() => {
      expect(hydrateHistorySteps).toHaveBeenCalledWith(bootstrapPast);
    });
    const open = result.current.onOpenDoc('doc-b');
    await waitFor(() => {
      expect(hydrateHistorySteps).toHaveBeenCalledWith(targetPast);
    });

    await act(async () => {
      resolveBootstrapHydration();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.historyReadyRef.current).toBe(false);

    await act(async () => {
      resolveTargetHydration();
      await open;
    });
    expect(result.current.historyReadyRef.current).toBe(true);
  });

  it('lock: a switch started while another is in flight is dropped (no interleave)', async () => {
    let resolveSave: (value: { document: CanvasDocument }) => void = () => {};
    vi.mocked(api.canvasSave).mockImplementation(
      () => new Promise((resolve) => {
        resolveSave = resolve;
      }),
    );

    const { result } = renderLifecycle();
    const first = result.current.onOpenDoc('doc-b');
    await act(async () => {
      await Promise.resolve();
    });
    expect(api.canvasSave).toHaveBeenCalledTimes(1);

    const second = result.current.onNew();
    await act(async () => {
      resolveSave({ document: makeDoc('doc-a', 'Alpha') });
      await first;
      await second;
    });

    expect(api.canvasCreate).not.toHaveBeenCalled();
    expect(api.canvasGet).toHaveBeenCalledWith('doc-b');
  });
});
