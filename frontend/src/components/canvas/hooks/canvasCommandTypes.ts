import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react';
import type { CanvasDocument, CanvasLayer, LayerCssVars } from '../types';
import type { ViewportNavApi } from '../editor/DesignStage';

export type RenameRequest = { layerId: string; nonce: number };

export interface DocumentActions {
  selectedIds: string[];
  pageLayers: CanvasLayer[];
  document: CanvasDocument;
  setDocument: (doc: CanvasDocument) => void;
  setAllLayers: (layers: CanvasLayer[]) => void;
  setEyedropperActive: Dispatch<SetStateAction<boolean>>;
  sealPanelAndAbortGesture: () => void;
}

export interface ClipboardActions {
  copyLayersToClipboard: (layers: CanvasLayer[]) => unknown;
  cutLayersToClipboard: (rootIds: string[]) => string[];
  pasteClipboard: (offsetMm?: number) => unknown;
  propsClipboardRef: MutableRefObject<Partial<LayerCssVars> | null>;
}

export interface EditorCommands extends DocumentActions, ClipboardActions {
  paletteOpen: boolean;
  pageIndex: number;
  setSelectedIds: (ids: string[]) => void;
  setRenameRequest: Dispatch<SetStateAction<RenameRequest | null>>;
  openFind: () => void;
  setShowShortcuts: Dispatch<SetStateAction<boolean>>;
  runUndo: () => void;
  runRedo: () => void;
  pasteReplaceClipboard: () => unknown;
  toggleBothPanels: () => void;
  zoomToFit: () => void;
  zoomToSelection: () => void;
  viewportNavRef: RefObject<ViewportNavApi | null>;
}
