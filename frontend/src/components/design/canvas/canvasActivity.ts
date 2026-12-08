import { FLASH_ATTR, HOVER_ATTR } from './canvasFrame';
import type { CanvasEditor } from './canvasEditor';

const FLASH_MS = 1_600;
const PENDING_MS = 8_000;
const RETRY_MS = 250;
const MIN_VISIBLE = 0.25;
const MARGIN = 40;
const MAX_LAYERS = 200;

export interface AgentActivity {
  revision?: number;
  board?: string;
  layers?: string[];
}

interface Pending {
  board: string;
  layers: string[];
  revision: number;
  until: number;
}

/** Hover outlines and the highlight of what the agent just changed, drawn inside each board's frame. */
export class CanvasActivity {
  private hovered: Element | null = null;
  private rows = new WeakMap<Element, HTMLElement>();
  private pending: Pending | null = null;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly ed: CanvasEditor) {}

  hover(node: Element | null): void {
    if (node === this.hovered) return;
    if (this.hovered) {
      this.hovered.removeAttribute(HOVER_ATTR);
      this.rows.get(this.hovered)?.classList.remove('is-hover');
    }
    this.hovered = node;
    if (!node) return;
    node.setAttribute(HOVER_ATTR, '');
    this.rows.get(node)?.classList.add('is-hover');
  }

  /** The layers panel registers its row for each element so a hover on the canvas lights the row too. */
  bindRow(node: Element, row: HTMLElement): void {
    this.rows.set(node, row);
    if (node === this.hovered) row.classList.add('is-hover');
  }

  get hoveredNode(): Element | null {
    return this.hovered?.isConnected ? this.hovered : null;
  }

  agent(activity: AgentActivity): void {
    const { board } = activity;
    if (!board) return;
    this.pending = {
      board,
      layers: (activity.layers ?? []).filter((id) => typeof id === 'string').slice(0, MAX_LAYERS),
      revision: activity.revision ?? 0,
      until: Date.now() + PENDING_MS,
    };
    this.later(() => this.apply(board), RETRY_MS);
  }

  /** Runs when a board's frame loads; an agent change reloads the frame it highlights. */
  apply(board: string): void {
    const pending = this.pending;
    if (!pending || pending.board !== board) return;
    if (Date.now() > pending.until) {
      this.pending = null;
      return;
    }
    const doc = this.ed.boards.get(board)?.doc;
    if (!doc || this.ed.revision < pending.revision) return this.later(() => this.apply(board), RETRY_MS);
    this.pending = null;
    if (!this.ed.index.boards[board]) return;
    this.reveal(board);
    const nodes = pending.layers
      .map((id) => doc.querySelector(`[data-id="${CSS.escape(id)}"]`))
      .filter((node): node is Element => node !== null);
    if (!nodes.length) return this.flashBoard(board);
    for (const node of nodes) node.setAttribute(FLASH_ATTR, '');
    this.later(() => nodes.forEach((node) => node.removeAttribute(FLASH_ATTR)), FLASH_MS);
  }

  dispose(): void {
    this.timers.forEach((timer) => clearTimeout(timer));
    this.timers.clear();
    this.pending = null;
    this.hover(null);
  }

  private flashBoard(board: string): void {
    const node = this.ed.boards.get(board)?.el;
    if (!node) return;
    node.classList.remove('cv-agent');
    void node.offsetWidth;
    node.classList.add('cv-agent');
    this.later(() => node.classList.remove('cv-agent'), FLASH_MS);
  }

  /** Brings a board mostly out of view back into it, never zooming in and never while the person types. */
  private reveal(board: string): void {
    const { ed } = this;
    const f = ed.index.boards[board];
    if (!f || ed.editing || ed.player.active) return;
    const vw = ed.view.clientWidth;
    const vh = ed.view.clientHeight;
    if (!vw || !vh) return;
    const left = ed.px + f.x * ed.zoom;
    const top = ed.py + f.y * ed.zoom;
    const w = f.w * ed.zoom;
    const h = f.h * ed.zoom;
    const seen =
      Math.max(0, Math.min(vw, left + w) - Math.max(0, left)) * Math.max(0, Math.min(vh, top + h) - Math.max(0, top));
    if (seen >= MIN_VISIBLE * w * h) return;
    const zoom = Math.min(ed.zoom, (vw - 2 * MARGIN) / f.w, (vh - 2 * MARGIN) / f.h);
    ed.zoom = Math.max(0.05, zoom);
    ed.px = vw / 2 - (f.x + f.w / 2) * ed.zoom;
    ed.py = vh / 2 - (f.y + f.h / 2) * ed.zoom;
    ed.applyView();
  }

  private later(fn: () => void, ms: number): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, ms);
    this.timers.add(timer);
  }
}
