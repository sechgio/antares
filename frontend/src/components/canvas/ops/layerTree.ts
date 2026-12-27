import type { CanvasLayer } from '../types';
import { isNestingLayerType } from '../layerKinds';

interface LayerTreeNode {
  layer: CanvasLayer;
  children: LayerTreeNode[];
}

export interface FlatLayerRow {
  layer: CanvasLayer;
  depth: number;
  hasChildren: boolean;
}

export function isLayerContainer(layer: CanvasLayer): boolean {
  return isNestingLayerType(layer.type);
}

export function expandWithDescendants(layers: CanvasLayer[], ids: string[]): string[] {
  if (ids.length === 0) return [];
  const childrenByParent = new Map<string, string[]>();
  for (const layer of layers) {
    if (!layer.parentId) continue;
    const list = childrenByParent.get(layer.parentId);
    if (list) list.push(layer.id);
    else childrenByParent.set(layer.parentId, [layer.id]);
  }
  const idSet = new Set(ids);
  const stack = [...ids];
  while (stack.length) {
    const id = stack.pop()!;
    const kids = childrenByParent.get(id);
    if (!kids) continue;
    for (const kid of kids) {
      if (idSet.has(kid)) continue;
      idSet.add(kid);
      stack.push(kid);
    }
  }
  return [...idSet];
}

function* walkAncestors(
  layers: CanvasLayer[] | Map<string, CanvasLayer>,
  ids: readonly string[],
): Iterable<string> {
  if (!ids.length) return;
  const byId = layers instanceof Map ? layers : new Map(layers.map((layer) => [layer.id, layer]));
  const seen = new Set<string>();
  for (const id of ids) {
    let parentId = byId.get(id)?.parentId;
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      yield parentId;
      parentId = byId.get(parentId)?.parentId;
    }
  }
}

export function ancestorIds(
  layers: CanvasLayer[] | Map<string, CanvasLayer>,
  id: string,
): string[] {
  return [...walkAncestors(layers, [id])];
}

export function siblingLayerId(layers: CanvasLayer[], id: string, step: 1 | -1): string | null {
  const layer = layers.find((l) => l.id === id);
  if (!layer) return null;
  const parentId = layer.parentId ?? null;
  const siblings = layers.filter(
    (l) => (l.parentId ?? null) === parentId && l.type !== 'frame' && l.visible !== false,
  );
  if (siblings.length < 2) return null;
  const i = siblings.indexOf(layer);
  if (i < 0) return null;
  return siblings[(i + step + siblings.length) % siblings.length]!.id;
}

export function childIdsOf(layers: CanvasLayer[], parentId: string): string[] {
  return layers.filter((l) => l.parentId === parentId).map((l) => l.id);
}

function attachLayerChildren(
  roots: LayerTreeNode[],
  byParent: Map<string | undefined, LayerTreeNode[]>,
): void {
  const pending = [...roots].reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (!isLayerContainer(node.layer)) continue;
    const children = byParent.get(node.layer.id);
    if (!children) continue;
    byParent.delete(node.layer.id);
    node.children = children;
    for (let index = children.length - 1; index >= 0; index--) {
      pending.push(children[index]!);
    }
  }
}

export function buildLayerTree(layers: CanvasLayer[]): LayerTreeNode[] {
  const content = layers.filter((l) => l.type !== 'frame');
  const idSet = new Set(content.map((l) => l.id));
  const roots: LayerTreeNode[] = [];
  const byParent = new Map<string | undefined, LayerTreeNode[]>([[undefined, roots]]);

  for (const layer of content.reverse()) {
    const key = layer.parentId && idSet.has(layer.parentId) ? layer.parentId : undefined;
    const list = byParent.get(key) ?? [];
    list.push({ layer, children: [] });
    byParent.set(key, list);
  }

  attachLayerChildren(roots, byParent);
  return roots;
}

export function reconcileExpandedContainers(
  prevExpanded: ReadonlySet<string>,
  prevKnown: ReadonlySet<string>,
  containerIds: readonly string[],
): { expanded: Set<string>; known: Set<string> } {
  const known = new Set<string>();
  const expanded = new Set<string>();
  for (const id of containerIds) {
    known.add(id);
    if (!prevKnown.has(id) || prevExpanded.has(id)) expanded.add(id);
  }
  return { expanded, known };
}

export function expandAncestorsForSelection(
  expanded: ReadonlySet<string>,
  layers: CanvasLayer[] | Map<string, CanvasLayer>,
  selectedIds: readonly string[],
): Set<string> {
  let next: Set<string> | null = null;
  for (const ancestorId of walkAncestors(layers, selectedIds)) {
    if (expanded.has(ancestorId)) continue;
    next ??= new Set(expanded);
    next.add(ancestorId);
  }
  return next ?? (expanded instanceof Set ? expanded : new Set(expanded));
}

export function flattenLayerTree(nodes: LayerTreeNode[], expandedIds: Set<string>): FlatLayerRow[] {
  const rows: FlatLayerRow[] = [];
  const walk = (list: LayerTreeNode[]) => {
    const stack = [{ nodes: list, index: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      const node = frame.nodes[frame.index++];
      if (!node) {
        stack.pop();
        continue;
      }
      const hasChildren = node.children.length > 0;
      rows.push({ layer: node.layer, depth: stack.length - 1, hasChildren });
      if (expandedIds.has(node.layer.id)) {
        stack.push({ nodes: node.children, index: 0 });
      }
    }
  };
  walk(nodes);
  return rows;
}
