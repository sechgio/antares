import { api } from '@/api';
import { agentApi } from '@/api/agentApi';
import type { DesignCanvas } from '@/api/designApi';

export const TRASH_DAYS = 30;

export function trashDaysLeft(deletedAt: string, now = Date.now()): number | null {
  const time = Date.parse(deletedAt);
  if (!Number.isFinite(time)) return null;
  return Math.max(0, TRASH_DAYS - Math.floor((now - time) / 86_400_000));
}

export const DESIGN_PROJECT_TOOLS = [
  'design_project_read',
  'design_board_write',
  'design_board_edit',
  'design_board_delete',
  'design_notes_write',
  'design_layers_read',
  'design_layers_edit',
  'design_board_screenshot',
  'design_board_measure',
];
// Tools that deliver designs outside the project canvas: in a Design chat they only pull the agent off it.
const OFF_CANVAS_TOOLS = new Set(['design_canvas_write', 'design_canvas_read', 'page_create']);

export const PROJECT_KINDS = [
  { id: 'libre', label: 'Libre', format: '' },
  {
    id: 'prototipo',
    label: 'Prototipo',
    format:
      'prototipo web de escritorio, un artboard de 1440 × 900 por pantalla, enlazados entre sí con <a href="Nombre.html">',
  },
  {
    id: 'movil',
    label: 'App móvil',
    format: 'app móvil, un artboard de 390 × 844 por pantalla, enlazados entre sí con <a href="Nombre.html">',
  },
  {
    id: 'landing',
    label: 'Landing',
    format: 'landing page de escritorio en un artboard de 1440 de ancho con la altura que necesite',
  },
  {
    id: 'diapositivas',
    label: 'Diapositivas',
    format: 'presentación, un artboard de 1280 × 720 por diapositiva, enlazadas en orden',
  },
  { id: 'poster', label: 'Póster', format: 'póster vertical en un artboard de 1080 × 1350' },
] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number]['id'];

export function projectBrief(kind: ProjectKind, sketch: boolean): string {
  const format = PROJECT_KINDS.find((item) => item.id === kind)?.format;
  const lines = [
    format && `Formato: ${format}.`,
    sketch &&
      'Fidelidad: boceto en escala de grises, sin imágenes ni colores de marca; prioriza estructura, jerarquía y flujo.',
  ].filter(Boolean);
  return lines.length ? `\n\n${lines.join('\n')}` : '';
}

export function variantsMessage(name: string): string {
  const stem = name.replace(/\.html$/, '');
  return `Crea 3 variantes del artboard ${name} como artboards nuevos (${stem}-v1.html, ${stem}-v2.html y ${stem}-v3.html) del mismo tamaño, colocados debajo del original. Conserva el contenido y cambia de forma clara la composición, la tipografía y el color en cada una. No modifiques ${name}.`;
}

export interface ProjectModel {
  provider: string;
  model?: string;
}

async function enableDesignTools(sessionId: string): Promise<void> {
  const { tools } = await agentApi.agentToolsList(sessionId);
  const current = tools.filter((tool) => tool.enabled).map((tool) => tool.name);
  const wanted = [...new Set([...current.filter((name) => !OFF_CANVAS_TOOLS.has(name)), ...DESIGN_PROJECT_TOOLS])];
  if (wanted.length === current.length && wanted.every((name) => current.includes(name))) return;
  await agentApi.agentToolsSet(sessionId, wanted);
}

export async function ensureProjectSession(
  canvas: DesignCanvas,
  model: ProjectModel | null,
): Promise<{ canvas: DesignCanvas; sessionId: string } | null> {
  if (canvas.agentSessionId) {
    const { sessions } = await agentApi.agentSessionsList();
    if (sessions.some((session) => session.id === canvas.agentSessionId)) {
      await enableDesignTools(canvas.agentSessionId);
      return { canvas, sessionId: canvas.agentSessionId };
    }
  }
  if (!model?.provider) return null;
  const { session } = await agentApi.agentSessionCreate({
    provider: model.provider,
    model: model.model || undefined,
    title: `Design · ${canvas.title}`,
  });
  await enableDesignTools(session.id);
  const { canvas: bound } = await api.designCanvasBind(canvas.id, session.id);
  return { canvas: bound, sessionId: session.id };
}

export async function discardUnusedSession(sessionId: string | undefined): Promise<void> {
  if (!sessionId) return;
  const { messages } = await agentApi.agentMessagesList(sessionId);
  if (messages.length === 0) await agentApi.agentSessionDelete(sessionId);
}

export async function startProject(
  prompt: string,
  model: ProjectModel,
  brief = '',
): Promise<{ canvas: DesignCanvas; sessionId: string }> {
  const created = (await api.designCanvasCreateEmpty()).canvas;
  const title = prompt.trim().split(/\s+/).slice(0, 8).join(' ').slice(0, 80) || created.title;
  const named = (await api.designCanvasSave({ ...created, title, prompt: prompt.trim(), boards: {}, order: [] }))
    .canvas;
  const linked = await ensureProjectSession(named, model);
  if (!linked) throw new Error('Configura un proveedor IA para empezar');
  await agentApi.agentMessageSend(linked.sessionId, prompt.trim() + brief, crypto.randomUUID());
  return linked;
}

export function boardDocument(title: string, fragment: string, width: number, height: number): string {
  const safeTitle = title.replace(/[<>&"]/g, '');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=${width}"><title>${safeTitle}</title><style>html,body{margin:0}body{width:${width}px;min-height:${height}px;background:#fff;color:#111;font:16px/1.4 system-ui,sans-serif}</style></head><body>${fragment.replace(/:host\b/g, ':root>body')}</body></html>`;
}

export function downloadText(filename: string, text: string, type = 'text/html'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
