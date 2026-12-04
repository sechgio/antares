import { useCallback, useImperativeHandle, useMemo, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { PanelLeft, PanelRight } from 'lucide-react';
import { WithHoverTooltip } from '@/components/ui/HoverTooltip';
import type { CanvasDocument, CanvasGuide, CanvasLayer, CanvasTool } from '../types';
import { A4_HEIGHT_PX, A4_WIDTH_PX } from '../types';
import { MM_TO_PX, type DrawRect } from '../ops/drawHelpers';
import { selectionBounds } from '../ops/selectionTransform';
import { fitZoomForViewport, zoomToFitRectMm } from '../ops/viewportNav';
import type {
  InlineEditStartOpts,
  InlineSelectionRange,
  InlineTextStyle,
} from '../ops/inlineEdit';
import { useSmoothViewport } from '../hooks/useSmoothViewport';
import Artboard from './Artboard';
import ZoomMenu from './ZoomMenu';
import Button from '@/components/ui/Button';

export type ViewportNavApi = {
  getZoom: () => number;
  getPan: () => { x: number; y: number };
  setZoom: (zoom: number | ((prev: number) => number)) => void;
  setPan: (pan: { x: number; y: number }) => void;
  zoomToFit: () => void;
  zoomToSelection: (ids?: string[]) => void;
  animateTo: (target: { zoom: number; pan: { x: number; y: number } }) => void;
};

interface DesignStageProps {
  navRef: Ref<ViewportNavApi | null>;
  document: CanvasDocument;
  pageLayers: CanvasLayer[];
  pageIndex?: number;
  selectedIds: string[];
  tool: CanvasTool;
  editingLayerId: string | null;
  editingSelectAll: boolean;
  editingRange?: InlineSelectionRange | null;
  pathEditingLayerId?: string | null;
  onSelect: (id: string | null, additive?: boolean) => void;
  onSelectIds: (ids: string[]) => void;
  onChangeLayers: (layers: CanvasLayer[]) => void;
  onPreviewLayers: (layers: CanvasLayer[]) => void;
  onCommitGesture: () => void;
  onCancelGesture?: () => void;
  onDrawLayer: (tool: CanvasTool, rect: DrawRect) => void;
  onStartEdit: (id: string, opts?: InlineEditStartOpts) => void;
  onStartPathEdit?: (id: string) => void;
  onEditValue: (id: string, value: string, contentHeightPx?: number, zoom?: number) => void;
  onFitTextHeight: (id: string, contentHeightPx: number, zoom: number) => void;
  onEditStyle?: (id: string, style: InlineTextStyle) => void;
  onCommitEdit: () => void;
  onContextMenu: (
    layerId: string | null,
    clientX: number,
    clientY: number,
    pointMm?: { x: number; y: number },
  ) => void;
  onUpsertGuide?: (guide: CanvasGuide) => void;
  onCommitGuideCreate?: (guide: CanvasGuide) => void;
  onMoveGuide?: (id: string, posMm: number) => void;
  onNudgeGuide?: (id: string, deltaMm: number) => void;
  onRemoveGuide?: (id: string) => void;
  onCancelGuideCreate?: (id: string) => void;
  showRulers?: boolean;
  onToggleRulers?: () => void;
  snapToGrid?: boolean;
  gridSizeMm?: number;
  onToggleSnapToGrid?: () => void;
  zoomPortalTarget?: HTMLElement | null;
  zoomFallbackSlotRef?: (el: HTMLDivElement | null) => void;
  showZoomFallback?: boolean;
  showLeftReopen?: boolean;
  showRightReopen?: boolean;
  onShowLeftPanel?: () => void;
  onShowRightPanel?: () => void;
  reopenDisabled?: boolean;
  gestureAbortToken?: number;
  enteredGroupId?: string | null;
  onExitGroupEdit?: () => void;
  eyedropperActive?: boolean;
  onEyedropperPick?: (color: string) => void;
  children?: React.ReactNode;
}

export default function DesignStage({
  navRef,
  document,
  pageLayers,
  pageIndex = 0,
  selectedIds,
  tool,
  editingLayerId,
  editingSelectAll,
  editingRange = null,
  pathEditingLayerId = null,
  onSelect,
  onSelectIds,
  onChangeLayers,
  onPreviewLayers,
  onCommitGesture,
  onCancelGesture,
  onDrawLayer,
  onStartEdit,
  onStartPathEdit,
  onEditValue,
  onFitTextHeight,
  onEditStyle,
  onCommitEdit,
  onContextMenu,
  onUpsertGuide,
  onCommitGuideCreate,
  onMoveGuide,
  onNudgeGuide,
  onRemoveGuide,
  onCancelGuideCreate,
  showRulers = false,
  onToggleRulers,
  snapToGrid = false,
  gridSizeMm,
  onToggleSnapToGrid,
  zoomPortalTarget = null,
  zoomFallbackSlotRef,
  showZoomFallback = false,
  showLeftReopen = false,
  showRightReopen = false,
  onShowLeftPanel,
  onShowRightPanel,
  reopenDisabled = false,
  gestureAbortToken = 0,
  enteredGroupId = null,
  onExitGroupEdit,
  eyedropperActive = false,
  onEyedropperPick,
  children,
}: DesignStageProps) {
  const { zoom, pan, setZoom, setPan, setLive, animateTo, startInertia, cancelInertia, getZoom, getPan, subscribe } =
    useSmoothViewport(1);

  const camera = useMemo(
    () => ({ subscribe, getZoom, getPan, setLive }),
    [subscribe, getZoom, getPan, setLive],
  );

  const handleEditValue = useCallback(
    (id: string, v: string, h?: number) => onEditValue(id, v, h, 1),
    [onEditValue],
  );
  const handleFitTextHeight = useCallback(
    (id: string, h: number) => onFitTextHeight(id, h, 1),
    [onFitTextHeight],
  );

  const animateZoomTo = useCallback(
    (z: number) => animateTo({ zoom: z, pan: getPan() }),
    [animateTo, getPan],
  );

  const artboardDocument = useMemo(
    () => ({ ...document, layers: pageLayers }),
    [document, pageLayers],
  );

  const zoomToFit = useCallback(() => {
    const el = window.document.querySelector<HTMLElement>('[data-testid="canvas-viewport"]');
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const fitZ = fitZoomForViewport(width, height, A4_WIDTH_PX, A4_HEIGHT_PX);
    animateTo({ zoom: fitZ, pan: { x: 0, y: 0 } });
  }, [animateTo]);

  const zoomToSelection = useCallback(
    (ids: string[] = selectedIds) => {
      const bounds = selectionBounds(pageLayers, ids);
      if (!bounds) {
        zoomToFit();
        return;
      }
      const el = window.document.querySelector<HTMLElement>('[data-testid="canvas-viewport"]');
      if (!el) return;
      const { width, height } = el.getBoundingClientRect();
      const next = zoomToFitRectMm(
        width,
        height,
        bounds,
        { widthMm: document.page.widthMm, heightMm: document.page.heightMm },
        MM_TO_PX,
      );
      animateTo(next);
    },
    [document.page.heightMm, document.page.widthMm, pageLayers, selectedIds, zoomToFit, animateTo],
  );

  useImperativeHandle(
    navRef,
    () => ({
      getZoom,
      getPan,
      setZoom,
      setPan,
      zoomToFit,
      zoomToSelection,
      animateTo,
    }),
    [getZoom, getPan, setZoom, setPan, zoomToFit, zoomToSelection, animateTo],
  );

  return (
    <div className="relative h-full min-h-0 min-w-0 flex-1 isolate">
      <Artboard
        document={artboardDocument}
        selectedIds={selectedIds}
        zoom={zoom}
        tool={tool}
        pan={pan}
        camera={camera}
        pageIndex={pageIndex}
        editingLayerId={editingLayerId}
        editingSelectAll={editingSelectAll}
        editingRange={editingRange}
        pathEditingLayerId={pathEditingLayerId}
        onPan={setPan}
        onSelect={onSelect}
        onSelectIds={onSelectIds}
        onChangeLayers={onChangeLayers}
        onPreviewLayers={onPreviewLayers}
        onCommitGesture={onCommitGesture}
        onCancelGesture={onCancelGesture}
        onZoom={setZoom}
        onDrawLayer={onDrawLayer}
        onStartEdit={onStartEdit}
        onStartPathEdit={onStartPathEdit}
        onEditValue={handleEditValue}
        onFitTextHeight={handleFitTextHeight}
        onEditStyle={onEditStyle}
        onCommitEdit={onCommitEdit}
        onContextMenu={onContextMenu}
        onUpsertGuide={onUpsertGuide}
        onCommitGuideCreate={onCommitGuideCreate}
        onMoveGuide={onMoveGuide}
        onNudgeGuide={onNudgeGuide}
        onRemoveGuide={onRemoveGuide}
        onCancelGuideCreate={onCancelGuideCreate}
        showRulers={showRulers}
        snapToGrid={snapToGrid}
        gridSizeMm={gridSizeMm}
        onStartInertia={startInertia}
        onCancelInertia={cancelInertia}
        gestureAbortToken={gestureAbortToken}
        enteredGroupId={enteredGroupId}
        onExitGroupEdit={onExitGroupEdit}
        eyedropperActive={eyedropperActive}
        onEyedropperPick={onEyedropperPick}
      />
      {showLeftReopen && onShowLeftPanel ? (
        <div
          className="pointer-events-auto absolute left-3 top-3 z-30"
          style={showRulers ? { top: 'calc(20px + 0.75rem)', left: 'calc(20px + 0.75rem)' } : undefined}
        >
          <WithHoverTooltip label="Mostrar panel izquierdo" placement="bottom">
            <Button variant="none" size="none"
              className="canvas-icon-btn canvas-panel-reopen"
              data-testid="canvas-reopen-left-panel"
              disabled={reopenDisabled}
              onClick={onShowLeftPanel}
              aria-label="Mostrar panel izquierdo"
            >
              <PanelLeft className="h-3.5 w-3.5" />
            </Button>
          </WithHoverTooltip>
        </div>
      ) : null}
      {showZoomFallback || showRightReopen ? (
        <div
          className="pointer-events-auto absolute right-3 top-3 z-30 flex items-center gap-0.5"
          data-testid="canvas-stage-right-chrome"
          style={showRulers ? { top: 'calc(20px + 0.75rem)' } : undefined}
        >
          {showZoomFallback ? (
            <div ref={zoomFallbackSlotRef} data-testid="canvas-zoom-slot-fallback" />
          ) : null}
          {showRightReopen && onShowRightPanel ? (
            <WithHoverTooltip label="Mostrar panel derecho" placement="bottom">
              <Button variant="none" size="none"
                className="canvas-icon-btn canvas-panel-reopen"
                data-testid="canvas-reopen-right-panel"
                disabled={reopenDisabled}
                onClick={onShowRightPanel}
                aria-label="Mostrar panel derecho"
              >
                <PanelRight className="h-3.5 w-3.5" />
              </Button>
            </WithHoverTooltip>
          ) : null}
        </div>
      ) : null}
      {zoomPortalTarget
        ? createPortal(
            <ZoomMenu
              zoom={zoom}
              onZoom={animateZoomTo}
              onZoomFit={zoomToFit}
              onZoomSelection={selectedIds.length ? () => zoomToSelection() : undefined}
              showRulers={showRulers}
              onToggleRulers={onToggleRulers}
              snapToGrid={snapToGrid}
              onToggleSnapToGrid={onToggleSnapToGrid}
            />,
            zoomPortalTarget,
          )
        : null}
      {children}
    </div>
  );
}
