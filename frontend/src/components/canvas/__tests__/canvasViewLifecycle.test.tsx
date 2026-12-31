import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyDocument, type CanvasDocument, type CanvasTool } from '../types';
import { abortActivePointerGestureSession, createPointerGestureSession } from '../ops/pointerGestureSession';
import { createLayer } from '../constants';
import type { CanvasContextMenuState } from '../editor/ContextMenu';
import type { DrawRect } from '../ops/drawHelpers';

const pdfImportMocks = vi.hoisted(() => ({
  inspectPdfFile: vi.fn(),
  importPdfFile: vi.fn(),
}));

vi.mock('../import/importPdf', () => pdfImportMocks);

if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
}

const syncCanvasDocuments = vi.fn();

vi.mock('../../../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api')>();
  return {
    ...actual,
    onNotify: vi.fn(() => () => {}),
    api: {
      canvasList: vi.fn(),
      canvasBootstrap: vi.fn(),
      canvasGet: vi.fn(),
      canvasSave: vi.fn(async (doc: CanvasDocument) => ({ document: doc })),
      canvasCreate: vi.fn(),
      canvasDelete: vi.fn(async () => ({ success: true })),
      canvasDuplicate: vi.fn(),
      canvasGetHistory: vi.fn(async () => ({ past: [], future: [] })),
      canvasSaveHistory: vi.fn(async () => ({ success: true })),
    },
  };
});

vi.mock('../../../lib/supabase', () => ({
  supabase: null,
}));

vi.mock('../sync/canvasCloudSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sync/canvasCloudSync')>();
  return {
    ...actual,
    syncCanvasDocuments: (...args: unknown[]) => syncCanvasDocuments(...args),
  };
});

vi.mock('../sync/cloudQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../sync/cloudQueue')>()),
  queueCanvasCloudPush: vi.fn(async () => {}),
  queueCanvasCloudDelete: vi.fn(),
}));

vi.mock('../utils/imageBlobStore', () => ({
  serializeDocumentImages: vi.fn(async (doc: CanvasDocument) => doc),
  persistDataUrlsAsCanvasAssets: vi.fn(async (doc: CanvasDocument) => doc),
  hydrateDocumentImages: vi.fn(async (doc: CanvasDocument) => doc),
  serializeHistorySteps: vi.fn(async (steps: unknown[]) => steps),
  hydrateHistorySteps: vi.fn(async (steps: unknown[]) => steps),
  applySavedDocumentKeepingImages: vi.fn((_editor: CanvasDocument, saved: CanvasDocument) => saved),
  clearBlobStore: vi.fn(),
  releaseImageBlob: vi.fn(),
  sweepOrphanBlobs: vi.fn(() => 0),
  collectImageRefsFromLayers: vi.fn(() => new Set<string>()),
  collectImageRefsFromHistory: vi.fn(() => new Set<string>()),
  trackImageRef: vi.fn(),
  registerImageBlob: vi.fn(async (blob: Blob) => ({
    blobId: 'img_blob_mock',
    blob,
    url: 'blob:mock',
    thumbnailUrl: 'blob:mock',
    width: 0,
    height: 0,
  })),
  getBlobUrl: vi.fn((v: string) => v),
  getThumbnailUrl: vi.fn((v: string) => v),
  pinImageRefs: vi.fn(() => () => {}),
}));

vi.mock('../presets/loadPresets', () => ({
  loadCanvasPresets: vi.fn(async () => []),
}));

let latestStageDocument: CanvasDocument | null = null;
let latestStageTool: CanvasTool | null = null;
type OpenMenu = (id: string | null, x: number, y: number, pointMm?: { x: number; y: number }) => void;
let latestMenu: CanvasContextMenuState | null = null;
let latestStageActions: {
  onSelectIds?: (ids: string[]) => void;
  onContextMenu?: OpenMenu;
  onDrawLayer?: (tool: CanvasTool, rect: DrawRect) => void;
  onPreviewLayers?: (layers: CanvasDocument['layers']) => void;
  onCancelGesture?: () => void;
} | null = null;
let latestRightPanelProps: {
  bulkOpacityValue?: number | null;
  pageMarginMm?: number;
  onPageMarginChange?: (mm: number) => void;
} | null = null;

vi.mock('../editor/DesignStage', () => ({
  default: ({
    children,
    document,
    tool,
    onSelectIds,
    onContextMenu,
    onDrawLayer,
    onPreviewLayers,
    onCancelGesture,
    showLeftReopen,
    showRightReopen,
    onShowLeftPanel,
    onShowRightPanel,
  }: {
    children?: React.ReactNode;
    document: CanvasDocument;
    tool: CanvasTool;
    onSelectIds: (ids: string[]) => void;
    onContextMenu: OpenMenu;
    onDrawLayer: (tool: CanvasTool, rect: DrawRect) => void;
    onPreviewLayers: (layers: CanvasDocument['layers']) => void;
    onCancelGesture: () => void;
    showLeftReopen?: boolean;
    showRightReopen?: boolean;
    onShowLeftPanel?: () => void;
    onShowRightPanel?: () => void;
  }) => {
    latestStageDocument = document;
    latestStageTool = tool;
    latestStageActions = { onSelectIds, onContextMenu, onDrawLayer, onPreviewLayers, onCancelGesture };
    return (
      <div data-testid="mock-design-stage">
        {showLeftReopen && <button type="button" onClick={onShowLeftPanel}>Abrir izquierdo</button>}
        {showRightReopen && <button type="button" onClick={onShowRightPanel}>Abrir derecho</button>}
        {children}
      </div>
    );
  },
}));

vi.mock('../editor/RightPanel', () => ({
  default: (props: { open?: boolean; pageMarginMm?: number; onPageMarginChange?: (mm: number) => void }) => {
    latestRightPanelProps = props;
    return <div data-testid="mock-right-panel" data-open={props.open} />;
  },
}));

vi.mock('../editor/BottomToolbar', () => ({
  default: () => null,
}));

vi.mock('../editor/PreviewViewport', () => ({
  default: () => null,
}));

vi.mock('../editor/PageLayerPreview', () => ({
  default: () => null,
}));

vi.mock('../editor/ContextMenu', () => ({
  default: ({ menu }: { menu: CanvasContextMenuState }) => {
    latestMenu = menu;
    return null;
  },
}));

vi.mock('../editor/PathEditToolbar', () => ({
  default: () => null,
}));

vi.mock('../editor/GeneratePanel', () => ({
  default: () => null,
}));

import { api } from '../../../api';
import { agentApi } from '../../../api/agentApi';
import { getAgentCanvasEditor } from '../../agent/canvasEditor';
import CanvasView from '../CanvasView';
import { useCanvasBootstrap } from '../hooks/useCanvasBootstrap';
import { queueCanvasCloudPush } from '../sync/cloudQueue';
import { pendingCanvasPushes, recordPendingCanvasPush } from '../sync/pendingCloudOperations';
import { persistDataUrlsAsCanvasAssets, serializeDocumentImages } from '../utils/imageBlobStore';
import { loadCanvasPresets } from '../presets/loadPresets';
import { boxCss } from './fixtures';

function makeDoc(id: string, name = id): CanvasDocument {
  const doc = createEmptyDocument(name);
  doc.id = id;
  doc.updatedAt = '2026-07-31T10:00:00.000Z';
  return doc;
}

function currentStageDocument(): CanvasDocument {
  if (!latestStageDocument) throw new Error('DesignStage no está montado');
  return latestStageDocument;
}

describe('CanvasView lifecycle', () => {
  let docA = makeDoc('doc-a', 'Alpha');
  let docB = makeDoc('doc-b', 'Beta');

  beforeEach(async () => {
    docA = makeDoc('doc-a', 'Alpha');
    docB = makeDoc('doc-b', 'Beta');
    vi.useRealTimers();
    await import('../sync/canvasCloudSync');
    syncCanvasDocuments.mockReset();
    syncCanvasDocuments.mockResolvedValue({
      pulled: 0,
      pushed: 0,
      deletedLocal: 0,
      skipped: true,
      reason: 'no-supabase',
      pushErrors: 0,
    });

    for (const fn of Object.values(api)) {
      if (typeof fn === 'function' && 'mockReset' in fn) {
        (fn as ReturnType<typeof vi.fn>).mockReset();
      }
    }
    vi.mocked(api.canvasDelete).mockResolvedValue({ success: true });
    vi.mocked(api.canvasList).mockResolvedValue({
      documents: [
        { id: docA.id, name: docA.name, updatedAt: docA.updatedAt! },
        { id: docB.id, name: docB.name, updatedAt: docB.updatedAt! },
      ],
    });
    vi.mocked(api.canvasBootstrap).mockResolvedValue({
      documents: [
        { id: docA.id, name: docA.name, updatedAt: docA.updatedAt! },
        { id: docB.id, name: docB.name, updatedAt: docB.updatedAt! },
      ],
      document: docA,
    });
    vi.mocked(api.canvasGet).mockImplementation(async (id: string) => ({
      document: id === docB.id ? docB : docA,
    }));
    vi.mocked(api.canvasSave).mockImplementation(async (doc: CanvasDocument) => ({ document: doc }));
    vi.mocked(api.canvasCreate).mockResolvedValue({ document: makeDoc('doc-new', 'Sin título') });
    vi.mocked(api.canvasDuplicate).mockResolvedValue({ document: makeDoc('doc-dup', 'Alpha copia') });
    vi.mocked(api.canvasGetHistory).mockResolvedValue({ past: [], future: [] });
    vi.mocked(api.canvasSaveHistory).mockResolvedValue({ success: true });
    pdfImportMocks.inspectPdfFile.mockReset();
    pdfImportMocks.importPdfFile.mockReset();
    latestMenu = null;
    latestStageActions = null;
  });

  afterEach(() => {
    abortActivePointerGestureSession();
    vi.useRealTimers();
  });

  async function renderReady() {
    render(<CanvasView active />);
    await waitFor(() => {
      expect(screen.queryByTestId('mock-design-stage')).toBeTruthy();
    });
    await waitFor(() => {
      expect(api.canvasBootstrap).toHaveBeenCalled();
    });
  }

  it('mantiene un solo panel abierto en móvil sin cambiar la preferencia de escritorio', async () => {
    const original = window.matchMedia;
    vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
      ({ ...original(query), matches: query === '(max-width: 640px)' }));
    await renderReady();
    const left = screen.getByTestId('canvas-left-panel');
    const right = screen.getByTestId('mock-right-panel');
    expect(left).toHaveAttribute('data-open', 'false');
    expect(right).toHaveAttribute('data-open', 'false');

    fireEvent.click(screen.getByRole('button', { name: 'Abrir izquierdo' }));
    expect(left).toHaveAttribute('data-open', 'true');
    expect(right).toHaveAttribute('data-open', 'false');

    fireEvent.click(screen.getByRole('button', { name: 'Abrir derecho' }));
    expect(left).toHaveAttribute('data-open', 'false');
    expect(right).toHaveAttribute('data-open', 'true');
    expect(localStorage.getItem('antares.canvas.leftPanelOpen')).toBe('true');
    expect(localStorage.getItem('antares.canvas.rightPanelOpen')).toBe('true');
  });

  it('la edición por capas actualiza el editor, conserva undo y rechaza revisiones locales obsoletas', async () => {
    await renderReady();
    const base = currentStageDocument();
    const layer = { ...createLayer('text'), id: 'agent-title', value: 'Título del agente' };
    const result = {
      id: base.id,
      updatedAt: '2026-10-21T10:00:00.001Z',
      layers: [...base.layers, layer],
      fields: [],
      createdLayers: [{ id: layer.id, name: layer.name }],
    };
    const invoke = vi.spyOn(agentApi, 'agentCanvasApplyLayers').mockResolvedValue(result);
    try {
      await expect(
        getAgentCanvasEditor()?.applyLayers({ id: base.id, expected_updated_at: 'obsoleta', layers: [] }),
      ).rejects.toThrow('revisión');
      expect(invoke).not.toHaveBeenCalled();
      vi.mocked(queueCanvasCloudPush).mockRejectedValueOnce(new Error('Sin conexión'));
      await act(async () => {
        await getAgentCanvasEditor()?.applyLayers({
          id: base.id,
          expected_updated_at: base.updatedAt,
          layers: [layer],
        });
      });
      expect(currentStageDocument().layers).toEqual(result.layers);
      expect(getAgentCanvasEditor()?.dirty()).toBe(false);
      expect(queueCanvasCloudPush).toHaveBeenCalledWith(expect.objectContaining({ layers: result.layers }));
      fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true });
      await waitFor(() => expect(currentStageDocument().layers).toEqual(base.layers));
    } finally {
      invoke.mockRestore();
    }
  });

  it('una edición del usuario durante la llamada de capas se conserva y presenta conflicto', async () => {
    await renderReady();
    const base = currentStageDocument();
    const result = { id: base.id, updatedAt: '2026-10-21T10:00:00.001Z', layers: [], fields: [], createdLayers: [] };
    let finish = (_result: typeof result) => {};
    const invoke = vi.spyOn(agentApi, 'agentCanvasApplyLayers').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    try {
      const pending = getAgentCanvasEditor()?.applyLayers({
        id: base.id,
        expected_updated_at: base.updatedAt,
        layers: [],
      });
      act(() => latestStageActions?.onDrawLayer?.('rect', { x: 10, y: 10, w: 20, h: 20 }));
      const edited = currentStageDocument();
      await act(async () => {
        finish(result);
        await pending;
      });
      expect(currentStageDocument().layers).toEqual(edited.layers);
      expect(getAgentCanvasEditor()?.dirty()).toBe(true);
      expect(screen.getByTestId('sync-conflict-bar')).toBeTruthy();
    } finally {
      invoke.mockRestore();
    }
  });

  it.each([
    { placement: 'click', w: 0, h: 0, width: '50mm', height: '40mm' },
    { placement: 'drag', w: 20, h: 10, width: '20mm', height: '10mm' },
  ])('preserves negative coordinates and one undo entry for $placement placement', async ({ w, h, width, height }) => {
    await renderReady();
    const originalLayers = currentStageDocument().layers;

    act(() => latestStageActions?.onDrawLayer?.('rect', { x: -12, y: -5, w, h }));

    const layers = currentStageDocument().layers;
    expect(layers).toHaveLength(originalLayers.length + 1);
    expect(layers[layers.length - 1].cssVars).toMatchObject({
      '--translate-x': '-12mm',
      '--translate-y': '-5mm',
      '--width': width,
      '--height': height,
    });

    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(currentStageDocument().layers).toEqual(originalLayers);
  });

  it('crea la cuadrícula y sus fotos en una sola operación reversible', async () => {
    await renderReady();
    const original = currentStageDocument();
    act(() => latestStageActions?.onDrawLayer?.('grid', { x: 1, y: 2, w: 100, h: 80 }));
    const created = currentStageDocument().layers.slice(original.layers.length);
    expect(created.map(layer => layer.type)).toEqual(['grid', 'imageSlot', 'imageSlot', 'imageSlot', 'imageSlot']);
    const [grid, ...slots] = created;
    expect(slots.map(slot => slot.meta?.index)).toEqual([0, 1, 2, 3]);
    for (const slot of slots) {
      expect(slot.parentId).toBe(grid.id);
      expect(slot.pageIndex).toBe(grid.pageIndex);
    }
    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(currentStageDocument().layers).toEqual(original.layers);
    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true, shiftKey: true });
    expect(currentStageDocument().layers.slice(original.layers.length)).toEqual(created);
  });

  it('conserva la dirección del trazo y descarta herramientas que no crean capas', async () => {
    await renderReady();
    const original = currentStageDocument();
    const rect = { x: -10, y: 4, w: 30, h: 12, x0: 20, y0: 4, x1: -10, y1: 16 };
    for (const tool of ['select', 'hand', 'lasso', 'bend', 'cut'] as const) {
      act(() => latestStageActions?.onDrawLayer?.(tool, rect));
    }
    expect(currentStageDocument().layers).toEqual(original.layers);
    act(() => latestStageActions?.onDrawLayer?.('line', rect));
    const added = currentStageDocument().layers[original.layers.length];
    expect(added.meta?.path).toEqual({ points: [{ x: 30, y: 0 }, { x: 0, y: 12 }], closed: false });
    expect(added.cssVars).toMatchObject({ '--translate-x': '-10mm', '--translate-y': '4mm' });
    expect(latestStageTool).toBe('select');
  });

  it('ordena las capas bajo el cursor y limpia las opciones al abrir el menú en el fondo', async () => {
    docA.layers = [
      createLayer('rect', { id: 'back', name: 'Fondo', cssVars: boxCss('10mm', '10mm', '40mm', '40mm') }),
      createLayer('text', { id: 'front', name: 'Texto', cssVars: boxCss('10mm', '10mm', '40mm', '40mm') }),
    ];
    await renderReady();
    act(() => latestStageActions?.onContextMenu?.('front', 90, 120, { x: 15, y: 15 }));
    expect(latestMenu).toMatchObject({
      x: 90,
      y: 120,
      editKind: 'text',
      refIsText: true,
      underCursor: [{ id: 'front', name: 'Texto' }, { id: 'back', name: 'Fondo' }],
    });
    act(() => latestStageActions?.onContextMenu?.(null, 180, 240));
    expect(latestMenu).toMatchObject({ editKind: null, refIsText: false, underCursor: undefined });
  });

  it('distingue opacidad uniforme, mixta y sin selección al volver a seleccionar', async () => {
    docA.layers = [
      createLayer('rect', { id: 'a', cssVars: { '--opacity': '45' } }),
      createLayer('rect', { id: 'b', cssVars: { '--opacity': '45' } }),
      createLayer('rect', { id: 'c', cssVars: {} }),
    ];
    await renderReady();
    const select = (...ids: string[]) => act(() => latestStageActions?.onSelectIds?.(ids));
    select('a', 'b');
    expect(latestRightPanelProps?.bulkOpacityValue).toBe(45);
    select('b', 'c');
    expect(latestRightPanelProps?.bulkOpacityValue).toBeNull();
    select('c');
    expect(latestRightPanelProps?.bulkOpacityValue).toBe(100);
    select();
    expect(latestRightPanelProps?.bulkOpacityValue).toBeUndefined();
    select('a');
    expect(latestRightPanelProps?.bulkOpacityValue).toBe(45);
  });

  it('restores the previous tool when focus is lost while Space is held', async () => {
    await renderReady();
    expect(latestStageTool).toBe('select');

    fireEvent.keyDown(window, { code: 'Space', key: ' ' });
    expect(latestStageTool).toBe('hand');

    act(() => window.dispatchEvent(new Event('blur')));
    expect(latestStageTool).toBe('select');
  });

  it('el inspector recibe el margen de página y lo escribe en los ajustes', async () => {
    await renderReady();
    expect(latestRightPanelProps?.pageMarginMm).toBe(10);

    act(() => latestRightPanelProps?.onPageMarginChange?.(5));

    await waitFor(() => {
      expect(currentStageDocument().settings?.pageMarginMm).toBe(5);
    });
    expect(latestRightPanelProps?.pageMarginMm).toBe(5);
  });

  it('does not autosave a live preview that is cancelled', async () => {
    await renderReady();
    vi.mocked(api.canvasSave).mockClear();
    vi.useFakeTimers({ shouldAdvanceTime: true });

    act(() => latestRightPanelProps?.onPageMarginChange?.(5));
    const previewLayers = currentStageDocument().layers.map((layer, index) =>
      index === 0 ? { ...layer, name: 'Vista previa' } : layer,
    );
    act(() => latestStageActions?.onPreviewLayers?.(previewLayers));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(api.canvasSave).not.toHaveBeenCalled();

    act(() => latestStageActions?.onCancelGesture?.());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    expect(api.canvasSave).toHaveBeenCalledTimes(1);
    const saved = vi.mocked(api.canvasSave).mock.calls[0]![0] as CanvasDocument;
    expect(saved.settings?.pageMarginMm).toBe(5);
    expect(saved.layers[0]?.name).not.toBe('Vista previa');
    vi.useRealTimers();
  });

  it('aborts an active pointer gesture before Space activates the hand tool', async () => {
    await renderReady();
    const onAbort = vi.fn();
    createPointerGestureSession({ onMove: () => {}, onEnd: () => {}, onAbort });

    fireEvent.keyDown(window, { code: 'Space', key: ' ' });

    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(latestStageTool).toBe('hand');
    fireEvent.keyUp(window, { code: 'Space', key: ' ' });
  });

  it('skips bootstrap history when the active document revision changes before it resolves', async () => {
    let resolveHistory: (value: { past: CanvasDocument[]; future: CanvasDocument[] }) => void = () => {};
    const currentDocumentRef = { current: docA };
    const currentRevisionRef = { current: 0 };
    const restoreHistory = vi.fn();
    vi.mocked(api.canvasGetHistory).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveHistory = resolve;
        }),
    );

    renderHook(() =>
      useCanvasBootstrap({
        replaceDocument: (document) => {
          currentDocumentRef.current = document;
          currentRevisionRef.current = 1;
        },
        restoreHistory,
        historyReadyRef: { current: false },
        restoreGenerationRef: { current: 0 },
        currentDocumentRef,
        currentRevisionRef,
        setDocs: vi.fn(),
        setLoading: vi.fn(),
        runCloudSync: vi.fn(async () => {}),
      }),
    );
    await waitFor(() => {
      expect(api.canvasGetHistory).toHaveBeenCalledWith(docA.id);
    });

    currentRevisionRef.current = 2;
    await act(async () => {
      resolveHistory({ past: [{ ...docA, name: 'A undo state' }], future: [] });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(restoreHistory).not.toHaveBeenCalled();
  });

  it('clears selection from the previous page when navigating between pages', async () => {
    const doc = makeDoc('doc-pages', 'Pages');
    doc.pages = [
      { id: 'page-0', name: 'Página 1' },
      { id: 'page-1', name: 'Página 2' },
    ];
    const pageZeroLayer = createLayer('rect', { id: 'page-zero-layer', name: 'Capa página 1', pageIndex: 0 });
    const pageOneLayer = createLayer('rect', { id: 'page-one-layer', name: 'Capa página 2', pageIndex: 1 });
    doc.layers = [{ ...doc.layers[0]!, pageIndex: 0 }, pageZeroLayer, pageOneLayer];
    vi.mocked(api.canvasBootstrap).mockResolvedValue({
      documents: [{ id: doc.id, name: doc.name, updatedAt: doc.updatedAt! }],
      document: doc,
    });

    render(<CanvasView active />);
    await waitFor(() => expect(screen.getByText('Capa página 1')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Capa página 1'));
    await waitFor(() => {
      expect(document.querySelector('[data-layer-id="page-zero-layer"]')).toHaveAttribute('data-selected', 'true');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Página 2 A4' }));
    await waitFor(() => expect(screen.getByText('Capa página 2')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Página 1 A4' }));

    await waitFor(() => {
      expect(document.querySelector('[data-layer-id="page-zero-layer"]')).toHaveAttribute('data-selected', 'false');
    });
  });

  it('save-on-switch: canvasSave(A) before canvasGet(B) when opening another doc', async () => {
    const callOrder: string[] = [];
    vi.mocked(api.canvasSave).mockImplementation(async (doc: CanvasDocument) => {
      callOrder.push(`save:${doc.id}`);
      return { document: doc };
    });
    vi.mocked(api.canvasGet).mockImplementation(async (id: string) => {
      callOrder.push(`get:${id}`);
      return { document: id === docB.id ? docB : docA };
    });

    await renderReady();
    callOrder.length = 0;
    vi.mocked(api.canvasSave).mockClear();
    vi.mocked(api.canvasGet).mockClear();
    vi.mocked(api.canvasGet).mockImplementation(async (id: string) => {
      callOrder.push(`get:${id}`);
      return { document: id === docB.id ? docB : docA };
    });
    vi.mocked(api.canvasSave).mockImplementation(async (doc: CanvasDocument) => {
      callOrder.push(`save:${doc.id}`);
      return { document: doc };
    });

    fireEvent.click(screen.getByLabelText('Añadir página'));
    const fileSelect = screen.getByLabelText('Archivo abierto');
    fireEvent.change(fileSelect, { target: { value: docB.id } });

    await waitFor(() => {
      expect(callOrder).toContain(`save:${docA.id}`);
      expect(callOrder).toContain(`get:${docB.id}`);
    });
    expect(callOrder.indexOf(`save:${docA.id}`)).toBeLessThan(callOrder.indexOf(`get:${docB.id}`));
    expect(vi.mocked(api.canvasGetHistory)).toHaveBeenCalledWith(docB.id);
  });

  it('save-on-switch: canvasSave before canvasCreate on Nuevo', async () => {
    await renderReady();
    fireEvent.click(screen.getByLabelText('Añadir página'));
    vi.mocked(api.canvasSave).mockClear();
    vi.mocked(api.canvasCreate).mockClear();

    const callOrder: string[] = [];
    vi.mocked(api.canvasSave).mockImplementation(async (doc: CanvasDocument) => {
      callOrder.push(`save:${doc.id}`);
      return { document: doc };
    });
    vi.mocked(api.canvasCreate).mockImplementation(async () => {
      callOrder.push('create');
      return { document: makeDoc('doc-new', 'Sin título') };
    });

    fireEvent.click(screen.getByLabelText('Nuevo'));

    await waitFor(() => {
      expect(callOrder).toContain('create');
    });
    expect(callOrder[0]?.startsWith('save:')).toBe(true);
  });

  it('opens the template picker from the Plantillas button between Nuevo and Eliminar', async () => {
    await renderReady();

    const nuevo = screen.getByLabelText('Nuevo');
    const plantillas = screen.getByTestId('canvas-open-templates');
    const eliminar = screen.getByLabelText('Eliminar documento');
    expect(nuevo.compareDocumentPosition(plantillas) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(plantillas.compareDocumentPosition(eliminar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(plantillas);
    expect(await screen.findByRole('dialog', { name: 'Plantillas' })).toBeInTheDocument();
  });

  it('creates and saves a new document when a template is picked', async () => {
    vi.mocked(loadCanvasPresets).mockResolvedValue([
      {
        id: 'tpl-test',
        label: 'Plantilla X',
        create: () => {
          const doc = makeDoc('tpl-local', 'Plantilla X');
          doc.layers.push(createLayer('rect', { id: 'tpl-rect', name: 'De plantilla', pageIndex: 0 }));
          return doc;
        },
      },
    ]);
    vi.mocked(api.canvasCreate).mockResolvedValue({ document: makeDoc('doc-new', 'Sin título') });

    await renderReady();
    fireEvent.click(screen.getByTestId('canvas-open-templates'));
    fireEvent.click(await screen.findByRole('button', { name: 'Crear' }));

    await waitFor(() => expect(api.canvasCreate).toHaveBeenCalled());
    await waitFor(() => {
      expect((screen.getByLabelText('Nombre del documento') as HTMLInputElement).value).toBe('Plantilla X');
    });
    await waitFor(() => {
      const pushed = vi
        .mocked(queueCanvasCloudPush)
        .mock.calls.map(([doc]) => doc)
        .find((doc) => doc.name === 'Plantilla X');
      expect(pushed?.layers.some((l) => l.id === 'tpl-rect')).toBe(true);
    });
    expect(screen.queryByRole('dialog', { name: 'Plantillas' })).toBeNull();
  });

  it('waits for bootstrap history restoration before persisting it', async () => {
    let resolveBoot: (value: { documents: unknown[]; document: CanvasDocument }) => void = () => {};
    let resolveHistory: (value: { past: CanvasDocument[]; future: CanvasDocument[] }) => void = () => {};
    const restoredPast = [{ ...docA, name: 'Restored undo state' }];
    vi.mocked(api.canvasBootstrap).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveBoot = resolve;
        }),
    );
    vi.mocked(api.canvasGetHistory).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveHistory = resolve;
        }),
    );

    render(<CanvasView active />);
    await waitFor(() => {
      expect(api.canvasBootstrap).toHaveBeenCalled();
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    await act(async () => {
      resolveBoot({
        documents: [{ id: docA.id, name: docA.name, updatedAt: docA.updatedAt! }],
        document: docA,
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.canvasGetHistory).toHaveBeenCalledWith(docA.id);
    vi.mocked(api.canvasSaveHistory).mockClear();

    await act(async () => {
      vi.advanceTimersByTime(500);
      await Promise.resolve();
    });
    expect(api.canvasSaveHistory).not.toHaveBeenCalled();

    await act(async () => {
      resolveHistory({ past: restoredPast, future: [] });
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
      await Promise.resolve();
    });
    expect(api.canvasSaveHistory).toHaveBeenCalledWith(docA.id, restoredPast, []);
  });

  it('conflict keep-local consolidates with save+push force; same remote ts does not reappear; use-remote saves', async () => {
    const localDoc = makeDoc('doc-a', 'Local');
    const remoteDoc = makeDoc('doc-a', 'Remote');
    remoteDoc.updatedAt = '2026-07-31T12:00:00.000Z';
    localDoc.updatedAt = '2026-07-31T10:00:00.000Z';

    const conflict = {
      localDoc,
      remoteDoc,
      localUpdatedAt: localDoc.updatedAt!,
      remoteUpdatedAt: remoteDoc.updatedAt!,
    };

    let syncCalls = 0;
    syncCanvasDocuments.mockImplementation(async () => {
      syncCalls += 1;
      if (syncCalls === 1) {
        return {
          pulled: 0,
          pushed: 0,
          deletedLocal: 0,
          skipped: true,
          reason: 'no-supabase',
          pushErrors: 0,
        };
      }
      return {
        pulled: 0,
        pushed: 0,
        deletedLocal: 0,
        skipped: false,
        pushErrors: 0,
        conflict,
      };
    });

    vi.mocked(api.canvasBootstrap).mockResolvedValue({
      documents: [{ id: localDoc.id, name: localDoc.name, updatedAt: localDoc.updatedAt! }],
      document: localDoc,
    });

    await renderReady();
    await waitFor(() => expect(syncCalls).toBe(1));

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('sync-conflict-bar')).toBeInTheDocument();
    });

    vi.mocked(api.canvasSave).mockClear();
    vi.mocked(queueCanvasCloudPush).mockClear();
    fireEvent.click(screen.getByTestId('sync-conflict-keep-local'));

    await waitFor(() => {
      expect(screen.queryByTestId('sync-conflict-bar')).toBeNull();
    });
    await waitFor(() => {
      expect(api.canvasSave).toHaveBeenCalledWith(expect.objectContaining({ id: localDoc.id }), {
        touch: true,
        slim: true,
        expectedUpdatedAt: localDoc.updatedAt,
      });
    });
    expect(queueCanvasCloudPush).toHaveBeenCalledWith(expect.objectContaining({ id: localDoc.id }), {
      forceResurrect: true,
    });

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('sync-conflict-bar')).toBeNull();

    const newer = {
      ...conflict,
      remoteUpdatedAt: '2026-07-31T13:00:00.000Z',
      remoteDoc: { ...remoteDoc, updatedAt: '2026-07-31T13:00:00.000Z', name: 'Remote2' },
    };
    syncCanvasDocuments.mockResolvedValue({
      pulled: 0,
      pushed: 0,
      deletedLocal: 0,
      skipped: false,
      pushErrors: 0,
      conflict: newer,
    });

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      expect(screen.getByTestId('sync-conflict-bar')).toBeInTheDocument();
    });

    vi.mocked(api.canvasSave).mockClear();
    recordPendingCanvasPush({ id: localDoc.id });
    fireEvent.click(screen.getByTestId('sync-conflict-use-remote'));

    await waitFor(() => {
      expect(api.canvasSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Remote2' }), {
        touch: false,
        slim: true,
        expectedUpdatedAt: localDoc.updatedAt,
      });
      expect(pendingCanvasPushes()).not.toContainEqual({ id: localDoc.id });
    });
    expect(screen.queryByTestId('sync-conflict-bar')).toBeNull();
  });

  it.each(['keep-local', 'use-remote'] as const)('finishes %s before deleting the Canvas document', async (choice) => {
    await renderReady();
    const remoteDoc = { ...docA, name: 'Remote', updatedAt: '2026-07-31T12:00:00.000Z' };
    syncCanvasDocuments.mockResolvedValue({
      pulled: 0, pushed: 0, deletedLocal: 0, skipped: false, pushErrors: 0,
      conflict: { localDoc: docA, remoteDoc, localUpdatedAt: docA.updatedAt, remoteUpdatedAt: remoteDoc.updatedAt },
    });
    await act(async () => window.dispatchEvent(new Event('focus')));
    const resolveConflict = await screen.findByTestId(`sync-conflict-${choice}`);
    const serialize = Promise.withResolvers<undefined>();
    const started = Promise.withResolvers<undefined>();
    const prepare = choice === 'keep-local' ? serializeDocumentImages : persistDataUrlsAsCanvasAssets;
    vi.mocked(prepare).mockImplementationOnce(async (document) => {
      started.resolve(undefined);
      await serialize.promise;
      return document;
    });
    vi.mocked(api.canvasList).mockResolvedValue({ documents: [docB] });

    fireEvent.click(resolveConflict);
    await started.promise;
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar documento' }));
    await act(async () => serialize.resolve(undefined));
    await waitFor(() => expect(api.canvasDelete).toHaveBeenCalledWith(docA.id));
    expect(api.canvasSave).toHaveBeenCalledWith(expect.objectContaining({ id: docA.id }), expect.any(Object));
    expect(vi.mocked(api.canvasSave).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(api.canvasDelete).mock.invocationCallOrder[0],
    );
    await waitFor(() => expect(currentStageDocument().id).toBe(docB.id));
  });

  it('keeps sidebar docs when refreshList fails transiently', async () => {
    await renderReady();
    expect(screen.getByLabelText('Archivo abierto')).toBeInTheDocument();

    vi.mocked(api.canvasList).mockRejectedValueOnce(new Error('IPC down'));
    fireEvent.click(screen.getByLabelText('Guardar'));

    await waitFor(() => {
      expect(api.canvasSave).toHaveBeenCalled();
    });
    const select = screen.getByLabelText('Archivo abierto') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(expect.arrayContaining([docA.id, docB.id]));

    vi.mocked(api.canvasList).mockResolvedValue({
      documents: [
        { id: docA.id, name: docA.name, updatedAt: docA.updatedAt! },
        { id: docB.id, name: docB.name, updatedAt: docB.updatedAt! },
        { id: 'doc-c', name: 'Gamma', updatedAt: '2026-07-31T12:00:00.000Z' },
      ],
    });
    fireEvent.click(screen.getByLabelText('Guardar'));
    await waitFor(() => {
      const sel = screen.getByLabelText('Archivo abierto') as HTMLSelectElement;
      expect([...sel.options].some((o) => o.value === 'doc-c')).toBe(true);
    });
  });

  it('keeps autosave enabled after StrictMode replays effects', async () => {
    render(
      <StrictMode>
        <CanvasView active />
      </StrictMode>,
    );
    await waitFor(() => expect(screen.getByTestId('mock-design-stage')).toBeInTheDocument());
    await waitFor(() => expect(api.canvasBootstrap).toHaveBeenCalled());
    vi.mocked(api.canvasSave).mockClear();

    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByLabelText('Añadir página'));
      await act(async () => {
        vi.advanceTimersByTime(1200);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(api.canvasSave).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries autosave after an edit occurs during an in-flight save', async () => {
    let resolveSave: (value: { document: CanvasDocument }) => void = () => {};
    await renderReady();
    vi.mocked(api.canvasSave).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );
    vi.mocked(api.canvasSave).mockClear();
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByLabelText('Añadir página'));
      await act(async () => {
        vi.advanceTimersByTime(1200);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(api.canvasSave).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByLabelText('Añadir página'));
      await act(async () => {
        resolveSave({ document: docA });
        await Promise.resolve();
        await Promise.resolve();
      });

      await act(async () => {
        vi.advanceTimersByTime(1199);
      });
      expect(api.canvasSave).toHaveBeenCalledTimes(1);
      await act(async () => {
        vi.advanceTimersByTime(1);
        await Promise.resolve();
      });
      expect(api.canvasSave).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry autosave when a save fails without new edits', async () => {
    await renderReady();
    vi.mocked(api.canvasSave).mockRejectedValue(new Error('backend down'));
    vi.mocked(api.canvasSave).mockClear();
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByLabelText('Añadir página'));
      await act(async () => {
        vi.advanceTimersByTime(1200);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(api.canvasSave).toHaveBeenCalledTimes(1);

      await act(async () => {
        vi.advanceTimersByTime(5000);
        await Promise.resolve();
      });
      expect(api.canvasSave).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries autosave after memory pressure without requiring another edit', async () => {
    await renderReady();
    vi.mocked(api.canvasSave)
      .mockRejectedValueOnce({
        category: 'MEMORY_PRESSURE',
        details: { retry_after_ms: 2000 },
      })
      .mockImplementation(async (doc: CanvasDocument) => ({ document: doc }));
    vi.mocked(api.canvasSave).mockClear();
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByLabelText('Añadir página'));
      await act(async () => {
        vi.advanceTimersByTime(1200);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(api.canvasSave).toHaveBeenCalledTimes(1);

      await act(async () => {
        vi.advanceTimersByTime(1999);
        await Promise.resolve();
      });
      expect(api.canvasSave).toHaveBeenCalledTimes(1);

      await act(async () => {
        vi.advanceTimersByTime(1);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(api.canvasSave).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('persists history at 500ms and autosaves at 1200ms without rewriting unchanged history', async () => {
    await renderReady();
    vi.mocked(api.canvasSaveHistory).mockClear();
    vi.mocked(api.canvasSave).mockClear();
    vi.useFakeTimers();
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    try {
      fireEvent.click(screen.getByLabelText('Añadir página'));

      await advance(499);
      expect(api.canvasSaveHistory).not.toHaveBeenCalled();
      await advance(1);
      expect(api.canvasSaveHistory).toHaveBeenCalledTimes(1);
      expect(vi.mocked(api.canvasSaveHistory).mock.calls.at(0)![1].length).toBeGreaterThan(0);

      await advance(699);
      expect(api.canvasSaveHistory).toHaveBeenCalledTimes(1);
      expect(api.canvasSave).not.toHaveBeenCalled();
      await advance(1);
      expect(api.canvasSave).toHaveBeenCalled();
      const callsAfterSave = vi.mocked(api.canvasSaveHistory).mock.calls.length;
      await advance(2000);
      expect(api.canvasSaveHistory).toHaveBeenCalledTimes(callsAfterSave);
    } finally {
      vi.useRealTimers();
    }
  });

  it('flushes autosave when active becomes false before the debounce fires', async () => {
    const { rerender } = render(<CanvasView active />);
    await waitFor(() => {
      expect(screen.queryByTestId('mock-design-stage')).toBeTruthy();
    });
    await waitFor(() => {
      expect(api.canvasBootstrap).toHaveBeenCalled();
    });

    vi.mocked(api.canvasSave).mockClear();
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByLabelText('Añadir página'));

      await act(async () => {
        vi.advanceTimersByTime(200);
      });
      expect(api.canvasSave).not.toHaveBeenCalled();

      await act(async () => {
        rerender(<CanvasView active={false} />);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(api.canvasSave).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('registers beforeunload and fires a best-effort save while the doc is dirty', async () => {
    await renderReady();

    const addSpy = vi.spyOn(window, 'addEventListener');
    fireEvent.click(screen.getByLabelText('Añadir página'));

    await act(async () => {
      await Promise.resolve();
    });

    const registered = addSpy.mock.calls.find((c) => c[0] === 'beforeunload');
    expect(registered).toBeTruthy();
    const handler = registered![1] as (e: BeforeUnloadEvent) => void;

    const ev = { returnValue: '', preventDefault: vi.fn() } as unknown as BeforeUnloadEvent;
    handler(ev);
    expect(ev.preventDefault).not.toHaveBeenCalled();
    await act(async () => {
      await Promise.resolve();
    });
    expect(api.canvasSave).toHaveBeenCalled();

    addSpy.mockRestore();
  });

  it('imports a PDF only after the job completes and exposes cancellation', async () => {
    const importedLayer = {
      id: 'pdf-layer-1',
      type: 'rect' as const,
      name: 'PDF rect',
      value: '',
      pageIndex: 0,
      cssVars: boxCss('0mm', '0mm', '10mm', '10mm'),
    };
    const report = {
      importedCount: 1,
      skippedCount: 0,
      pagesProcessed: 1,
      issues: [],
      warnings: [],
    };
    pdfImportMocks.inspectPdfFile.mockResolvedValue({
      pageCount: 1,
      pageSizes: [{ widthPt: 612, heightPt: 792 }],
      hasMixedPageSizes: false,
    });
    pdfImportMocks.importPdfFile.mockResolvedValue({
      sourceName: 'import.pdf',
      fragment: {
        pages: [{ id: 'pdf-page-1', name: 'PDF Página 1' }],
        layers: [importedLayer],
        fields: [],
        firstPageIndex: 0,
        importedLayerIds: [importedLayer.id],
        report,
      },
      report,
    });

    await renderReady();
    const file = new File(['%PDF-1.7'], 'import.pdf', { type: 'application/pdf' });
    fireEvent.click(screen.getByRole('button', { name: 'Importar PDF' }));
    fireEvent.change(screen.getByLabelText('Archivo PDF'), { target: { files: [file] } });

    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Importar' }));
    await waitFor(() =>
      expect(pdfImportMocks.importPdfFile).toHaveBeenCalledWith(
        file,
        expect.objectContaining({ pageStart: 1, pageEnd: 1, mixedPagePolicy: 'reject' }),
      ),
    );
    await waitFor(() => expect(screen.getByText(/1 importado · 0 aproximados/)).toBeInTheDocument());
    expect(screen.getByText('PDF rect')).toBeInTheDocument();

    let signal: AbortSignal | undefined;
    let resolveImport: ((value: unknown) => void) | undefined;
    pdfImportMocks.importPdfFile.mockImplementationOnce((_source: File, options: { signal?: AbortSignal }) => {
      signal = options.signal;
      return new Promise((resolve) => {
        resolveImport = resolve;
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Importar PDF' }));
    fireEvent.change(screen.getByLabelText('Archivo PDF'), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Importar' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancelar' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(signal?.aborted).toBe(true);
    resolveImport?.({
      sourceName: 'import.pdf',
      fragment: { pages: [], layers: [], fields: [], firstPageIndex: 0, importedLayerIds: [], report },
      report,
    });
  });
});

describe('CanvasView shortcuts (F2, Ctrl+Shift+L/H) y punto dirty', () => {
  beforeAll(() => {
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      value: function scrollIntoView() {},
      writable: true,
      configurable: true,
    });
  });

  async function renderReadyWithRect() {
    const doc = makeDoc('doc-kbd', 'Kbd');
    doc.layers.push(
      createLayer('rect', {
        id: 'r1',
        name: 'Caja',
        cssVars: { '--translate-x': '10mm' },
      }),
    );
    vi.mocked(api.canvasBootstrap).mockResolvedValue({
      documents: [{ id: doc.id, name: doc.name, updatedAt: doc.updatedAt! }],
      document: doc,
    });
    render(<CanvasView active />);
    await waitFor(() => expect(screen.getByText('Caja')).toBeTruthy());
  }

  it('F2 renombra una capa desde la sidebar y permite volver a editarla', async () => {
    await renderReadyWithRect();
    fireEvent.click(screen.getByText('Caja'));
    fireEvent.keyDown(window, { key: 'F2' });
    const input = await screen.findByLabelText('Nombre de capa');
    expect(input).toHaveValue('Caja');
    fireEvent.change(input, { target: { value: 'Caja nueva' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('Caja nueva');

    fireEvent.keyDown(window, { key: 'F2' });
    const reopened = await screen.findByLabelText('Nombre de capa');
    expect(reopened).toHaveValue('Caja nueva');
    fireEvent.change(reopened, { target: { value: 'Descartar' } });
    fireEvent.keyDown(reopened, { key: 'Escape' });
    expect(await screen.findByText('Caja nueva')).toBeVisible();
  });

  it('agrupa una repetición de flecha en una sola entrada de undo', async () => {
    await renderReadyWithRect();
    fireEvent.click(screen.getByText('Caja'));

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'ArrowRight', repeat: true });
    fireEvent.keyUp(window, { key: 'ArrowRight' });
    await waitFor(() => {
      expect(currentStageDocument().layers.find((layer) => layer.id === 'r1')?.cssVars['--translate-x']).toBe('12mm');
    });

    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true });
    await waitFor(() => {
      expect(currentStageDocument().layers.find((layer) => layer.id === 'r1')?.cssVars['--translate-x']).toBe('10mm');
    });
  });

  it('Ctrl+Shift+L bloquea/desbloquea y Ctrl+Shift+H oculta/muestra la selección', async () => {
    await renderReadyWithRect();
    expect(screen.queryByTestId('canvas-save-dirty')).toBeNull();
    fireEvent.click(screen.getByText('Caja'));
    const row = () => document.querySelector('[data-layer-id="r1"]');

    fireEvent.keyDown(window, { key: 'L', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(row()?.getAttribute('data-locked')).toBe('true'));
    expect(screen.getByTestId('canvas-save-dirty')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'L', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(row()?.getAttribute('data-locked')).toBe('false'));

    fireEvent.keyDown(window, { key: 'H', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(row()?.getAttribute('data-dimmed')).toBe('true'));

    fireEvent.keyDown(window, { key: 'H', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(row()?.getAttribute('data-dimmed')).toBe('false'));
  });

  it('los atajos globales no alternan la paleta mientras está abierta', async () => {
    await renderReadyWithRect();
    fireEvent.keyDown(window, { code: 'KeyK', ctrlKey: true });
    await waitFor(() => expect(screen.queryByTestId('canvas-command-palette')).toBeTruthy());

    fireEvent.keyDown(window, { code: 'KeyP', ctrlKey: true });
    expect(screen.queryByTestId('canvas-command-palette')).toBeTruthy();

    const input = screen.getByLabelText(/Buscar acci/i);
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('canvas-command-palette')).toBeNull());
  });
});
