import type { CanvasLayer } from '../types';

export interface FindOptions {
  matchCase?: boolean;
}

export interface TextMatch {
  layerId: string;
  pageIndex: number;
  occurrence: number;
  before: string;
  text: string;
  after: string;
  locked: boolean;
}

const CONTEXT_CHARS = 24;

function isSearchable(layer: CanvasLayer): boolean {
  return layer.type === 'text' && typeof layer.value === 'string' && layer.value.length > 0;
}

function lockedIds(layers: CanvasLayer[]): Set<string> {
  const byId = new Map(layers.map((l) => [l.id, l] as const));
  const locked = new Set<string>();
  for (const layer of layers) {
    const seen = new Set<string>();
    for (let cur: CanvasLayer | undefined = layer; cur && !seen.has(cur.id); cur = byId.get(cur.parentId ?? '')) {
      seen.add(cur.id);
      if (cur.locked) {
        locked.add(layer.id);
        break;
      }
    }
  }
  return locked;
}

function occurrences(value: string, query: string, matchCase: boolean): number[] {
  if (!query) return [];
  const hay = matchCase ? value : value.toLocaleLowerCase();
  const needle = matchCase ? query : query.toLocaleLowerCase();
  if (hay.length !== value.length || needle.length !== query.length) return [];
  const out: number[] = [];
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length)) out.push(at);
  return out;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ');
}

export function findTextMatches(layers: CanvasLayer[], query: string, options: FindOptions = {}): TextMatch[] {
  const matchCase = options.matchCase ?? false;
  const locked = lockedIds(layers);
  const matches: TextMatch[] = [];
  const ordered = layers
    .map((layer, order) => ({ layer, order }))
    .filter(({ layer }) => isSearchable(layer))
    .sort((a, b) => (a.layer.pageIndex ?? 0) - (b.layer.pageIndex ?? 0) || a.order - b.order);
  for (const { layer } of ordered) {
    occurrences(layer.value, query, matchCase).forEach((at, occurrence) => {
      matches.push({
        layerId: layer.id,
        pageIndex: layer.pageIndex ?? 0,
        occurrence,
        before: oneLine(layer.value.slice(Math.max(0, at - CONTEXT_CHARS), at)),
        text: layer.value.slice(at, at + query.length),
        after: oneLine(layer.value.slice(at + query.length, at + query.length + CONTEXT_CHARS)),
        locked: locked.has(layer.id),
      });
    });
  }
  return matches;
}

function replaceIn(value: string, query: string, replacement: string, matchCase: boolean, only?: number): string {
  const found = occurrences(value, query, matchCase);
  const targets = only === undefined ? found : found.filter((_, i) => i === only);
  if (!targets.length) return value;
  let out = '';
  let last = 0;
  for (const at of targets) {
    out += value.slice(last, at) + replacement;
    last = at + query.length;
  }
  return out + value.slice(last);
}

export interface ReplaceTarget {
  layerId: string;
  occurrence: number;
}

export function replaceTextMatches(
  layers: CanvasLayer[],
  query: string,
  replacement: string,
  options: FindOptions & { target?: ReplaceTarget } = {},
): { layers: CanvasLayer[]; replaced: number } {
  if (!query) return { layers, replaced: 0 };
  const matchCase = options.matchCase ?? false;
  const locked = lockedIds(layers);
  let replaced = 0;
  const next = layers.map((layer) => {
    if (!isSearchable(layer) || locked.has(layer.id)) return layer;
    if (options.target && options.target.layerId !== layer.id) return layer;
    const only = options.target?.occurrence;
    const count = occurrences(layer.value, query, matchCase).length;
    if (!count || (only !== undefined && only >= count)) return layer;
    const value = replaceIn(layer.value, query, replacement, matchCase, only);
    if (value === layer.value) return layer;
    replaced += only === undefined ? count : 1;
    return { ...layer, value };
  });
  return replaced ? { layers: next, replaced } : { layers, replaced: 0 };
}
