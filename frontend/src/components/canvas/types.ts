import schema from '../../../../shared/canvas-schema.json';

export const DOCUMENT_VERSION = schema.documentVersion as unknown as 2;

const A4_WIDTH_MM = schema.a4.widthMm as number;
const A4_HEIGHT_MM = schema.a4.heightMm as number;
const GUIDE_AXES = new Set<CanvasGuide['axis']>(schema.guideAxes as CanvasGuide['axis'][]);

export const DEFAULT_PAGE_MARGIN_MM = 10;

export const A4_WIDTH_PX = Math.round((A4_WIDTH_MM * 96) / 25.4);
export const A4_HEIGHT_PX = Math.round((A4_HEIGHT_MM * 96) / 25.4);

export type GridRule = { whenImages: number; cols: number; rows: number };

export type CanvasLayerType =
  | 'text'
  | 'image'
  | 'frame'
  | 'component'
  | 'field'
  | 'logo'
  | 'imageSlot'
  | 'rect'
  | 'grid'
  | 'group'
  | 'table'
  | 'checkbox'
  | 'signature'
  | 'line'
  | 'ellipse'
  | 'arrow'
  | 'polygon'
  | 'star'
  | 'diamond'
  | 'hexagon'
  | 'pentagon'
  | 'boolean';

export interface LayerCssVars {
  '--width': string;
  '--height': string;
  '--translate-x': string;
  '--translate-y': string;
  '--background-color'?: string;
  '--color'?: string;
  '--font-size'?: string;
  '--font-weight'?: string;
  '--font-family'?: string;
  '--text-align'?: string;
  '--font-style'?: string;
  '--text-decoration'?: string;
  '--letter-spacing'?: string;
  '--text-transform'?: string;
  '--text-valign'?: string;
  '--opacity'?: string;
  '--border'?: string;
  '--border-width'?: string;
  '--border-color'?: string;
  '--border-radius'?: string;
  '--radius-tl'?: string;
  '--radius-tr'?: string;
  '--radius-br'?: string;
  '--radius-bl'?: string;
  '--rotate'?: string;
  '--object-fit'?: string;
  '--scale-x'?: string;
  '--scale-y'?: string;
  '--fill-opacity'?: string;
  '--fill-visible'?: string;
  '--fill-type'?: string;
  '--fill-color-2'?: string;
  '--fill-angle'?: string;
  '--filter-blur'?: string;
  '--image-zoom'?: string;
  '--object-position'?: string;
  '--stroke-dash'?: string;
  '--stroke-opacity'?: string;
  '--stroke-visible'?: string;
  '--stroke-align'?: string;
  '--box-shadow'?: string;
  '--aspect-locked'?: string;
  '--stroke-start'?: string;
  '--stroke-end'?: string;
  '--blend-mode'?: string;
  '--resize-anchor'?: string;
  [key: string]: string | undefined;
}

export type StrokeCap = 'none' | 'round' | 'square' | 'arrow';

export type PathPoint = {
  x: number;
  y: number;
  hin?: { x: number; y: number } | null;
  hout?: { x: number; y: number } | null;
};

export type LayerPath = {
  points: PathPoint[];
  closed?: boolean;
};

export type CanvasTool =
  | 'select'
  | 'hand'
  | 'text'
  | 'field'
  | 'rect'
  | 'logo'
  | 'imageSlot'
  | 'image'
  | 'grid'
  | 'table'
  | 'checkbox'
  | 'signature'
  | 'line'
  | 'ellipse'
  | 'arrow'
  | 'polygon'
  | 'star'
  | 'diamond'
  | 'hexagon'
  | 'pentagon'
  | 'lasso'
  | 'bend'
  | 'cut';

export type CanvasMode = 'design' | 'generate';

export type AutoLayoutDirection = 'row' | 'col';
export type AutoLayoutAlign = 'start' | 'center' | 'end' | 'stretch';
export type AutoLayoutSizing = 'hug' | 'fixed';
export type ChildLayoutSizing = 'fixed' | 'hug' | 'fill';
export type FrameConstraint = 'start' | 'end' | 'center' | 'scale';

export interface LayerAutoLayout {
  direction: AutoLayoutDirection;
  gapMm: number;
  padMm: number;
  padTopMm?: number;
  padRightMm?: number;
  padBottomMm?: number;
  padLeftMm?: number;
  alignMain: AutoLayoutAlign;
  alignCross: AutoLayoutAlign;
  sizing: AutoLayoutSizing;
  wrap?: boolean;
  crossGapMm?: number;
}

interface VariantPropBinding {
  fieldKey: string;
  mapping?: Record<string, string>;
  fallback?: string;
}

interface VariantDataBinding {
  fieldKey?: string;
  mapping?: Record<string, string>;
  fallbackVariant?: string;
  propBindings?: Record<string, VariantPropBinding>;
}

export interface LayerMeta {
  key?: string;
  fallback?: string;
  side?: 'left' | 'right';
  index?: number;
  cols?: number;
  rows?: number;
  gapMm?: number;
  colTracks?: number[];
  rowTracks?: number[];
  rules?: GridRule[];
  showDate?: boolean;
  showCoords?: boolean;
  showFilename?: boolean;
  checked?: boolean;
  rowsData?: string;
  imagesPerPage?: number;
  path?: LayerPath;
  autoLayout?: LayerAutoLayout;
  layoutSizingMain?: ChildLayoutSizing;
  layoutSizingCross?: ChildLayoutSizing;
  constraintH?: FrameConstraint;
  constraintV?: FrameConstraint;
  instanceOf?: string;
  overrideVars?: Partial<LayerCssVars>;
  variant?: string;
  variantProps?: Record<string, string>;
  variantBinding?: VariantDataBinding;
  componentId?: string;
  variants?: Record<string, Partial<LayerCssVars>>;
  maskLayerId?: string;
  ops?: Array<{ op: 'union' | 'subtract' | 'intersect' | 'exclude'; layerId: string }>;
}

export interface CanvasLayer {
  id: string;
  type: CanvasLayerType;
  name: string;
  value: string;
  locked?: boolean;
  parentId?: string;
  visible?: boolean;
  pageIndex?: number;
  cssVars: LayerCssVars;
  meta?: LayerMeta;
  fillStyleId?: string;
  textStyleId?: string;
  effectStyleId?: string;
}

export interface CanvasFieldDef {
  id: string;
  key: string;
  label: string;
}

export interface CanvasGuide {
  id: string;
  axis: 'x' | 'y';
  posMm: number;
  pageIndex?: number;
}

export type CanvasStyleKind = 'color' | 'text' | 'effect';

export interface CanvasSharedStyle {
  id: string;
  name: string;
  kind: CanvasStyleKind;
  cssVars: Partial<LayerCssVars>;
}

export interface CanvasDocument {
  version: 1 | typeof DOCUMENT_VERSION;
  id: string;
  name: string;
  updatedAt?: string;
  page: { widthMm: number; heightMm: number };
  layers: CanvasLayer[];
  fields: CanvasFieldDef[];
  pages?: Array<{ id: string; name: string }>;
  settings?: {
    imagesPerPage?: number;
    gridRules?: GridRule[];
    showRulers?: boolean;
    snapToGrid?: boolean;
    gridSizeMm?: number;
    pageMarginMm?: number;
  };
  guides?: CanvasGuide[];
  styles?: CanvasSharedStyle[];
}

export function resolvePageMarginMm(settings?: CanvasDocument['settings']): number {
  if (settings?.pageMarginMm === undefined) return DEFAULT_PAGE_MARGIN_MM;
  const n = settings.pageMarginMm;
  if (!Number.isFinite(n) || n < 0) return DEFAULT_PAGE_MARGIN_MM;
  return n;
}

export interface CanvasDocumentSummary {
  id: string;
  name: string;
  updatedAt?: string;
}

export function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function pageCountFromDoc(doc: CanvasDocument): number {
  if (doc.pages?.length) return doc.pages.length;
  const indices = doc.layers.map((l) => l.pageIndex ?? 0);
  return indices.length ? Math.max(...indices) + 1 : 1;
}

const PY_INT_STRING_RE = /^[+-]?\d(?:_?\d)*$/;
const PY_FLOAT_STRING_RE = /^[+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?$/;

function pyNumericString(value: string, re: RegExp): number {
  const trimmed = value.trim();
  return re.test(trimmed) ? Number(trimmed.replace(/_/g, '')) : NaN;
}

function normalizeGuidePageIndex(value: unknown, lastPage: number): number {
  let parsed = 0;
  if (typeof value === 'number' && Number.isFinite(value)) {
    parsed = Math.trunc(value);
  } else if (typeof value === 'string') {
    const parsedString = pyNumericString(value, PY_INT_STRING_RE);
    if (Number.isFinite(parsedString)) parsed = parsedString;
  }
  return Math.min(Math.max(0, parsed), lastPage);
}

function normalizeGuides(raw: unknown, lastPage: number): CanvasGuide[] {
  if (!Array.isArray(raw)) return [];
  const guides: CanvasGuide[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Record<string, unknown>;
    const axis = candidate.axis;
    if (typeof axis !== 'string' || !GUIDE_AXES.has(axis as CanvasGuide['axis'])) continue;
    const posRaw = candidate.posMm;
    if (typeof posRaw !== 'number' && typeof posRaw !== 'string') continue;
    const posMm = typeof posRaw === 'number' ? posRaw : pyNumericString(posRaw, PY_FLOAT_STRING_RE);
    if (!Number.isFinite(posMm)) continue;
    const id = String(candidate.id ?? '').trim() || newId();
    guides.push({
      id,
      axis: axis as CanvasGuide['axis'],
      posMm,
      pageIndex: normalizeGuidePageIndex(candidate.pageIndex, lastPage),
    });
  }
  return guides;
}

function findParentCycleBreaks(layers: CanvasLayer[]): Set<string> {
  const parentOf = new Map(layers.map((l) => [l.id, l.parentId] as const));
  const visited = new Set<string>(),
    cycleNodes = new Set<string>();
  for (const layer of layers) {
    if (visited.has(layer.id) || !layer.parentId) {
      visited.add(layer.id);
      continue;
    }
    const path = new Set<string>();
    let cursor: string | undefined = layer.id;
    while (cursor && parentOf.has(cursor) && !visited.has(cursor)) {
      if (path.has(cursor)) {
        cycleNodes.add(cursor);
        break;
      }
      path.add(cursor);
      cursor = parentOf.get(cursor);
    }
    for (const id of path) visited.add(id);
  }
  return cycleNodes;
}

export class UnsupportedCanvasVersionError extends Error {
  readonly foundVersion: number;

  constructor(foundVersion: number) {
    super(`El documento Canvas usa el formato v${foundVersion}, más reciente que v${DOCUMENT_VERSION}; actualiza Antares para abrirlo`);
    this.name = 'UnsupportedCanvasVersionError';
    this.foundVersion = foundVersion;
  }
}

export function assertSupportedCanvasVersion(version: unknown): void {
  if (typeof version === 'number' && Number.isFinite(version) && version > DOCUMENT_VERSION) {
    throw new UnsupportedCanvasVersionError(version);
  }
}

export function normalizeDocument(doc: CanvasDocument): CanvasDocument {
  assertSupportedCanvasVersion(doc?.version);
  const parentCycleNodes = findParentCycleBreaks(doc.layers);
  const needsUpgrade = doc.version !== DOCUMENT_VERSION;
  const needsRepair =
    !doc.pages?.length ||
    doc.settings == null ||
    doc.guides == null ||
    doc.styles == null ||
    doc.layers.some((layer) => layer.pageIndex == null);

  if (!needsUpgrade && !needsRepair) {
    const lastPage = Math.max(0, (doc.pages?.length ?? 1) - 1);
    const clampNeeded = doc.layers.some((layer) => (layer.pageIndex ?? 0) > lastPage || (layer.pageIndex ?? 0) < 0);
    const layerIds = new Set(doc.layers.map((layer) => layer.id));
    const treeNeedsRepair = doc.layers.some(
      (layer) => layer.parentId && (layer.parentId === layer.id || !layerIds.has(layer.parentId)),
    );
    const opsNeedRepair = doc.layers.some((layer) =>
      layer.meta?.ops?.some(
        (entry) => !entry || typeof entry !== 'object' || entry.layerId === layer.id || !layerIds.has(entry.layerId),
      ),
    );
    if (!clampNeeded && !treeNeedsRepair && !opsNeedRepair && !parentCycleNodes.size) {
      return {
        ...doc,
        guides: normalizeGuides(doc.guides, lastPage),
        styles: doc.styles ?? [],
        updatedAt: doc.updatedAt || new Date().toISOString(),
      };
    }
  }

  const upgraded =
    !needsUpgrade && !needsRepair
      ? doc
      : {
          ...doc,
          version: DOCUMENT_VERSION as typeof DOCUMENT_VERSION,
          pages: doc.pages?.length
            ? doc.pages
            : Array.from({ length: pageCountFromDoc(doc) }, (_, i) => ({
                id: newId(),
                name: `Página ${i + 1}`,
              })),
          layers: doc.layers.map((layer) => ({
            ...layer,
            pageIndex: layer.pageIndex ?? 0,
          })),
          settings: doc.settings ?? {},
          guides: doc.guides ?? [],
          styles: doc.styles ?? [],
        };

  const lastPage = Math.max(0, (upgraded.pages?.length ?? 1) - 1);
  let layers = upgraded.layers.map((layer) => {
    const raw = layer.pageIndex ?? 0;
    const clamped = Math.min(Math.max(0, raw), lastPage);
    return clamped === layer.pageIndex ? layer : { ...layer, pageIndex: clamped };
  });

  const validIds = new Set(layers.map((l) => l.id));
  layers = layers.map((layer) => {
    if (layer.parentId && (!validIds.has(layer.parentId) || layer.parentId === layer.id)) {
      return { ...layer, parentId: undefined };
    }
    return layer;
  });

  if (parentCycleNodes.size) {
    layers = layers.map((layer) => (parentCycleNodes.has(layer.id) ? { ...layer, parentId: undefined } : layer));
  }

  layers = layers.map((layer) => {
    const ops = layer.meta?.ops;
    if (!ops?.length) return layer;
    const kept = ops.filter(
      (entry) => !!entry && typeof entry === 'object' && entry.layerId !== layer.id && validIds.has(entry.layerId),
    );
    if (kept.length === ops.length) return layer;
    const meta = { ...layer.meta };
    if (kept.length) meta.ops = kept;
    else delete meta.ops;
    return { ...layer, meta };
  });

  return {
    ...upgraded,
    layers,
    guides: normalizeGuides(upgraded.guides, lastPage),
    styles: upgraded.styles ?? [],
    updatedAt: upgraded.updatedAt || new Date().toISOString(),
  };
}

export function createEmptyDocument(name = 'Sin título'): CanvasDocument {
  const pageId = newId();
  return {
    version: DOCUMENT_VERSION,
    id: newId(),
    name,
    updatedAt: new Date().toISOString(),
    page: { widthMm: A4_WIDTH_MM, heightMm: A4_HEIGHT_MM },
    pages: [{ id: pageId, name: 'Página 1' }],
    settings: {},
    guides: [],
    styles: [],
    layers: [
      {
        id: newId(),
        type: 'frame',
        name: 'Página A4',
        value: '',
        locked: true,
        pageIndex: 0,
        cssVars: {
          '--width': `${A4_WIDTH_MM}mm`,
          '--height': `${A4_HEIGHT_MM}mm`,
          '--translate-x': '0mm',
          '--translate-y': '0mm',
          '--background-color': '#ffffff',
        },
      },
    ],
    fields: [],
  };
}

export function parseMm(value: string | undefined, fallback = 0): number {
  if (!value) return fallback;
  const match = String(value)
    .trim()
    .match(/^(-?[\d.]+)\s*mm$/i);
  if (match) return Number(match[1]);
  const px = String(value)
    .trim()
    .match(/^(-?[\d.]+)\s*px$/i);
  if (px) return (Number(px[1]) * 25.4) / 96;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function mm(n: number): string {
  return `${Math.round(n * 100) / 100}mm`;
}
