import { useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react';
import type { CanvasContextMenuState } from '../editor/ContextMenu';
import type { ViewportNavApi } from '../editor/DesignStage';
import type { InlineEditStartOpts, InlineTextStyle } from '../ops/inlineEdit';
import type { CanvasDocument, CanvasLayer, CanvasMode, CanvasTool, LayerCssVars } from '../types';
import { dispatchCanvasKeydown } from './canvasKeyboardDispatch';

export interface CanvasKeyboardInput {
  onKeyDownRef: MutableRefObject<(e: KeyboardEvent) => void>;
  mode: CanvasMode;
  isTemplatePickerOpen: boolean;
  paletteOpen: boolean;
  pathEditingLayerId: string | null;
  editingLayerId: string | null;
  eyedropperActive: boolean;
  previewOpen: boolean;
  enteredGroupId: string | null;
  tool: CanvasTool;
  pageIndex: number;
  selectedIds: string[];
  pageLayers: CanvasLayer[];
  document: CanvasDocument;
  setDocument: (doc: CanvasDocument) => void;
  setAllLayers: (layers: CanvasLayer[]) => void;
  nudgeLayersLive: (ids: string[], dx: number, dy: number) => void;
  setSelectedIds: (ids: string[]) => void;
  setTool: Dispatch<SetStateAction<CanvasTool>>;
  setRenameRequest: Dispatch<SetStateAction<{ layerId: string; nonce: number } | null>>;
  setPaletteOpen: Dispatch<SetStateAction<boolean>>;
  openFind: () => void;
  setShowShortcuts: Dispatch<SetStateAction<boolean>>;
  setEyedropperActive: Dispatch<SetStateAction<boolean>>;
  setContextMenu: Dispatch<SetStateAction<CanvasContextMenuState | null>>;
  setPathEditingLayerId: Dispatch<SetStateAction<string | null>>;
  setPreviewOpen: Dispatch<SetStateAction<boolean>>;
  setEnteredGroupId: Dispatch<SetStateAction<string | null>>;
  setGestureAbortToken: Dispatch<SetStateAction<number>>;
  commitInlineEdit: () => void;
  startInlineEdit: (id: string, opts?: InlineEditStartOpts) => void;
  onInlineEditValue: (id: string, value: string, contentHeightPx?: number, zoom?: number) => void;
  onInlineEditStyle: (id: string, style: InlineTextStyle) => void;
  startContainerOrInlineEdit: (id: string, opts?: InlineEditStartOpts) => void;
  runUndo: () => void;
  runRedo: () => void;
  copyLayersToClipboard: (layers: CanvasLayer[]) => unknown;
  cutLayersToClipboard: (rootIds: string[]) => string[];
  pasteClipboard: (offsetMm?: number) => unknown;
  pasteReplaceClipboard: () => unknown;
  sealPanelAndAbortGesture: () => void;
  cancelPageLayersGesture: () => void;
  onPanelCommitLive: () => void;
  toggleBothPanels: () => void;
  zoomToFit: () => void;
  zoomToSelection: () => void;
  onSave: () => unknown;
  propsClipboardRef: MutableRefObject<Partial<LayerCssVars> | null>;
  toolBeforeSpaceRef: MutableRefObject<CanvasTool | null>;
  viewportNavRef: RefObject<ViewportNavApi | null>;
  gestureBaselineRef: RefObject<CanvasDocument | null>;
  panelBaselineRef: RefObject<CanvasDocument | null>;
}

export function useCanvasKeyboard(input: CanvasKeyboardInput): void {
  const lastDuplicateRef = useRef<{ sourceIds: string[]; newIds: string[] } | null>(null);
  const {
    onKeyDownRef,
    mode,
    isTemplatePickerOpen,
    paletteOpen,
    pathEditingLayerId,
    editingLayerId,
    eyedropperActive,
    previewOpen,
    enteredGroupId,
    tool,
    pageIndex,
    selectedIds,
    pageLayers,
    document: historyDoc,
    setDocument: setHistoryDoc,
    setAllLayers,
    nudgeLayersLive,
    setSelectedIds,
    setTool,
    setRenameRequest,
    setPaletteOpen,
    openFind,
    setShowShortcuts,
    setEyedropperActive,
    setContextMenu,
    setPathEditingLayerId,
    setPreviewOpen,
    setEnteredGroupId,
    setGestureAbortToken,
    commitInlineEdit,
    startInlineEdit,
    onInlineEditValue,
    onInlineEditStyle,
    startContainerOrInlineEdit,
    runUndo,
    runRedo,
    copyLayersToClipboard,
    cutLayersToClipboard,
    pasteClipboard,
    pasteReplaceClipboard,
    sealPanelAndAbortGesture,
    cancelPageLayersGesture,
    onPanelCommitLive,
    toggleBothPanels,
    zoomToFit,
    zoomToSelection,
    onSave,
    propsClipboardRef,
    toolBeforeSpaceRef,
    viewportNavRef,
    gestureBaselineRef,
    panelBaselineRef,
  } = input;

  useEffect(() => {
    onKeyDownRef.current = (event: KeyboardEvent) => {
      dispatchCanvasKeydown(event, {
        onKeyDownRef,
        mode,
        isTemplatePickerOpen,
        paletteOpen,
        pathEditingLayerId,
        editingLayerId,
        eyedropperActive,
        previewOpen,
        enteredGroupId,
        tool,
        pageIndex,
        selectedIds,
        pageLayers,
        document: historyDoc,
        setDocument: setHistoryDoc,
        setAllLayers,
        nudgeLayersLive,
        setSelectedIds,
        setTool,
        setRenameRequest,
        setPaletteOpen,
        openFind,
        setShowShortcuts,
        setEyedropperActive,
        setContextMenu,
        setPathEditingLayerId,
        setPreviewOpen,
        setEnteredGroupId,
        setGestureAbortToken,
        commitInlineEdit,
        startInlineEdit,
        onInlineEditValue,
        onInlineEditStyle,
        startContainerOrInlineEdit,
        runUndo,
        runRedo,
        copyLayersToClipboard,
        cutLayersToClipboard,
        pasteClipboard,
        pasteReplaceClipboard,
        sealPanelAndAbortGesture,
        cancelPageLayersGesture,
        onPanelCommitLive,
        toggleBothPanels,
        zoomToFit,
        zoomToSelection,
        onSave,
        propsClipboardRef,
        toolBeforeSpaceRef,
        viewportNavRef,
        gestureBaselineRef,
        panelBaselineRef,
        lastDuplicateRef,
      });
    };
  }, [
    onKeyDownRef,
    mode,
    isTemplatePickerOpen,
    paletteOpen,
    pathEditingLayerId,
    editingLayerId,
    eyedropperActive,
    previewOpen,
    enteredGroupId,
    tool,
    pageIndex,
    selectedIds,
    pageLayers,
    historyDoc,
    setHistoryDoc,
    setAllLayers,
    nudgeLayersLive,
    setSelectedIds,
    setTool,
    setRenameRequest,
    setPaletteOpen,
    openFind,
    setShowShortcuts,
    setEyedropperActive,
    setContextMenu,
    setPathEditingLayerId,
    setPreviewOpen,
    setEnteredGroupId,
    setGestureAbortToken,
    commitInlineEdit,
    startInlineEdit,
    onInlineEditValue,
    onInlineEditStyle,
    startContainerOrInlineEdit,
    runUndo,
    runRedo,
    copyLayersToClipboard,
    cutLayersToClipboard,
    pasteClipboard,
    pasteReplaceClipboard,
    sealPanelAndAbortGesture,
    cancelPageLayersGesture,
    onPanelCommitLive,
    toggleBothPanels,
    zoomToFit,
    zoomToSelection,
    onSave,
    propsClipboardRef,
    toolBeforeSpaceRef,
    viewportNavRef,
    gestureBaselineRef,
    panelBaselineRef,
  ]);
}
