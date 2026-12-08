import type { MutableRefObject } from 'react';
import { expandWithDescendants, isLayerContainer, siblingLayerId } from '../ops/layerTree';
import {
  alignLayers,
  bringForward,
  bringToFront,
  deleteLayers,
  distributeLayers,
  duplicateLayers,
  duplicateRepeatOffset,
  groupLayers,
  sendBackward,
  sendToBack,
  setLayersLocked,
  setLayersVisible,
  ungroupLayers,
} from '../ops/layerOps';
import { assignUniqueLogoSides } from '../ops/logoSide';
import { applyAppearanceVars, extractAppearanceVars } from '../ops/clipboardLayers';
import { invertSelectableIds } from '../ops/selectSame';
import { nextZoomPreset } from '../ops/viewportNav';
import { matchHistoryShortcut } from '../ops/historyShortcuts';
import { abortActivePointerGestureSession } from '../ops/pointerGestureSession';
import {
  canInlineEditLayer,
  isButtonLikeKeyboardTarget,
  isEditableKeyboardTarget,
  isLayerListKeyboardTarget,
  isTypeToEditKey,
} from '../ops/inlineEdit';
import type { CanvasTool } from '../types';
import type { CanvasKeyboardInput } from './useCanvasKeyboard';

export interface CanvasKeyContext extends CanvasKeyboardInput {
  lastDuplicateRef: MutableRefObject<{ sourceIds: string[]; newIds: string[] } | null>;
}

interface CanvasShortcut {
  combo: (event: KeyboardEvent, ctx: CanvasKeyContext) => boolean;
  when: (event: KeyboardEvent, ctx: CanvasKeyContext) => boolean;
  action: (event: KeyboardEvent, ctx: CanvasKeyContext) => boolean;
}

const always = (): boolean => true;

const mod = (event: KeyboardEvent): boolean => event.ctrlKey || event.metaKey;

const plain = (event: KeyboardEvent): boolean => !event.ctrlKey && !event.metaKey && !event.altKey;

const UNSHIFTED_TOOLS: Record<string, CanvasTool> = {
  v: 'select',
  h: 'hand',
  t: 'text',
  r: 'rect',
  o: 'ellipse',
  f: 'field',
  u: 'lasso',
  i: 'imageSlot',
  g: 'grid',
  b: 'table',
  m: 'image',
};

const SHIFT_STILL_TOOLS: Record<string, CanvasTool> = {
  v: 'select',
  t: 'text',
  f: 'field',
  u: 'lasso',
  i: 'imageSlot',
  g: 'grid',
  b: 'table',
  m: 'image',
};

const SHIFTED_TOOLS: Record<string, CanvasTool> = {
  p: 'polygon',
  s: 'star',
  d: 'diamond',
  h: 'hexagon',
  n: 'pentagon',
};

const ALIGN: Record<string, 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'> = {
  a: 'left',
  d: 'right',
  w: 'top',
  s: 'bottom',
  h: 'center',
  v: 'middle',
};

function editableIds(ctx: CanvasKeyContext): string[] {
  return ctx.selectedIds.filter((id) => {
    const layer = ctx.document.layers.find((item) => item.id === id);
    return layer && !layer.locked && layer.type !== 'frame';
  });
}

function chromeToggleIds(ctx: CanvasKeyContext): string[] {
  return ctx.selectedIds.filter((id) => {
    const layer = ctx.document.layers.find((item) => item.id === id);
    return layer && layer.type !== 'frame';
  });
}

function isDuplicate(event: KeyboardEvent): boolean {
  return mod(event) && !event.shiftKey && event.code === 'KeyD';
}

function isGroup(event: KeyboardEvent): boolean {
  return mod(event) && event.code === 'KeyG';
}

function runDuplicate(ctx: CanvasKeyContext): void {
  const ids = editableIds(ctx);
  if (!ids.length) return;
  const repeat = duplicateRepeatOffset(ctx.document.layers, ids, ctx.lastDuplicateRef.current);
  const { layers, newIds } = duplicateLayers(
    ctx.document.layers,
    ids,
    repeat ? { offsetMm: repeat.dx, offsetYMm: repeat.dy } : undefined,
  );
  ctx.lastDuplicateRef.current = { sourceIds: ids, newIds };
  ctx.setAllLayers(assignUniqueLogoSides(layers, newIds));
  ctx.setSelectedIds(newIds);
}

function runGroup(event: KeyboardEvent, ctx: CanvasKeyContext): void {
  const ids = editableIds(ctx);
  if (event.shiftKey && ids.length === 1) {
    const layer = ctx.document.layers.find((item) => item.id === ids[0]);
    if (layer?.type === 'group' || layer?.type === 'component') {
      ctx.setAllLayers(ungroupLayers(ctx.document.layers, layer.id));
    }
    return;
  }
  if (ids.length < 2) return;
  const { layers, groupId } = groupLayers(ctx.document.layers, ids);
  if (!groupId) return;
  ctx.setAllLayers(layers);
  ctx.setSelectedIds([groupId]);
}

function armPathTool(key: 'c' | 'p', ctx: CanvasKeyContext): void {
  const lineId =
    ctx.pathEditingLayerId ||
    ctx.selectedIds.find((id) => ctx.document.layers.find((layer) => layer.id === id)?.type === 'line');
  if (!lineId) return;
  ctx.setPathEditingLayerId(lineId);
  ctx.setSelectedIds([lineId]);
  ctx.setTool(key === 'c' ? 'cut' : 'bend');
}

function isPlainToolCombo(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  const key = event.key.toLowerCase();
  if (key === 'l' || key === 'c') return true;
  if (event.shiftKey) return key in SHIFTED_TOOLS || key in SHIFT_STILL_TOOLS;
  return key in UNSHIFTED_TOOLS || key === 'p';
}

function applyPlainTool(event: KeyboardEvent, ctx: CanvasKeyContext): boolean {
  const key = event.key.toLowerCase();
  if (event.shiftKey) {
    if (key === 'l') ctx.setTool('arrow');
    else if (key === 'c') armPathTool('c', ctx);
    else if (SHIFTED_TOOLS[key]) ctx.setTool(SHIFTED_TOOLS[key]);
    else if (SHIFT_STILL_TOOLS[key]) ctx.setTool(SHIFT_STILL_TOOLS[key]);
    return false;
  }
  if (key === 'l') ctx.setTool('line');
  else if (key === 'c' || key === 'p') armPathTool(key, ctx);
  else if (UNSHIFTED_TOOLS[key]) ctx.setTool(UNSHIFTED_TOOLS[key]);
  return false;
}

function isZoomCombo(event: KeyboardEvent): boolean {
  if (mod(event) && (event.key === '=' || event.key === '+' || event.key === '-' || event.key === '0')) return true;
  return (
    event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    (event.code === 'Equal' || event.code === 'Minus' || event.code === 'Digit1' || event.code === 'Digit2')
  );
}

function applyZoom(event: KeyboardEvent, ctx: CanvasKeyContext): boolean {
  const nav = ctx.viewportNavRef.current;
  if (mod(event) && (event.key === '=' || event.key === '+')) {
    event.preventDefault();
    if (nav) nav.animateTo({ zoom: nextZoomPreset(nav.getZoom(), 'in'), pan: nav.getPan() });
    return false;
  }
  if (mod(event) && event.key === '-') {
    event.preventDefault();
    if (nav) nav.animateTo({ zoom: nextZoomPreset(nav.getZoom(), 'out'), pan: nav.getPan() });
    return false;
  }
  if (mod(event) && event.key === '0') {
    event.preventDefault();
    if (nav) nav.animateTo({ zoom: 1, pan: nav.getPan() });
    return false;
  }
  if (event.shiftKey && !event.ctrlKey && !event.metaKey && (event.code === 'Equal' || event.code === 'Minus')) {
    event.preventDefault();
    if (nav) {
      const direction = event.code === 'Equal' ? 'in' : 'out';
      nav.animateTo({ zoom: nextZoomPreset(nav.getZoom(), direction), pan: nav.getPan() });
    }
    return false;
  }
  if (event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === 'Digit1') {
    event.preventDefault();
    ctx.zoomToFit();
    return false;
  }
  if (event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === 'Digit2') {
    event.preventDefault();
    ctx.zoomToSelection();
  }
  return false;
}

function applyArrows(event: KeyboardEvent, ctx: CanvasKeyContext): boolean {
  const key = event.key;
  if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown') return false;
  if (event.defaultPrevented || isLayerListKeyboardTarget(event.target)) return true;
  const ids = editableIds(ctx);
  if (!ids.length) {
    if (ctx.selectedIds.length) return true;
    const nav = ctx.viewportNavRef.current;
    if (!nav) return true;
    event.preventDefault();
    const stepPx = event.shiftKey ? 200 : 50;
    const pan = nav.getPan();
    const dirX = key === 'ArrowLeft' ? 1 : key === 'ArrowRight' ? -1 : 0;
    const dirY = key === 'ArrowUp' ? 1 : key === 'ArrowDown' ? -1 : 0;
    nav.setPan({ x: pan.x + dirX * stepPx, y: pan.y + dirY * stepPx });
    return true;
  }
  event.preventDefault();
  const step = event.altKey ? 0.1 : event.shiftKey ? 10 : 1;
  const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
  const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
  ctx.nudgeLayersLive(ids, dx, dy);
  return false;
}

function applyAltAlign(event: KeyboardEvent, ctx: CanvasKeyContext): boolean {
  const alignKey = event.key.toLowerCase();
  if (alignKey === 'c') {
    event.preventDefault();
    if (ctx.selectedIds.length) ctx.setEyedropperActive(true);
    return true;
  }
  const ids = editableIds(ctx);
  const align = ALIGN[alignKey];
  if (align && ids.length) {
    event.preventDefault();
    ctx.sealPanelAndAbortGesture();
    ctx.setAllLayers(alignLayers(ctx.document.layers, ids, align, { pageIndex: ctx.pageIndex }));
    return true;
  }
  if ((alignKey === 'x' || alignKey === 'y') && ids.length >= 3) {
    event.preventDefault();
    ctx.sealPanelAndAbortGesture();
    ctx.setAllLayers(
      distributeLayers(ctx.document.layers, ids, alignKey === 'x' ? 'horizontal' : 'vertical', { mode: 'gaps' }),
    );
    return true;
  }
  return false;
}

function applyStackOrder(event: KeyboardEvent, ctx: CanvasKeyContext): boolean {
  const ids = editableIds(ctx);
  if (event.key === ']' || event.key === '}') {
    ctx.sealPanelAndAbortGesture();
    if (mod(event)) {
      event.preventDefault();
      ctx.setAllLayers(bringForward(ctx.document.layers, ids));
    } else {
      ctx.setAllLayers(bringToFront(ctx.document.layers, ids));
    }
    return false;
  }
  if (event.key === '[' || event.key === '{') {
    ctx.sealPanelAndAbortGesture();
    if (mod(event)) {
      event.preventDefault();
      ctx.setAllLayers(sendBackward(ctx.document.layers, ids));
    } else {
      ctx.setAllLayers(sendToBack(ctx.document.layers, ids));
    }
  }
  return false;
}

function applyEscape(event: KeyboardEvent, ctx: CanvasKeyContext): boolean {
  if (ctx.gestureBaselineRef.current) {
    event.preventDefault();
    ctx.cancelPageLayersGesture();
    ctx.setGestureAbortToken((n) => n + 1);
    return true;
  }
  if (ctx.panelBaselineRef.current) {
    event.preventDefault();
    ctx.onPanelCommitLive();
    return true;
  }
  ctx.setContextMenu(null);
  ctx.setShowShortcuts(false);
  if (ctx.eyedropperActive) {
    ctx.setEyedropperActive(false);
    return true;
  }
  if (ctx.previewOpen) {
    ctx.setPreviewOpen(false);
    return true;
  }
  if (ctx.enteredGroupId) {
    event.preventDefault();
    const entered = ctx.enteredGroupId;
    ctx.setEnteredGroupId(null);
    ctx.setSelectedIds([entered]);
    return true;
  }
  if (ctx.selectedIds.length) {
    const parents = new Set(
      ctx.selectedIds.map((id) => ctx.document.layers.find((layer) => layer.id === id)?.parentId),
    );
    if (parents.size === 1) {
      const parentId = [...parents][0];
      if (parentId) {
        event.preventDefault();
        ctx.setSelectedIds([parentId]);
        return true;
      }
    }
    ctx.setSelectedIds([]);
  }
  return false;
}

function editingStyle(event: KeyboardEvent, ctx: CanvasKeyContext): boolean {
  if (event.key === 'Enter') {
    event.preventDefault();
    ctx.commitInlineEdit();
    return true;
  }
  const styleKey = event.key.toLowerCase();
  if (styleKey !== 'b' && styleKey !== 'i' && styleKey !== 'u') return false;
  const editingId = ctx.editingLayerId;
  if (!editingId) return false;
  event.preventDefault();
  const style = styleKey === 'b' ? 'bold' : styleKey === 'i' ? 'italic' : 'underline';
  ctx.onInlineEditStyle(editingId, style);
  return true;
}

const PATH_ESCAPE: readonly CanvasShortcut[] = [
  {
    when: (_event, ctx) => ctx.pathEditingLayerId !== null,
    combo: (event) => event.key === 'Escape',
    action: (event, ctx) => {
      event.preventDefault();
      ctx.setPathEditingLayerId(null);
      ctx.setTool('select');
      return true;
    },
  },
];

const EDITING_SHORTCUTS: readonly CanvasShortcut[] = [
  {
    when: always,
    combo: (event) => event.key === 'Escape',
    action: (event, ctx) => {
      event.preventDefault();
      ctx.commitInlineEdit();
      return true;
    },
  },
  {
    when: always,
    combo: isDuplicate,
    action: (event, ctx) => {
      event.preventDefault();
      ctx.commitInlineEdit();
      runDuplicate(ctx);
      return true;
    },
  },
  {
    when: always,
    combo: isGroup,
    action: (event, ctx) => {
      event.preventDefault();
      ctx.commitInlineEdit();
      runGroup(event, ctx);
      return true;
    },
  },
  {
    when: always,
    combo: (event) => isEditableKeyboardTarget(event.target),
    action: () => true,
  },
  {
    when: always,
    combo: (event) => matchHistoryShortcut(event) !== null,
    action: (event, ctx) => {
      event.preventDefault();
      ctx.commitInlineEdit();
      if (matchHistoryShortcut(event) === 'redo') ctx.runRedo();
      else ctx.runUndo();
      return true;
    },
  },
  {
    when: always,
    combo: (event) => mod(event) && !event.altKey,
    action: editingStyle,
  },
  {
    when: always,
    combo: (event) => isTypeToEditKey(event.key, event) && !event.repeat,
    action: (event, ctx) => {
      event.preventDefault();
      const editingId = ctx.editingLayerId;
      const layer = editingId ? ctx.document.layers.find((item) => item.id === editingId) : undefined;
      if (layer && editingId) ctx.onInlineEditValue(editingId, `${layer.value}${event.key}`);
      return true;
    },
  },
];

const IDLE_SHORTCUTS: readonly CanvasShortcut[] = [
  {
    when: always,
    combo: (event) => matchHistoryShortcut(event) !== null,
    action: (event, ctx) => {
      if (isEditableKeyboardTarget(event.target)) return true;
      event.preventDefault();
      if (matchHistoryShortcut(event) === 'redo') ctx.runRedo();
      else ctx.runUndo();
      return true;
    },
  },
  {
    when: always,
    combo: (event) => mod(event) && event.key === '\\',
    action: (event, ctx) => {
      event.preventDefault();
      ctx.toggleBothPanels();
      return true;
    },
  },
  {
    when: always,
    combo: isGroup,
    action: (event, ctx) => {
      event.preventDefault();
      runGroup(event, ctx);
      return true;
    },
  },
  {
    when: always,
    combo: (event) =>
      mod(event) &&
      !event.shiftKey &&
      !event.altKey &&
      (event.code === 'KeyK' || event.code === 'KeyP' || event.code === 'Slash'),
    action: (event, ctx) => {
      event.preventDefault();
      ctx.setPaletteOpen((open) => !open);
      return true;
    },
  },
  {
    when: always,
    combo: (event) => mod(event) && !event.shiftKey && !event.altKey && event.code === 'KeyF',
    action: (event, ctx) => {
      event.preventDefault();
      ctx.openFind();
      return true;
    },
  },
  {
    when: always,
    combo: (event) => isEditableKeyboardTarget(event.target) && !isDuplicate(event),
    action: () => true,
  },
  {
    when: always,
    combo: (event, ctx) => ctx.selectedIds.length === 1 && isTypeToEditKey(event.key, event),
    action: (event, ctx) => {
      const layer = ctx.document.layers.find((item) => item.id === ctx.selectedIds[0]);
      if (!canInlineEditLayer(layer)) return false;
      event.preventDefault();
      ctx.startInlineEdit(ctx.selectedIds[0], { seed: event.key });
      return true;
    },
  },
  {
    when: always,
    combo: (event, ctx) => {
      if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey || ctx.selectedIds.length !== 1) {
        return false;
      }
      const target = event.target as HTMLElement | null;
      return event.target === globalThis.document.body || !!target?.closest?.('[data-testid="canvas-viewport"]');
    },
    action: (event, ctx) => {
      const next = siblingLayerId(ctx.pageLayers, ctx.selectedIds[0], event.shiftKey ? 1 : -1);
      if (next) {
        event.preventDefault();
        ctx.setSelectedIds([next]);
      }
      return true;
    },
  },
  {
    when: always,
    combo: (event) => event.key === 'F2',
    action: (event, ctx) => {
      const only =
        ctx.selectedIds.length === 1 ? ctx.document.layers.find((layer) => layer.id === ctx.selectedIds[0]) : undefined;
      if (only && !only.locked && only.type !== 'frame') {
        event.preventDefault();
        ctx.setRenameRequest((prev) => ({ layerId: only.id, nonce: (prev?.nonce ?? 0) + 1 }));
      }
      return true;
    },
  },
  {
    when: always,
    combo: (event) => mod(event) && event.shiftKey && (event.key === 'L' || event.key === 'l'),
    action: (event, ctx) => {
      const ids = chromeToggleIds(ctx);
      if (ids.length) {
        event.preventDefault();
        ctx.sealPanelAndAbortGesture();
        const allLocked = ids.every((id) => ctx.document.layers.find((layer) => layer.id === id)?.locked);
        ctx.setAllLayers(setLayersLocked(ctx.document.layers, ids, !allLocked));
      }
      return true;
    },
  },
  {
    when: always,
    combo: (event) => mod(event) && event.shiftKey && (event.key === 'H' || event.key === 'h'),
    action: (event, ctx) => {
      const ids = chromeToggleIds(ctx);
      if (ids.length) {
        event.preventDefault();
        ctx.sealPanelAndAbortGesture();
        const allHidden = ids.every((id) => ctx.document.layers.find((layer) => layer.id === id)?.visible === false);
        ctx.setAllLayers(setLayersVisible(ctx.document.layers, ids, allHidden));
      }
      return true;
    },
  },
  {
    when: always,
    combo: isPlainToolCombo,
    action: applyPlainTool,
  },
  {
    when: always,
    combo: (event) => mod(event) && event.shiftKey && (event.key === 'k' || event.key === 'K'),
    action: (event, ctx) => {
      event.preventDefault();
      ctx.setTool('image');
      return false;
    },
  },
  {
    when: always,
    combo: (event) => event.code === 'Space' && !event.repeat && !isButtonLikeKeyboardTarget(event.target),
    action: (event, ctx) => {
      event.preventDefault();
      abortActivePointerGestureSession();
      if (ctx.toolBeforeSpaceRef.current == null) ctx.toolBeforeSpaceRef.current = ctx.tool;
      ctx.setTool('hand');
      return false;
    },
  },
  {
    when: always,
    combo: isZoomCombo,
    action: applyZoom,
  },
  {
    when: always,
    combo: (event) => event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.shiftKey,
    action: (event, ctx) => {
      const ids = editableIds(ctx);
      if (ids.length !== 1) return false;
      const layer = ctx.document.layers.find((item) => item.id === ids[0]);
      if (layer?.type === 'line') {
        event.preventDefault();
        ctx.setPathEditingLayerId(layer.id);
        ctx.setTool('select');
        return true;
      }
      if (layer && (isLayerContainer(layer) || canInlineEditLayer(layer))) {
        event.preventDefault();
        ctx.startContainerOrInlineEdit(ids[0]);
        return true;
      }
      return false;
    },
  },
  {
    when: always,
    combo: (event) => event.key === 'Delete' || event.key === 'Backspace',
    action: (_event, ctx) => {
      const ids = editableIds(ctx);
      if (ids.length) {
        ctx.sealPanelAndAbortGesture();
        ctx.setAllLayers(deleteLayers(ctx.document.layers, ids));
        ctx.setSelectedIds([]);
      }
      return false;
    },
  },
  {
    when: always,
    combo: (event) =>
      event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown',
    action: applyArrows,
  },
  {
    when: always,
    combo: (event) => mod(event) && event.shiftKey && (event.key === 'r' || event.key === 'R'),
    action: (event, ctx) => {
      event.preventDefault();
      void ctx.pasteReplaceClipboard();
      return true;
    },
  },
  {
    when: always,
    combo: (event) => event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey,
    action: applyAltAlign,
  },
  {
    when: always,
    combo: (event) => mod(event) && event.key === 's',
    action: (event, ctx) => {
      event.preventDefault();
      void ctx.onSave();
      return false;
    },
  },
  {
    when: always,
    combo: isDuplicate,
    action: (event, ctx) => {
      event.preventDefault();
      runDuplicate(ctx);
      return false;
    },
  },
  {
    when: always,
    combo: (event) => mod(event) && event.altKey && (event.key === 'c' || event.key === 'C'),
    action: (event, ctx) => {
      event.preventDefault();
      const source =
        ctx.selectedIds.length === 1 ? ctx.document.layers.find((layer) => layer.id === ctx.selectedIds[0]) : null;
      if (source) ctx.propsClipboardRef.current = extractAppearanceVars(source.cssVars);
      return true;
    },
  },
  {
    when: always,
    combo: (event) => mod(event) && event.altKey && (event.key === 'v' || event.key === 'V'),
    action: (event, ctx) => {
      event.preventDefault();
      const props = ctx.propsClipboardRef.current;
      const ids = editableIds(ctx);
      if (props && ids.length) {
        ctx.sealPanelAndAbortGesture();
        ctx.setAllLayers(applyAppearanceVars(ctx.document.layers, props, ids));
      }
      return true;
    },
  },
  {
    when: always,
    combo: (event) => mod(event) && !event.altKey && event.key === 'c',
    action: (event, ctx) => {
      event.preventDefault();
      const deepIds = expandWithDescendants(ctx.document.layers, editableIds(ctx));
      const deepIdSet = new Set(deepIds);
      ctx.copyLayersToClipboard(ctx.document.layers.filter((layer) => deepIdSet.has(layer.id)));
      return false;
    },
  },
  {
    when: always,
    combo: (event) => mod(event) && !event.altKey && event.key === 'x',
    action: (event, ctx) => {
      event.preventDefault();
      if (ctx.cutLayersToClipboard(editableIds(ctx)).length) ctx.setSelectedIds([]);
      return false;
    },
  },
  {
    when: always,
    combo: (event) => mod(event) && !event.altKey && event.key === 'v',
    action: (event, ctx) => {
      event.preventDefault();
      void ctx.pasteClipboard(event.shiftKey ? 0 : undefined);
      return false;
    },
  },
  {
    when: always,
    combo: (event) => plain(event) && event.shiftKey && (event.key === 'R' || event.key === 'r'),
    action: (event, ctx) => {
      event.preventDefault();
      const doc = ctx.document;
      ctx.setDocument({
        ...doc,
        settings: { ...doc.settings, showRulers: doc.settings?.showRulers === false },
      });
      return false;
    },
  },
  {
    when: always,
    combo: (event) => plain(event) && event.shiftKey && (event.key === "'" || event.code === 'Quote'),
    action: (event, ctx) => {
      event.preventDefault();
      const doc = ctx.document;
      ctx.setDocument({
        ...doc,
        settings: { ...doc.settings, snapToGrid: !doc.settings?.snapToGrid },
      });
      return false;
    },
  },
  {
    when: always,
    combo: (event) => event.key === ']' || event.key === '}' || event.key === '[' || event.key === '{',
    action: applyStackOrder,
  },
  {
    when: always,
    combo: (event) => mod(event) && event.key === 'a',
    action: (event, ctx) => {
      event.preventDefault();
      ctx.setSelectedIds(
        ctx.pageLayers.filter((layer) => layer.type !== 'frame' && !layer.locked).map((layer) => layer.id),
      );
      return false;
    },
  },
  {
    when: always,
    combo: (event) => mod(event) && event.shiftKey && (event.key === 'i' || event.key === 'I'),
    action: (event, ctx) => {
      event.preventDefault();
      ctx.setSelectedIds(invertSelectableIds(ctx.pageLayers, ctx.selectedIds));
      return false;
    },
  },
  {
    when: always,
    combo: (event) => event.key === '?' || (event.shiftKey && event.key === '/'),
    action: (event, ctx) => {
      event.preventDefault();
      ctx.setShowShortcuts((open) => !open);
      return false;
    },
  },
  {
    when: always,
    combo: (event) => event.key === 'Escape',
    action: applyEscape,
  },
];

function runShortcuts(table: readonly CanvasShortcut[], event: KeyboardEvent, ctx: CanvasKeyContext): boolean {
  for (const shortcut of table) {
    if (!shortcut.when(event, ctx)) continue;
    if (!shortcut.combo(event, ctx)) continue;
    if (shortcut.action(event, ctx)) return true;
  }
  return false;
}

export function dispatchCanvasKeydown(event: KeyboardEvent, ctx: CanvasKeyContext): void {
  if (ctx.mode !== 'design' || ctx.isTemplatePickerOpen || ctx.paletteOpen) return;
  if (runShortcuts(PATH_ESCAPE, event, ctx)) return;
  if (ctx.editingLayerId) {
    runShortcuts(EDITING_SHORTCUTS, event, ctx);
    return;
  }
  runShortcuts(IDLE_SHORTCUTS, event, ctx);
}
