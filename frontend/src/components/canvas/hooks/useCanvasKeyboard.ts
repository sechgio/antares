import type { EditorCommands } from './canvasCommandTypes';
import { useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react';
import type { CanvasContextMenuState } from '../editor/ContextMenu';
import type { InlineEditStartOpts, InlineTextStyle } from '../ops/inlineEdit';
import type { CanvasDocument, CanvasMode, CanvasTool } from '../types';
import { dispatchCanvasKeydown } from './canvasKeyboardDispatch';

export interface CanvasKeyboardInput extends EditorCommands {
  onKeyDownRef: MutableRefObject<(e: KeyboardEvent) => void>;
  mode: CanvasMode;
  isTemplatePickerOpen: boolean;
  pathEditingLayerId: string | null;
  editingLayerId: string | null;
  eyedropperActive: boolean;
  previewOpen: boolean;
  enteredGroupId: string | null;
  tool: CanvasTool;
  nudgeLayersLive: (ids: string[], dx: number, dy: number) => void;
  setTool: Dispatch<SetStateAction<CanvasTool>>;
  setPaletteOpen: Dispatch<SetStateAction<boolean>>;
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
  cancelPageLayersGesture: () => void;
  onPanelCommitLive: () => void;
  onSave: () => unknown;
  toolBeforeSpaceRef: MutableRefObject<CanvasTool | null>;
  gestureBaselineRef: RefObject<CanvasDocument | null>;
  panelBaselineRef: RefObject<CanvasDocument | null>;
}

export function useCanvasKeyboard(input: CanvasKeyboardInput): void {
  const lastDuplicateRef = useRef<{ sourceIds: string[]; newIds: string[] } | null>(null);

  useEffect(() => {
    const context = { ...input, lastDuplicateRef };
    input.onKeyDownRef.current = (event) => dispatchCanvasKeydown(event, context);
  }, [input]);
}
