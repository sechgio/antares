import { createLayer } from '../constants';
import { newId, type CanvasDocument, type CanvasLayer, type CanvasLayerType, type CanvasTool } from '../types';
import { isClickPlace, placeRectCssVars, type DrawRect } from './drawHelpers';
import { applyGridToImageSlots } from './gridLayout';
import { DEFAULT_LINE_STROKE_PX, lineHeightMmFromStrokePx, strokeWeightForNewLine } from './layerStyle';
import { withAssignedLogoSide } from './logoSide';
import { syncImagesPerPage } from './pages';
import { applyPathToLayer, pathFromDrag } from './pathGeometry';

type PlaceableTool = Extract<CanvasTool, CanvasLayerType>;

const DEFAULT_SIZES: Record<PlaceableTool, { w: number; h: number }> = {
  rect: { w: 50, h: 40 },
  ellipse: { w: 40, h: 40 },
  line: { w: 60, h: lineHeightMmFromStrokePx(DEFAULT_LINE_STROKE_PX) },
  arrow: { w: 50, h: 24 },
  polygon: { w: 40, h: 40 },
  star: { w: 40, h: 40 },
  diamond: { w: 40, h: 40 },
  hexagon: { w: 40, h: 40 },
  pentagon: { w: 40, h: 40 },
  text: { w: 60, h: 8 },
  field: { w: 70, h: 8 },
  logo: { w: 45, h: 16 },
  image: { w: 50, h: 40 },
  imageSlot: { w: 80, h: 60 },
  grid: { w: 170, h: 120 },
  table: { w: 170, h: 40 },
  checkbox: { w: 6, h: 6 },
  signature: { w: 60, h: 20 },
};

export function isPlaceableTool(tool: CanvasTool): tool is PlaceableTool {
  return Object.prototype.hasOwnProperty.call(DEFAULT_SIZES, tool);
}

function placeLine(layer: CanvasLayer, rect: DrawRect, width: number, useDefault: boolean) {
  const strokePx = strokeWeightForNewLine();
  layer.cssVars['--background-color'] = 'transparent';
  layer.cssVars['--fill-visible'] = '0';
  layer.cssVars['--border-width'] = `${strokePx}px`;
  layer.cssVars['--border-color'] = layer.cssVars['--border-color'] || '#000000';
  layer.cssVars['--stroke-align'] = 'center';
  layer.cssVars['--stroke-visible'] = '1';
  layer.cssVars['--stroke-opacity'] = layer.cssVars['--stroke-opacity'] || '100';
  layer.cssVars['--stroke-start'] = layer.cssVars['--stroke-start'] || 'none';
  layer.cssVars['--stroke-end'] = layer.cssVars['--stroke-end'] || 'none';
  const { x0, y0, x1, y1 } = rect;
  if (!useDefault && x0 != null && y0 != null && x1 != null && y1 != null) {
    const drag = pathFromDrag(x0, y0, x1, y1);
    return applyPathToLayer(layer, drag.path, drag.originX, drag.originY);
  }
  const midY = Math.max(1, lineHeightMmFromStrokePx(strokePx));
  return applyPathToLayer(
    layer,
    {
      points: [
        { x: 0, y: midY },
        { x: width, y: midY },
      ],
      closed: false,
    },
    rect.x,
    rect.y,
  );
}

function addGridSlots(layers: CanvasLayer[], layer: CanvasLayer) {
  const slots: CanvasLayer[] = [];
  const cols = layer.meta?.cols ?? 2;
  const rows = layer.meta?.rows ?? 2;
  for (let i = 0; i < cols * rows; i += 1) {
    const slot = createLayer('imageSlot', {
      name: `Foto ${i + 1}`,
      pageIndex: layer.pageIndex,
      parentId: layer.id,
      meta: { index: i },
    });
    slots.push(slot);
  }
  return applyGridToImageSlots([...layers, ...slots], layer.id);
}

export function placeLayer(document: CanvasDocument, pageIndex: number, type: PlaceableTool, rect: DrawRect) {
  let layer = createLayer(type);
  if (type === 'logo') {
    layer = withAssignedLogoSide(layer, document.layers);
  }
  layer.pageIndex = pageIndex;
  const defaults = DEFAULT_SIZES[type];
  const useDefault = isClickPlace(rect);
  const w = useDefault ? defaults.w : Math.max(type === 'line' ? 1 : 4, rect.w);
  const h = useDefault ? defaults.h : Math.max(4, rect.h);
  layer.cssVars = { ...layer.cssVars, ...placeRectCssVars(rect.x, rect.y, w, h) };
  if (type === 'ellipse') layer.cssVars['--border-radius'] = '50%';
  if (type === 'line') layer = placeLine(layer, rect, w, useDefault);

  let layers = [...document.layers, layer];
  if (type === 'grid') layers = addGridSlots(layers, layer);
  const key = type === 'field' ? layer.meta?.key : undefined;
  const fields = key
    ? [...document.fields.filter((field) => field.key !== key), { id: newId(), key, label: key }]
    : document.fields;
  return { layer, next: syncImagesPerPage({ ...document, layers, fields }) };
}
