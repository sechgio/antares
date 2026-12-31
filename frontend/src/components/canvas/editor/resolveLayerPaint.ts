import type { CanvasLayer } from '../types';
import { buildLayerPaintStyle, keepSpreadOnlyShadows } from '../ops/layerPaint';

const paintKeyCache = new WeakMap<CanvasLayer['cssVars'], Map<string, string>>();
function paintVarsKey(vars: CanvasLayer['cssVars'], scale: number, lineOverride: boolean): string {
  let byScale = paintKeyCache.get(vars);
  if (!byScale) {
    byScale = new Map<string, string>();
    paintKeyCache.set(vars, byScale);
  }
  const cacheKey = `${scale}|${lineOverride ? 1 : 0}`;
  const hit = byScale.get(cacheKey);
  if (hit !== undefined) return hit;
  let key = cacheKey;
  for (const k of Object.keys(vars)) {
    if (k === '--translate-x' || k === '--translate-y') continue;
    key += `|${k}=${vars[k as keyof typeof vars] ?? ''}`;
  }
  byScale.set(cacheKey, key);
  return key;
}

export type LayerPaintCache = { key: string; paint: Record<string, string> };

export function resolveLayerPaint(
  previous: LayerPaintCache | null,
  layer: CanvasLayer,
  paintSource: CanvasLayer['cssVars'],
  scale: number,
  clipPath: string | undefined,
  moving: boolean,
  panning: boolean,
): LayerPaintCache {
  const isLine = layer.type === 'line';
  const hasExplicitRadius = Boolean(
    layer.cssVars['--border-radius'] ||
    layer.cssVars['--radius-tl'] ||
    layer.cssVars['--radius-tr'] ||
    layer.cssVars['--radius-br'] ||
    layer.cssVars['--radius-bl'],
  );
  const paintDefer = moving ? 2 : panning ? 1 : 0;
  const paintCacheKey = `${paintVarsKey(paintSource, scale, isLine)}|${clipPath ?? ''}|${hasExplicitRadius ? 1 : 0}|${layer.type}|${paintDefer}`;

  if (previous?.key === paintCacheKey) return previous;
  const paintVars = isLine
    ? {
        ...paintSource,
        '--background-color': 'transparent',
        '--fill-visible': '0',
        '--border-width': '0px',
        '--stroke-visible': '0',
        '--border': '',
      }
    : paintSource;
  const paint = buildLayerPaintStyle(paintVars, { scale });
  if (clipPath) {
    paint.borderRadius = '0px';
  } else if (!hasExplicitRadius && layer.type === 'ellipse') {
    paint.borderRadius = '50%';
  }

  if (moving || panning) {
    delete paint.filter;
    const shadow = !moving && paint.boxShadow && keepSpreadOnlyShadows(paint.boxShadow);
    if (shadow) paint.boxShadow = shadow;
    else delete paint.boxShadow;
  }
  return { key: paintCacheKey, paint };
}
