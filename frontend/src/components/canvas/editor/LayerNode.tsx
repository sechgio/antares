import { memo, useEffect, useMemo, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { CanvasLayer } from '../types';
import { renderLayerContent } from './renderLayerContent';
import { applyInstanceOverrides } from '../ops/components';
import { resolveBooleanRender } from '../ops/booleanOps';
import {
  canFocusFieldBinding,
  canInlineEditLayer,
  caretIndexFromPoint,
  justifyContentForTextAlign,
  wordRangeAt,
  type InlineEditStartOpts,
  type InlineSelectionRange,
  type InlineTextStyle,
} from '../ops/inlineEdit';
import { clipPathForLayer } from '../ops/shapePaths';
import { isTextualLayerType } from '../layerKinds';
import { DEFAULT_LINE_HEIGHT } from '../ops/layerPaint';
import { resolveLayerPaint, type LayerPaintCache } from './resolveLayerPaint';
import { layerGeometry } from '../ops/layerGeometry';
import { ensureLinePath } from '../ops/pathGeometry';
import { buildLineSvgContent } from '../ops/lineSvg';

interface LayerNodeProps {
  layer: CanvasLayer;
  masterLayer?: CanvasLayer | null;
  documentLayers?: CanvasLayer[];
  selected: boolean;
  interactive: boolean;
  scale: number;
  data?: Record<string, unknown>;
  editing?: boolean;
  editingSelectAll?: boolean;
  editingRange?: InlineSelectionRange | null;
  pathEditing?: boolean;
  moving?: boolean;
  offscreen?: boolean;
  panning?: boolean;
  onSelect: (id: string, additive?: boolean) => void;
  onLayerPointerDown: (id: string, e: ReactPointerEvent<HTMLDivElement>) => void;
  onContextMenu?: (id: string, clientX: number, clientY: number) => void;
  onStartEdit?: (id: string, opts?: InlineEditStartOpts) => void;
  onEditValue?: (id: string, value: string, contentHeightPx?: number) => void;
  onFitTextHeight?: (id: string, contentHeightPx: number) => void;
  onEditStyle?: (id: string, style: InlineTextStyle) => void;
  onCommitEdit?: () => void;
  onStartPathEdit?: (id: string) => void;
}

function LayerNode({
  layer: layerProp,
  masterLayer = null,
  documentLayers = [],
  selected,
  interactive,
  scale,
  data,
  editing = false,
  editingSelectAll = true,
  editingRange = null,
  pathEditing = false,
  moving = false,
  offscreen = false,
  panning = false,
  onSelect,
  onLayerPointerDown,
  onContextMenu,
  onStartEdit,
  onEditValue,
  onFitTextHeight,
  onEditStyle,
  onCommitEdit,
  onStartPathEdit,
}: LayerNodeProps) {
  const layer = useMemo(() => {
    if (!layerProp.meta?.instanceOf) return layerProp;
    return {
      ...layerProp,
      cssVars: applyInstanceOverrides(layerProp, masterLayer ?? undefined, data),
    };
  }, [layerProp, masterLayer, data]);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const paintCacheRef = useRef<LayerPaintCache | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onLayerPointerDownRef = useRef(onLayerPointerDown);
  onLayerPointerDownRef.current = onLayerPointerDown;
  const onContextMenuRef = useRef(onContextMenu);
  onContextMenuRef.current = onContextMenu;
  const onStartEditRef = useRef(onStartEdit);
  onStartEditRef.current = onStartEdit;
  const onEditValueRef = useRef(onEditValue);
  onEditValueRef.current = onEditValue;
  const onFitTextHeightRef = useRef(onFitTextHeight);
  onFitTextHeightRef.current = onFitTextHeight;
  const onEditStyleRef = useRef(onEditStyle);
  onEditStyleRef.current = onEditStyle;
  const onCommitEditRef = useRef(onCommitEdit);
  onCommitEditRef.current = onCommitEdit;
  const onStartPathEditRef = useRef(onStartPathEdit);
  onStartPathEditRef.current = onStartPathEdit;

  const textEditPadY = 4 * scale;

  useEffect(() => {
    if (!editing || !editorRef.current) return;
    const el = editorRef.current;
    el.focus();
    if (editingRange) {
      const len = el.value.length;
      el.setSelectionRange(Math.min(editingRange.start, len), Math.min(editingRange.end, len));
    } else if (editingSelectAll) el.select();
    else {
      const len = el.value.length;
      el.setSelectionRange(len, len);
    }
  }, [editing, editingSelectAll, editingRange]);

  useEffect(() => {
    if (!editing || !editorRef.current) return;
    onFitTextHeightRef.current?.(layer.id, editorRef.current.scrollHeight + textEditPadY);
  }, [editing, layer.id, layer.cssVars, textEditPadY]);

  const finishEdit = () => {
    const el = editorRef.current;
    if (el && onFitTextHeightRef.current) {
      onFitTextHeightRef.current(layer.id, el.scrollHeight + textEditPadY);
    }
    onCommitEditRef.current?.();
  };

  const lineLayer = useMemo(
    () => (layer.type === 'line' ? ensureLinePath(layer) : layer),
    [layer],
  );
  const lineSvg = useMemo(
    () => (layer.type === 'line' ? buildLineSvgContent(lineLayer) : ''),
    [layer.type, lineLayer],
  );
  const clipPath = useMemo(() => {
    const maskId = layer.meta?.maskLayerId;
    if (maskId && documentLayers.length) {
      const maskLayer = documentLayers.find((l) => l.id === maskId);
      if (maskLayer) {
        const maskClip = clipPathForLayer(maskLayer, documentLayers);
        if (maskClip) return maskClip;
      }
    }
    return clipPathForLayer(layer, documentLayers);
  }, [layer, documentLayers]);

  const booleanRender = useMemo(() => {
    if (layer.type !== 'boolean') return null;
    return resolveBooleanRender(layer, documentLayers);
  }, [layer, documentLayers]);

  const geometry = useMemo(() => layerGeometry(lineLayer, scale), [lineLayer, scale]);

  if (layer.type === 'frame' || layer.visible === false) return null;

  const isLine = layer.type === 'line';

  if (offscreen && !selected && !editing && !pathEditing) {
    return (
      <div
        data-layer-id={layer.id}
        data-culled="true"
        aria-hidden
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          transform: geometry.transform,
          width: geometry.widthPx,
          height: geometry.heightPx,
          display: 'none',
          pointerEvents: 'none',
        }}
      />
    );
  }

  const textAlign = layer.cssVars['--text-align'];
  const lineHeight = layer.cssVars['--line-height'] || DEFAULT_LINE_HEIGHT;
  const canEditText = canInlineEditLayer(layer);
  const canEditField = canFocusFieldBinding(layer);
  const highlighted = selected || editing || pathEditing;

  paintCacheRef.current = resolveLayerPaint(
    paintCacheRef.current, layer, lineLayer.cssVars, scale, clipPath, moving, panning,
  );
  const { paint } = paintCacheRef.current;
  const { transform: _paintTransform, ...paintRest } = paint;

  const style: CSSProperties = {
    ...paintRest,
    contain: 'layout paint',
    letterSpacing: paintRest.letterSpacing || 'normal',
    position: 'absolute',
    left: 0,
    top: 0,
    transform: geometry.transform,
    transformOrigin: geometry.transformOrigin,
    willChange: moving ? 'transform' : undefined,
    width: geometry.widthPx,
    height: geometry.heightPx,
    boxSizing: 'border-box',
    overflow: isLine ? 'visible' : 'hidden',
    cursor: editing
      ? 'text'
      : !interactive || layer.locked
        ? 'default'
        : 'move',
    clipPath,
    display: 'flex',
    alignItems: isTextualLayerType(layer.type)
      ? (layer.cssVars['--text-valign'] as CSSProperties['alignItems']) || 'center'
      : 'center',
    justifyContent: justifyContentForTextAlign(textAlign),
    padding: isTextualLayerType(layer.type) ? `${2 * scale}px ${6 * scale}px` : 0,
    userSelect: editing ? 'text' : 'none',
    zIndex: highlighted ? 20 : 1,
    pointerEvents:
      (layer.type === 'group' || layer.type === 'grid' || layer.type === 'component') && !selected
        ? 'none'
        : interactive || editing
          ? 'auto'
          : 'none',
    mixBlendMode: (layer.cssVars['--blend-mode'] as CSSProperties['mixBlendMode']) || undefined,
  };

  if (highlighted) {
    if (paint.outline) {
      style.boxShadow = [paint.boxShadow, '0 0 0 calc(1px / var(--cv-camera-zoom, 1)) var(--cv-accent)'].filter(Boolean).join(',');
    } else {
      style.outline = 'calc(1px / var(--cv-camera-zoom, 1)) solid var(--cv-accent)';
    }
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (editing) {
      e.stopPropagation();
      return;
    }
    if (!interactive) return;
    if (e.button !== 0) return;
    e.stopPropagation();
    onLayerPointerDownRef.current(layer.id, e);
  };

  return (
    <div
      data-layer-id={layer.id}
      style={style}
      onPointerDown={onPointerDown}
      onMouseDown={(e) => {
        if (editing && e.target !== editorRef.current) e.preventDefault();
      }}
      onDoubleClick={(e) => {
        if (!interactive || editing) return;
        if (layer.type === 'group' || layer.type === 'grid') {
          e.stopPropagation();
          e.preventDefault();
          onStartEditRef.current?.(layer.id);
          return;
        }
        if (layer.type === 'line') {
          e.stopPropagation();
          e.preventDefault();
          onStartPathEditRef.current?.(layer.id);
          return;
        }
        if (!canEditText && !canEditField) return;
        e.stopPropagation();
        e.preventDefault();
        if (layer.type === 'text') {
          const caret = caretIndexFromPoint(e.currentTarget, e.clientX, e.clientY);
          const len = layer.value.length;
          const selection =
            caret == null
              ? { start: len, end: len }
              : wordRangeAt(layer.value, Math.min(caret, len));
          onStartEditRef.current?.(layer.id, { selection });
          return;
        }
        onStartEditRef.current?.(layer.id);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onSelectRef.current(layer.id, false);
        onContextMenuRef.current?.(layer.id, e.clientX, e.clientY);
      }}
      onKeyDown={(e) => {
        if (!interactive || editing) return;
        if (e.key === ' ' || e.key === 'Spacebar') {
          e.preventDefault();
          onSelectRef.current(layer.id, e.shiftKey || e.ctrlKey || e.metaKey);
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          onSelectRef.current(layer.id, false);
          if (layer.type === 'group' || layer.type === 'grid') {
            onStartEditRef.current?.(layer.id);
            return;
          }
          if (layer.type === 'line') {
            onStartPathEditRef.current?.(layer.id);
            return;
          }
          if (canEditText || canEditField) onStartEditRef.current?.(layer.id);
        }
      }}
      role="button"
      tabIndex={0}
    >
      {editing && layer.type === 'text' ? (
        <textarea
          ref={editorRef}
          data-testid="canvas-inline-editor"
          value={layer.value}
          aria-label="Editar texto"
          spellCheck={false}
          onChange={(e) =>
            onEditValueRef.current?.(layer.id, e.target.value, e.target.scrollHeight + textEditPadY)
          }
          onBlur={() => finishEdit()}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.code === 'KeyD') {
              e.preventDefault();
              finishEdit();
              return;
            }
            e.stopPropagation();
            if (e.key === 'Escape') {
              e.preventDefault();
              finishEdit();
              return;
            }
            const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
            if (mod && e.key === 'Enter') {
              e.preventDefault();
              finishEdit();
              return;
            }
            if (mod) {
              const key = e.key.toLowerCase();
              const style: InlineTextStyle | null =
                key === 'b' ? 'bold' : key === 'i' ? 'italic' : key === 'u' ? 'underline' : null;
              if (style) {
                e.preventDefault();
                onEditStyleRef.current?.(layer.id, style);
                return;
              }
            }
            if (e.key === 'Tab') e.preventDefault();
          }}
          style={{
            width: '100%',
            fieldSizing: 'content',
            margin: 0,
            padding: 0,
            border: 'none',
            resize: 'none',
            background: 'transparent',
            color: 'inherit',
            font: 'inherit',
            fontSize: 'inherit',
            fontFamily: 'inherit',
            fontWeight: 'inherit',
            fontStyle: 'inherit',
            textDecoration: 'inherit',
            letterSpacing: 'inherit',
            textTransform: 'inherit',
            textAlign: (textAlign as CSSProperties['textAlign']) || 'left',
            lineHeight,
            whiteSpace: 'pre-wrap',
            overflow: 'hidden',
            boxSizing: 'border-box',
            cursor: 'text',
          }}
        />
      ) : renderLayerContent(layer, scale, lineSvg, booleanRender)}
    </div>
  );
}

export function layerNeedsDocumentLayers(layer: CanvasLayer): boolean {
  return layer.type === 'boolean' || Boolean(layer.meta?.maskLayerId);
}

function documentLayerDependencyIds(layer: CanvasLayer): string[] {
  const ids: string[] = [];
  const maskId = layer.meta?.maskLayerId;
  if (maskId) ids.push(maskId);
  if (layer.type === 'boolean' && layer.meta?.ops?.length) {
    for (const op of layer.meta.ops) {
      if (op.layerId) ids.push(op.layerId);
    }
  }
  return ids;
}

const documentLayerIndexes = new WeakMap<CanvasLayer[], Map<string, CanvasLayer>>();

function documentLayerIndex(layers: CanvasLayer[] | undefined): Map<string, CanvasLayer> | undefined {
  if (!layers) return undefined;
  let index = documentLayerIndexes.get(layers);
  if (!index) {
    index = new Map();
    for (const layer of layers) {
      if (!index.has(layer.id)) index.set(layer.id, layer);
    }
    documentLayerIndexes.set(layers, index);
  }
  return index;
}

export function documentLayersRelevantEqual(
  layer: CanvasLayer,
  prevLayers: CanvasLayer[] | undefined,
  nextLayers: CanvasLayer[] | undefined,
): boolean {
  if (prevLayers === nextLayers) return true;
  if (!layerNeedsDocumentLayers(layer)) return true;
  const ids = documentLayerDependencyIds(layer);
  if (ids.length === 0) return true;
  const prev = documentLayerIndex(prevLayers);
  const next = documentLayerIndex(nextLayers);
  for (const id of ids) {
    if (prev?.get(id) !== next?.get(id)) return false;
  }
  return true;
}

export default memo(LayerNode, (prev, next) =>
  prev.layer === next.layer &&
  prev.masterLayer === next.masterLayer &&
  prev.data === next.data &&
  documentLayersRelevantEqual(next.layer, prev.documentLayers, next.documentLayers) &&
  prev.selected === next.selected &&
  prev.interactive === next.interactive &&
  prev.scale === next.scale &&
  prev.editing === next.editing &&
  prev.editingSelectAll === next.editingSelectAll &&
  prev.editingRange === next.editingRange &&
  prev.pathEditing === next.pathEditing &&
  prev.moving === next.moving &&
  prev.offscreen === next.offscreen &&
  prev.panning === next.panning,
);
