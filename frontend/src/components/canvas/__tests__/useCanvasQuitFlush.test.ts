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
import { useCanvasQuitFlush } from '../hooks/useCanvasQuitFlush';

function makeHistory(): CanvasHistoryHandle {
  const document = {
    id: 'doc-1',
    name: 'Doc',
  } as CanvasDocument;
  return {
    document,
    documentRef: { current: document },
    hasUnsavedEditsRef: { current: true },
    past: [],
    future: [],
    markSaved: vi.fn(),
  } as unknown as CanvasHistoryHandle;
}

function renderFlush(overrides?: {
  history?: CanvasHistoryHandle;
  onSave?: (options?: { silent?: boolean }) => Promise<boolean>;
  isOpenDirty?: () => boolean;
  commitInlineEdit?: () => void;
  editingLayerId?: string | null;
}) {
  let listener: ((method: string) => Promise<void>) | undefined;
  notifyMock.onNotify.mockImplementation((callback: (method: string) => Promise<void>) => {
    listener = callback;
    return vi.fn();
  });

  renderHook(() => useCanvasQuitFlush({
    history: overrides?.history ?? makeHistory(),
    editingLayerId: overrides?.editingLayerId ?? null,
    commitInlineEdit: overrides?.commitInlineEdit ?? vi.fn(),
    commitPageLayersGesture: vi.fn(),
    onPanelCommitLive: vi.fn(),
    onSave: overrides?.onSave ?? vi.fn(async () => true),
    panelBaselineRef: { current: null },
    gestureBaselineRef: { current: null },
    renameBaselineRef: { current: null },
    isOpenDirty: overrides?.isOpenDirty ?? (() => true),
  }));

  return async () => {
    await act(async () => {
      await listener?.('app.flush-canvas-before-quit');
    });
  };
}

describe('useCanvasQuitFlush', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    ackMock.acknowledgeCanvasFlush.mockResolvedValue(undefined);
    vi.mocked(api.canvasSave).mockResolvedValue({ document: makeHistory().document });
    vi.mocked(api.canvasSaveHistory).mockResolvedValue({ success: true });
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

  it('acks failure when onSave returns false without throwing and nothing else persists the document', async () => {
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
