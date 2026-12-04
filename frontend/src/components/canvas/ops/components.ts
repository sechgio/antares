import type { CanvasDocument, CanvasLayer, LayerCssVars } from '../types';
import { mm, newId, parseMm } from '../types';
import { expandWithDescendants } from './layerTree';
import { cssVarsEqual } from './sharedStyles';
import { masterBaseCssVars, resolveVariantPatch } from './variants';

export const INSTANCE_OFFSET_MM = 5;

function variantsEqual(
  a: Record<string, Partial<LayerCssVars>> | undefined,
  b: Record<string, Partial<LayerCssVars>> | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (!cssVarsEqual(a[key] ?? {}, b[key] ?? {})) return false;
  }
  return true;
}

export function indexComponentMasters(layers: CanvasLayer[]): Map<string, CanvasLayer> {
  const masters = new Map<string, CanvasLayer>();
  for (const layer of layers) {
    if (layer.meta?.componentId) masters.set(layer.meta.componentId, layer);
    else if (layer.type === 'component' && !layer.meta?.instanceOf) masters.set(layer.id, layer);
  }
  return masters;
}

export function createComponentFromLayer(layer: CanvasLayer, _doc: CanvasDocument): CanvasLayer {
  const { instanceOf: _instanceOf, overrideVars: _ov, variant: _v, ...restMeta } = layer.meta ?? {};
  return {
    ...layer,
    type: 'component',
    meta: {
      ...restMeta,
      componentId: layer.id,
    },
  };
}

export function instantiateComponent(
  master: CanvasLayer,
  doc: CanvasDocument,
  overrideVars?: Partial<LayerCssVars>,
  variantOrOptions?: string | { variant?: string; variantProps?: Record<string, string> },
  options?: { offsetMm?: number },
): { instance: CanvasLayer; childLayers: CanvasLayer[] } {
  const masterId = master.meta?.componentId ?? master.id;
  const instanceId = newId();
  const offset = options?.offsetMm ?? INSTANCE_OFFSET_MM;
  const userOverrides =
    overrideVars && Object.keys(overrideVars).length > 0 ? { ...overrideVars } : {};

  const baseTx = parseMm(userOverrides['--translate-x'] ?? master.cssVars['--translate-x']);
  const baseTy = parseMm(userOverrides['--translate-y'] ?? master.cssVars['--translate-y']);
  const tx = userOverrides['--translate-x'] != null ? baseTx : baseTx + offset;
  const ty = userOverrides['--translate-y'] != null ? baseTy : baseTy + offset;

  const seededOverrides: Partial<LayerCssVars> = {
    ...userOverrides,
    '--translate-x': mm(tx),
    '--translate-y': mm(ty),
  };

  const initialVariant =
    typeof variantOrOptions === 'string' ? variantOrOptions : variantOrOptions?.variant;
  const initialProps =
    typeof variantOrOptions === 'object' ? variantOrOptions.variantProps : undefined;

  const patch = resolveVariantPatch(master, initialVariant, initialProps).patch;

  const resolved = {
    ...master.cssVars,
    ...patch,
    ...seededOverrides,
  } as LayerCssVars;

  const { componentId: _cid, variants: _vars, ...restMeta } = master.meta ?? {};
  const instance: CanvasLayer = {
    ...master,
    id: instanceId,
    type: 'component',
    name: `${master.name} instancia`,
    cssVars: resolved,
    meta: {
      ...restMeta,
      instanceOf: masterId,
      overrideVars: seededOverrides,
      ...(initialVariant ? { variant: initialVariant } : {}),
      ...(initialProps ? { variantProps: initialProps } : {}),
    },
  };

  const descendantIds = expandWithDescendants(doc.layers, [master.id]);
  const idMap = new Map(descendantIds.map((id) => [id, id === master.id ? instanceId : newId()]));
  const childLayers = doc.layers
    .filter((layer) => layer.id !== master.id && idMap.has(layer.id))
    .map((layer): CanvasLayer => ({
      ...layer,
      id: idMap.get(layer.id)!,
      parentId: layer.parentId ? idMap.get(layer.parentId) ?? layer.parentId : undefined,
    }));

  return { instance, childLayers };
}

export function applyInstanceOverrides(
  instance: CanvasLayer,
  master: CanvasLayer | undefined,
  data?: Record<string, unknown>,
): LayerCssVars {
  const overrides = instance.meta?.overrideVars ?? {};
  if (!master) {
    return { ...instance.cssVars, ...overrides } as LayerCssVars;
  }
  const { patch } = resolveVariantPatch(master, instance, undefined, data);
  return {
    ...master.cssVars,
    ...patch,
    ...overrides,
  } as LayerCssVars;
}

function deriveInstanceOverrides(
  cssVars: LayerCssVars,
  base: Partial<LayerCssVars>,
  prevOverrides: Partial<LayerCssVars>,
  previousCssVars?: LayerCssVars,
): Partial<LayerCssVars> {
  const overrideVars: Partial<LayerCssVars> = previousCssVars ? { ...prevOverrides } : {};
  const keys = Object.keys(previousCssVars ? { ...previousCssVars, ...cssVars } : cssVars);
  for (const key of keys) {
    const value = cssVars[key];
    if (previousCssVars && value === previousCssVars[key]) continue;
    if (value === undefined || value === base[key]) delete overrideVars[key];
    else overrideVars[key] = value;
  }
  return overrideVars;
}

export function bakeInstanceOverrides(
  instance: CanvasLayer,
  master: CanvasLayer | undefined,
  data?: Record<string, unknown>,
  previousCssVars?: LayerCssVars,
): CanvasLayer {
  if (!instance.meta?.instanceOf) return instance;
  const base = master ? masterBaseCssVars(master, instance, undefined, data) : {};
  const prevOverrides = instance.meta.overrideVars ?? {};
  const overrideVars = deriveInstanceOverrides(instance.cssVars, base, prevOverrides, previousCssVars);
  if (cssVarsEqual(prevOverrides, overrideVars)) {
    const resolved = applyInstanceOverrides(instance, master, data);
    if (cssVarsEqual(instance.cssVars, resolved)) return instance;
    return { ...instance, cssVars: resolved };
  }
  const meta = { ...instance.meta };
  if (Object.keys(overrideVars).length > 0) {
    meta.overrideVars = overrideVars;
  } else {
    meta.overrideVars = undefined;
  }
  return {
    ...instance,
    meta,
    cssVars: applyInstanceOverrides({ ...instance, meta }, master, data),
  };
}

function baselineLayerLookup(baseline: CanvasDocument | undefined): (id: string) => CanvasLayer | undefined {
  let baselineById: Map<string, CanvasLayer> | undefined;
  return function getBaselineLayer(id) {
    if (!baselineById) {
      baselineById = new Map();
      for (const layer of baseline?.layers ?? []) {
        const layerId = layer.id;
        if (!baselineById.has(layerId)) baselineById.set(layerId, layer);
      }
    }
    return baselineById.get(id);
  };
}

function updateComponentInstances(
  doc: CanvasDocument,
  update: (instance: CanvasLayer, masterId: string) => CanvasLayer,
): CanvasDocument {
  let layers: CanvasLayer[] | undefined;
  for (const [index, layer] of doc.layers.entries()) {
    const masterId = layer.meta?.instanceOf;
    if (masterId === undefined) continue;
    const next = update(layer, masterId);
    if (next === layer) continue;
    layers ??= doc.layers.slice();
    layers[index] = next;
  }
  return layers ? { ...doc, layers } : doc;
}

function bakeGestureInstance(
  instance: CanvasLayer,
  previous: CanvasLayer | undefined,
  layers: CanvasLayer[],
  masterId: string,
): CanvasLayer {
  if (previous && (previous.cssVars === instance.cssVars || cssVarsEqual(previous.cssVars, instance.cssVars))) {
    return instance;
  }
  const master = findComponentMaster(layers, masterId);
  return bakeInstanceOverrides(instance, master, undefined, master ? previous?.cssVars : undefined);
}

export function bakeAllInstances(doc: CanvasDocument, baseline: CanvasDocument): CanvasDocument {
  const getPrevious = baselineLayerLookup(baseline);
  return updateComponentInstances(doc, (layer, masterId) =>
    bakeGestureInstance(layer, getPrevious(layer.id), doc.layers, masterId),
  );
}

function syncInstance(
  layer: CanvasLayer,
  master: CanvasLayer | undefined,
  data?: Record<string, unknown>,
): CanvasLayer {
  if (!master) return layer;
  const cssVars = applyInstanceOverrides(layer, master, data);
  return cssVarsEqual(layer.cssVars, cssVars) ? layer : { ...layer, cssVars };
}

export function syncComponentToInstances(
  doc: CanvasDocument,
  masterId: string,
  nextMaster: CanvasLayer,
  data?: Record<string, unknown>,
): CanvasDocument {
  return updateComponentInstances(doc, (layer, id) =>
    syncInstance(layer, id === masterId ? nextMaster : undefined, data),
  );
}

function masterAppearanceChanged(prev: CanvasLayer | undefined, next: CanvasLayer): boolean {
  return !prev
    || (prev.cssVars !== next.cssVars && !cssVarsEqual(prev.cssVars, next.cssVars))
    || !variantsEqual(prev.meta?.variants, next.meta?.variants);
}

export function syncComponentFromLayer(
  doc: CanvasDocument,
  prev: CanvasLayer | undefined,
  next: CanvasLayer,
  data?: Record<string, unknown>,
): CanvasDocument {
  if (next.meta?.instanceOf) return doc;
  const masterId = next.meta?.componentId;
  if (!masterId) return doc;
  if (!masterAppearanceChanged(prev, next)) return doc;
  return syncComponentToInstances(doc, masterId, next, data);
}

function changedMasterId(layer: CanvasLayer, getPrevious: (id: string) => CanvasLayer | undefined): string | undefined {
  const masterId = layer.meta?.componentId;
  if (!masterId || layer.meta?.instanceOf) return undefined;
  return masterAppearanceChanged(getPrevious(layer.id), layer) ? masterId : undefined;
}

export function syncChangedMasters(
  doc: CanvasDocument,
  baseline: CanvasDocument | undefined,
  data?: Record<string, unknown>,
): CanvasDocument {
  const getPrevious = baselineLayerLookup(baseline);
  const changed = new Map<string, CanvasLayer>();
  for (const layer of doc.layers) {
    const id = changedMasterId(layer, getPrevious);
    if (id) changed.set(id, layer);
  }
  return changed.size
    ? updateComponentInstances(doc, (layer, id) => syncInstance(layer, changed.get(id), data))
    : doc;
}

export function resetInstanceOverrides(
  instance: CanvasLayer,
  master: CanvasLayer | undefined,
  data?: Record<string, unknown>,
): CanvasLayer {
  if (!instance.meta?.instanceOf) return instance;
  const meta = { ...instance.meta, overrideVars: undefined };
  return {
    ...instance,
    meta,
    cssVars: applyInstanceOverrides({ ...instance, meta }, master, data),
  };
}

export function detachInstance(instance: CanvasLayer): CanvasLayer {
  if (!instance.meta?.instanceOf) return instance;
  const meta = { ...instance.meta };
  delete meta.instanceOf;
  delete meta.overrideVars;
  delete meta.variant;
  delete meta.variantProps;
  delete meta.variantBinding;
  return {
    ...instance,
    type: 'group',
    name: instance.name.replace(/ instancia$/, ''),
    meta,
  };
}

export function findComponentMaster(
  layers: CanvasLayer[],
  masterId: string,
): CanvasLayer | undefined {
  return (
    layers.find((l) => l.meta?.componentId === masterId && !l.meta?.instanceOf) ??
    layers.find((l) => l.type === 'component' && l.id === masterId && !l.meta?.instanceOf)
  );
}
