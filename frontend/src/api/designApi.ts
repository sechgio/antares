import { _invoke } from './core';
import { createAssetBridge } from './designAssets';

export type DesignPagePreset = keyof typeof import('../../../shared/design-schema.json').pagePresets;

export type DesignLayout = 'title' | 'section' | 'bullets' | 'twoColumn' | 'stat' | 'quote' | 'blank';

export interface DesignPage {
  preset: DesignPagePreset;
  widthMm: number;
  heightMm: number;
}

export interface DesignTheme {
  background: string;
  surface: string;
  text: string;
  muted: string;
  accent: string;
  accentAlt: string;
  headFont: string;
  bodyFont: string;
}

export interface DesignSlide {
  id: string;
  layout: DesignLayout;
  title: string;
  subtitle: string;
  body: string;
  bullets: string[];
  left: string[];
  right: string[];
  statValue: string;
  statLabel: string;
  quoteText: string;
  quoteAuthor: string;
  notes: string;
}

export interface DesignDocument {
  version: number;
  id: string;
  name: string;
  prompt: string;
  updatedAt: string;
  page: DesignPage;
  theme: DesignTheme;
  slides: DesignSlide[];
}

export interface DesignListItem extends Pick<DesignDocument, 'id' | 'name' | 'updatedAt'> {
  slideCount: number;
  page: Partial<DesignPage>;
}

export interface DesignMemoryResponse {
  memory: DesignMemory;
  noteCount?: number;
}

export interface DesignFinding {
  kind: 'overflow' | 'collision' | 'tiny-text' | 'empty-slide' | 'contrast' | 'layout-monotony';
  severity: 'error' | 'warning';
  slide: number;
  message: string;
  detail: Record<string, unknown>;
}

export interface DesignPreflight {
  ok: boolean;
  slideCount: number;
  findings: DesignFinding[];
  errorCount: number;
  warningCount: number;
}

export interface DesignNote {
  id: string;
  text: string;
  createdAt: string;
}

export interface DesignMemory {
  version: number;
  notes: DesignNote[];
}

export type CanvasNoteFill = 'yellow' | 'gray' | 'blue' | 'green' | 'pink';

export interface CanvasBoard {
  x: number;
  y: number;
  w: number;
  h: number;
  title?: string;
  html: string;
}

export interface CanvasNote {
  x: number;
  y: number;
  text: string;
  w?: number;
  s?: number;
  fill?: CanvasNoteFill;
  kind?: 'title1';
}

export interface DesignCanvas {
  version: number;
  kind: 'canvas';
  id: string;
  title: string;
  prompt: string;
  updatedAt: string;
  boards: Record<string, CanvasBoard>;
  order: string[];
  notes: Record<string, CanvasNote>;
  revision?: number;
  agentSessionId?: string;
}

export interface DesignCanvasVersion {
  versionId: string;
  updatedAt: string;
  revision: number;
  boardCount: number;
  reason: string;
}

export interface DesignCanvasTrashItem extends Pick<DesignCanvasListItem, 'id' | 'name' | 'boardCount'> {
  deletedAt: string;
}

export interface DesignCanvasListItem {
  id: string;
  name: string;
  updatedAt: string;
  boardCount: number;
  cover?: Pick<CanvasBoard, 'html' | 'w' | 'h'>;
  agentSessionId?: string;
}

const assets = createAssetBridge((names) => _invoke<{ assets: Record<string, string> }>('design_canvas_assets', { names }));

async function withImages<T extends { canvas: DesignCanvas }>(pending: Promise<T>): Promise<T> {
  const result = await pending;
  return { ...result, canvas: await assets.fromRefs(result.canvas) };
}

export const designApi = {
  designCanvasList: () => _invoke<{ canvases: DesignCanvasListItem[] }>('design_canvas_list'),

  designCanvasGet: (id: string) => withImages(_invoke<{ canvas: DesignCanvas }>('design_canvas_get', { id, refs: true })),

  designCanvasCreateEmpty: () => withImages(_invoke<{ canvas: DesignCanvas }>('design_canvas_create_empty', { refs: true })),

  designCanvasSave: async (canvas: DesignCanvas, baseRevision?: number) => {
    const sent = await assets.toRefs(canvas);
    return withImages(_invoke<{ canvas: DesignCanvas; conflict?: boolean }>('design_canvas_save', baseRevision === undefined ? { canvas: sent, refs: true } : { canvas: sent, base_revision: baseRevision, refs: true }));
  },

  designCanvasBind: (id: string, sessionId: string) =>
    withImages(_invoke<{ canvas: DesignCanvas }>('design_canvas_bind', { id, session_id: sessionId, refs: true })),

  designCanvasView: (id: string, view: { board: string; path: string; label: string } | null) =>
    _invoke<{ ok: boolean }>('design_canvas_view', view ? { id, ...view } : { id }),

  designCanvasHistory: (id: string) => _invoke<{ versions: DesignCanvasVersion[] }>('design_canvas_history', { id }),

  designCanvasRestore: (id: string, versionId: string) =>
    withImages(_invoke<{ canvas: DesignCanvas }>('design_canvas_restore', { id, version_id: versionId, refs: true })),

  designCanvasExportPdf: (id: string) =>
    _invoke<{ pdf_base64: string; filename: string }>('design_canvas_export_pdf', { id }),

  designCanvasExportPng: (id: string, board: string) =>
    _invoke<{ png_base64: string; filename: string }>('design_canvas_export_png', { id, board }),

  designCanvasTrash: () => _invoke<{ canvases: DesignCanvasTrashItem[] }>('design_canvas_trash'),

  designCanvasTrashRestore: (id: string) => withImages(_invoke<{ canvas: DesignCanvas }>('design_canvas_trash_restore', { id, refs: true })),

  designCanvasTrashPurge: (id: string) => _invoke<{ deleted: boolean; id: string }>('design_canvas_trash_purge', { id }),

  designCanvasDelete: (id: string) => _invoke<{ deleted: boolean; id: string }>('design_canvas_delete', { id }),
};
