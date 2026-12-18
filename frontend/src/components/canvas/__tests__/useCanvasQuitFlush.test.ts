import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanvasDocument } from '../types';
import type { CanvasHistoryHandle } from '../hooks/useCanvasHistory';

const notifyMock = vi.hoisted(() => ({
  onNotify: vi.fn(),
}));

const ackMock = vi.hoisted(() => ({
  acknowledgeCanvasFlush: vi.fn(async () => {}),
}));

vi.mock('../../../api', () => ({
  api: {
    canvasSave: vi.fn(),
    canvasSaveHistory: vi.fn(),
  },
  onNotify: notifyMock.onNotify,
}));

vi.mock('../../../utils/ackCanvasFlush', () => ({
  acknowledgeCanvasFlush: ackMock.acknowledgeCanvasFlush,
  registerCanvasFlushOwner: () => () => {},
}));

vi.mock('../../../utils/observability', () => ({
  reportFrontendEvent: vi.fn(),
  reportFrontendError: vi.fn(),
}));

vi.mock('../hooks/useCanvasSync', () => ({
  isOpenDocumentDirty: vi.fn(() => false),
}));

vi.mock('../utils/imageBlobStore', () => ({
  serializeDocumentImages: vi.fn(async (doc: CanvasDocument) => doc),
  serializeHistorySteps: vi.fn(async (steps: unknown[]) => steps),
  pinImageRefs: vi.fn(() => () => {}),
  collectImageRefsFromLayers: vi.fn(() => new Set<string>()),
  collectImageRefsFromHistory: vi.fn(() => new Set<string>()),
}));

import { api } from '../../../api';
import { reportFrontendEvent } from '../../../utils/observability';
import { useCanvasQuitFlush } from '../hooks/useCanvasQuitFlush';

function makeHistory(): CanvasHistoryHandle {
  const document = {
    id: 'doc-1',
    name: 'Doc',
  } as CanvasDocument;
  return {
    document,
    documentRef: { current: document },
    revisionRef: { current: 0 },
    hasUnsavedEditsRef: { current: true },
    past: [],
    future: [],
    markSaved: vi.fn(),
  } as unknown as CanvasHistoryHandle;
}

function renderFlush(overrides?: Partial<Parameters<typeof useCanvasQuitFlush>[0]>) {
  const listeners: ((method: string) => Promise<void>)[] = [];
  notifyMock.onNotify.mockImplementation((callback: (method: string) => Promise<void>) => {
    listeners.push(callback);
    return vi.fn();
  });

  renderHook(() =>
    useCanvasQuitFlush({
      history: makeHistory(),
      editingLayerId: null,
      commitInlineEdit: vi.fn(),
      commitPageLayersGesture: vi.fn(),
      onPanelCommitLive: vi.fn(),
      onSave: vi.fn(async () => true),
      trackDocumentWrite: (_docId, write) => write(),
      panelBaselineRef: { current: null },
      gestureBaselineRef: { current: null },
      renameBaselineRef: { current: null },
      isOpenDirty: () => true,
      ...overrides,
    }),
  );

  return () =>
    act(async () => {
      await Promise.all(listeners.map((listener) => listener('app.flush-canvas-before-quit')));
    });
}

describe('useCanvasQuitFlush', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.canvasSave).mockResolvedValue({ document: makeHistory().document });
    vi.mocked(api.canvasSaveHistory).mockResolvedValue({ success: true });
  });

  it('reports a failed acknowledgement separately from the save and retries on the next request', async () => {
    ackMock.acknowledgeCanvasFlush.mockRejectedValueOnce(new Error('IPC'));
    const flush = renderFlush({ isOpenDirty: () => false });
    await flush();
    expect(reportFrontendEvent).toHaveBeenCalledWith(expect.objectContaining({ reason: 'canvas_ack_failed' }));
    await flush();
    expect(ackMock.acknowledgeCanvasFlush).toHaveBeenCalledTimes(2);
  });

  it('marks saved state and acks success after local fallback when onSave fails', async () => {
    const history = makeHistory();
    const onSave = vi.fn(async () => false);
    const flush = renderFlush({ history, onSave });

    await flush();

    expect(onSave).toHaveBeenCalledWith({ silent: true });
    expect(api.canvasSave).toHaveBeenCalled();
    expect(api.canvasSaveHistory).toHaveBeenCalledWith('doc-1', [], []);
    expect(history.markSaved).toHaveBeenCalled();
    expect(ackMock.acknowledgeCanvasFlush).toHaveBeenCalledWith(true);
  });

  it('acks failure when onSave fails and the fallback save rejects', async () => {
    const history = makeHistory();
    const onSave = vi.fn(async () => false);
    vi.mocked(api.canvasSave).mockRejectedValue(new Error('backend down'));
    const flush = renderFlush({ history, onSave });

    await flush();

    expect(history.markSaved).not.toHaveBeenCalled();
    expect(ackMock.acknowledgeCanvasFlush).toHaveBeenCalledWith(false);
  });

  it('skips the fallback when deletion has closed writes for the document', async () => {
    const history = makeHistory();
    const trackDocumentWrite = vi.fn(() => undefined);
    const flush = renderFlush({ history, onSave: async () => false, trackDocumentWrite });

    await flush();

    expect(trackDocumentWrite).toHaveBeenCalledExactlyOnceWith('doc-1', expect.any(Function));
    expect(api.canvasSave).not.toHaveBeenCalled();
    expect(api.canvasSaveHistory).not.toHaveBeenCalled();
    expect(history.markSaved).not.toHaveBeenCalled();
    expect(ackMock.acknowledgeCanvasFlush).toHaveBeenCalledWith(false);
  });

  it('leaves a newer revision dirty when an older fallback finishes saving', async () => {
    const history = makeHistory();
    vi.mocked(api.canvasSave).mockImplementationOnce(async () => {
      history.revisionRef.current += 1;
      return { document: history.document };
    });
    const flush = renderFlush({ history, onSave: async () => false });

    await flush();

    expect(api.canvasSaveHistory).toHaveBeenCalledWith('doc-1', [], []);
    expect(history.markSaved).not.toHaveBeenCalled();
    expect(ackMock.acknowledgeCanvasFlush).toHaveBeenCalledWith(false);
  });

  it('acks failure when local fallback cannot save the history', async () => {
    const history = makeHistory();
    const onSave = vi.fn(async () => false);
    vi.mocked(api.canvasSaveHistory).mockRejectedValue(new Error('disk full'));
    const flush = renderFlush({ history, onSave });

    await flush();

    expect(ackMock.acknowledgeCanvasFlush).toHaveBeenCalledWith(false);
  });

  it('acks success when onSave succeeds and no fallback is needed', async () => {
    const history = makeHistory();
    history.hasUnsavedEditsRef.current = false;
    const onSave = vi.fn(async () => true);
    const flush = renderFlush({ history, onSave });

    await flush();

    expect(api.canvasSave).not.toHaveBeenCalled();
    expect(ackMock.acknowledgeCanvasFlush).toHaveBeenCalledWith(true);
  });

  it('acks success without saving when the document is clean', async () => {
    const onSave = vi.fn(async () => true);
    const flush = renderFlush({ onSave, isOpenDirty: () => false });

    await flush();

    expect(onSave).not.toHaveBeenCalled();
    expect(api.canvasSave).not.toHaveBeenCalled();
    expect(ackMock.acknowledgeCanvasFlush).toHaveBeenCalledWith(true);
  });

  it('acks failure when a pending edit commit throws even if saving succeeds', async () => {
    const history = makeHistory();
    history.hasUnsavedEditsRef.current = false;
    const onSave = vi.fn(async () => true);
    const flush = renderFlush({
      history,
      onSave,
      editingLayerId: 'layer-1',
      commitInlineEdit: () => {
        throw new Error('commit boom');
      },
    });

    await flush();

    expect(ackMock.acknowledgeCanvasFlush).toHaveBeenCalledWith(false);
  });
});
