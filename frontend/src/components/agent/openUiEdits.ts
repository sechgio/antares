import type { AgentMessage } from '../../api/agentApi';
import { parseBlocks } from './markdownBlocks';
import { parseOpenUiDashboard, type Dashboard, type DashboardWidget } from './openUiDashboard';

type Editable = Exclude<Dashboard, { kind: 'dataset' }>;
type Edit = { title: string; revision: number; changes: Map<string, DashboardWidget> };
type Revision = { board: Editable; number: number };
const MAX_HISTORY = 120;

function parseEdit(source: string): Edit | null {
  if (source.length > 8_192) return null;
  const [header, ...lines] = source.trim().split(/\r?\n/u);
  const match = /^base\s*=\s*("(?:\\.|[^"\\])*")\s*,\s*revision\s*=\s*([1-9]\d{0,2})$/u.exec(header);
  if (!match || !lines.length || lines.length > 8) return null;
  let title: string;
  try {
    title = JSON.parse(match[1]) as string;
  } catch {
    return null;
  }
  const changes = new Map<string, DashboardWidget>();
  for (const line of lines) {
    const parts = /^\s*((?:screen_[1-4]_)?widget_[1-8])\s*=\s*(.+)$/u.exec(line);
    if (!parts || changes.has(parts[1])) return null;
    const result = parseOpenUiDashboard(`root = Dashboard("Validación", [${parts[2]}])`);
    if (result?.kind !== 'widgets' || result.widgets.length !== 1) return null;
    changes.set(parts[1], result.widgets[0]);
  }
  return { title, revision: Number(match[2]), changes };
}

function applyEdit(previous: Revision, edit: Edit): Revision | null {
  if (edit.revision !== previous.number || edit.title !== previous.board.title) return null;
  const remaining = new Map(edit.changes);
  const replace = (widgets: DashboardWidget[], prefix = '') =>
    widgets.map((widget, index) => {
      const key = `${prefix}widget_${index + 1}`;
      const replacement = remaining.get(key);
      remaining.delete(key);
      return replacement ?? widget;
    });
  const original = previous.board;
  const board: Editable =
    original.kind === 'widgets'
      ? { ...original, widgets: replace(original.widgets) }
      : {
          ...original,
          screens: original.screens.map((screen, index) => ({
            ...screen,
            widgets: replace(screen.widgets, `screen_${index + 1}_`),
          })),
        };
  return remaining.size ? null : { board, number: previous.number + 1 };
}

function visualBlocks(msg: AgentMessage) {
  if (msg.role !== 'assistant' || msg.partial || !msg.content?.includes('openui') || msg.content.length > 98_304)
    return [];
  const blocks = parseBlocks(msg.content).filter(
    (block) => block.kind === 'code' && (block.lang === 'openui' || block.lang === 'openui-edit') && !block.open,
  );
  if (blocks.some((block) => block.kind === 'code' && block.lang === 'openui-edit') && blocks.length !== 1) return [];
  return blocks;
}

function* precedingBlocks(history: readonly AgentMessage[], position: number) {
  for (const msg of history.slice(Math.max(0, position - MAX_HISTORY), position)) {
    for (const block of visualBlocks(msg)) if (block.kind === 'code') yield block;
  }
}

export function resolveOpenUiEdit(
  source: string,
  history: readonly AgentMessage[],
  currentId?: number,
): Revision | null {
  const edit = parseEdit(source);
  if (!edit || currentId === undefined) return null;
  const position = history.findIndex(({ id }) => id === currentId);
  if (
    position < 0 ||
    !visualBlocks(history[position]).some(
      (block) => block.kind === 'code' && block.lang === 'openui-edit' && block.text === source,
    )
  )
    return null;
  let previous: Revision | null = null;
  for (const block of precedingBlocks(history, position)) {
    if (block.lang === 'openui') {
      const original = parseOpenUiDashboard(block.text);
      if (!original || original.kind === 'dataset' || original.title !== edit.title) continue;
      // An ambiguous name must not silently target an unrelated program.
      if (previous) return null;
      previous = { board: original, number: 1 };
    } else if (block.lang === 'openui-edit' && previous) {
      const earlier = parseEdit(block.text);
      if (earlier) previous = applyEdit(previous, earlier) ?? previous;
    }
  }
  return previous && applyEdit(previous, edit);
}
