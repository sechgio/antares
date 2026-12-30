import type { CanvasDocument, CanvasLayer } from '../types';
import { isTextualLayerType } from '../layerKinds';
import { canInlineEditLayer, canFocusFieldBinding } from '../ops/inlineEdit';
import { isLayerContainer } from '../ops/layerTree';
import { getActivePageLayers, getPageCount } from '../ops/pages';
import { buildSpatialIndex } from '../ops/spatialIndex';
import type { CanvasContextMenuState } from './ContextMenu';

type MenuTarget = Pick<CanvasContextMenuState, 'x' | 'y' | 'layerId'> & {
  canPasteProps: boolean;
  pointMm?: { x: number; y: number };
};

function layersUnderCursor(layers: CanvasLayer[], point: { x: number; y: number }) {
  const ids = buildSpatialIndex(layers).hitTest(point.x, point.y);
  if (!ids.length) return [];
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  return ids.flatMap((id) => {
    const layer = byId.get(id);
    return layer ? [{ id, name: layer.name }] : [];
  });
}

export function buildCanvasContextMenu(
  doc: CanvasDocument,
  pageIdx: number,
  selectedIds: readonly string[],
  { x, y, layerId, pointMm, canPasteProps }: MenuTarget,
): CanvasContextMenuState {
  const layer = layerId ? doc.layers.find((l) => l.id === layerId) : null;
  const pageCount = getPageCount(doc);
  return {
    x,
    y,
    layerId,
    locked: Boolean(layer?.locked),
    visible: layer?.visible !== false,
    isContainer: Boolean(layer && isLayerContainer(layer)),
    canGroup: selectedIds.length >= 2 && (layerId ? selectedIds.includes(layerId) : false),
    canUngroup: layer?.type === 'group' || layer?.type === 'component',
    canPaste: true,
    canPasteProps,
    hasParent: Boolean(layer?.parentId),
    underCursor: pointMm ? layersUnderCursor(getActivePageLayers(doc, pageIdx), pointMm) : undefined,
    pageTargets:
      pageCount > 1
        ? Array.from({ length: pageCount }, (_, i) => i)
            .filter((i) => i !== pageIdx)
            .map((i) => ({
              index: i,
              label: doc.pages?.[i]?.name ?? `Página ${i + 1}`,
            }))
        : undefined,
    canMatchGridSlotSize:
      layer?.type === 'imageSlot' &&
      Boolean(layer.parentId) &&
      doc.layers.some((l) => l.id === layer.parentId && l.type === 'grid'),
    editKind: canInlineEditLayer(layer) ? 'text' : canFocusFieldBinding(layer) ? 'field' : null,
    refIsText: layer ? isTextualLayerType(layer.type) : false,
  };
}
