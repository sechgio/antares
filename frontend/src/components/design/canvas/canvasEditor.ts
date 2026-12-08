import type { CanvasBoard, DesignCanvas } from '@/api/designApi';
import { type CanvasIndex, freshName, indexFromCanvas, mergeCanvas, norm } from './canvasModel';
import { stepHistory, type UndoEntry } from './canvasHistory';
import { handleCanvasKey } from './canvasKeys';
import { fitCanvasView, trackPointer, wireCanvasView } from './canvasView';
import { elementLabel, elementPath } from '../studio/elementRef';

import { BLANK_BOARD, fragmentFromFrame } from './canvasFrame';
import { renderPanel } from './canvasPanel';
import { CanvasPlayer } from './canvasPlayer';
import { CanvasActivity } from './canvasActivity';
import { layoutBoardsAndNotes, mountBoard, type Board } from './canvasBoardDom';

export interface CanvasEditorHost {
  save: (canvas: DesignCanvas, baseRevision?: number) => Promise<{ canvas: DesignCanvas; conflict?: boolean }>;
  status: (text: string) => void;
  confirmRemoveBoard: (name: string) => Promise<boolean>;
  ask?: (board: string, path: string, label: string, text: string) => Promise<void>;
  view?: (selection: { board: string; path: string; label: string } | null) => void;
}

const VIEW_DELAY_MS = 500;

function conflictNotice(copies: string[]): string {
  return `Guardado. El agente cambió los mismos artboards a la vez que tú; tu versión quedó debajo: ${copies.join(', ')}`;
}
const SAVE_DELAY_MS = 700;

export class CanvasEditor {
  readonly root: HTMLElement;
  readonly view: HTMLDivElement;
  readonly world: HTMLDivElement;
  readonly panel: HTMLElement;
  readonly pick: HTMLDivElement;
  readonly zoomLabel: HTMLSpanElement;
  readonly boards = new Map<string, Board>();
  index: CanvasIndex;
  sel: HTMLElement | null = null;
  selBoard: string | null = null;
  selNote: string | null = null;
  editing: HTMLElement | null = null;
  zoom = 1;
  spacePan = false;
  px = 60;
  py = 80;
  undo: UndoEntry[] = [];
  redo: UndoEntry[] = [];
  private meta: DesignCanvas;
  private base: DesignCanvas;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private viewTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private frameId = 0;
  private outlining = false;
  private disposed = false;
  readonly player: CanvasPlayer;
  readonly activity = new CanvasActivity(this);
  readonly layersOpened = new WeakSet<Element>();
  readonly layersClosed = new WeakSet<Element>();
  layersPanelOpen = true;
  readonly cleanups: Array<() => void> = [];

  constructor(
    root: HTMLElement,
    canvas: DesignCanvas,
    private readonly host: CanvasEditorHost,
  ) {
    this.root = root;
    this.meta = canvas;
    this.base = structuredClone(canvas);
    this.index = indexFromCanvas(canvas);
    this.view = root.querySelector('.cv-view') as HTMLDivElement;
    this.world = root.querySelector('.cv-world') as HTMLDivElement;
    this.panel = root.querySelector('.cv-panel') as HTMLElement;
    this.pick = root.querySelector('.cv-pick') as HTMLDivElement;
    this.zoomLabel = root.querySelector('.cv-zoom') as HTMLSpanElement;
    this.player = new CanvasPlayer(root.querySelector('.cv-player') as HTMLElement, this);
    for (const name of this.index.order) this.mount(name, canvas.boards[name]?.html || BLANK_BOARD);
    wireCanvasView(this);
    this.layout();
    this.fit();
    this.props();
    this.trackOutline();
    this.host.status('Guardado');
  }

  status(text: string): void {
    this.host.status(text);
  }

  get revision(): number {
    return this.meta.revision ?? 0;
  }

  dispose(): void {
    this.player.dispose();
    this.activity.dispose();
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    if (this.viewTimer) clearTimeout(this.viewTimer);
    this.host.view?.(null);
    this.cleanups.forEach((fn) => fn());
    const nodes = [...this.boards.values()].map((b) => b.el);
    nodes.forEach((node) => {
      node.style.display = 'none';
    });
    void (this.timer ? this.flush() : Promise.resolve()).finally(() => nodes.forEach((node) => node.remove()));
  }

  // ---- files <-> DOM

  mount(name: string, html: string): Board {
    return mountBoard(this, name, html);
  }

  serialize(name: string): string {
    const b = this.boards.get(name);
    if (!b) return '';
    return b.doc?.body ? fragmentFromFrame(b.doc) : b.html;
  }

  layout(): void {
    layoutBoardsAndNotes(this);
  }

  /** Pan/zoom only: cheap enough to run on every pointer or wheel event. */
  applyView(): void {
    this.world.style.transform = `translate(${this.px}px,${this.py}px) scale(${this.zoom})`;
    this.world.style.setProperty('--z', String(this.zoom));
    this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
  }

  // ---- saving

  historyEntry(name?: string): UndoEntry {
    return { index: norm(this.index), name, html: name ? this.serialize(name) : undefined };
  }

  change(fn: () => void, name?: string): void {
    this.record(this.historyEntry(name));
    fn();
    this.touch();
  }

  touch(): void {
    this.layout();
    this.props();
    this.dirty = true;
    this.host.status('Cambios sin guardar');
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), SAVE_DELAY_MS);
  }

  snapshot(): DesignCanvas {
    const boards: Record<string, CanvasBoard> = {};
    for (const name of this.index.order) {
      const geometry = this.index.boards[name];
      if (geometry) boards[name] = { ...geometry, html: this.serialize(name) };
    }
    return {
      ...this.meta,
      title: this.index.title,
      boards,
      order: [...this.index.order],
      notes: structuredClone(this.index.notes),
    };
  }

  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.dirty) return;
    this.dirty = false;
    if (!this.disposed) this.host.status('Guardando…');
    try {
      const copies: string[] = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const local = this.snapshot();
        const res = await this.host.save(local, this.base.revision);
        if (!res.conflict) {
          this.base = res.canvas;
          this.meta = { ...this.meta, revision: res.canvas.revision, updatedAt: res.canvas.updatedAt };
          if (!this.disposed && !this.dirty) this.host.status(copies.length ? conflictNotice(copies) : 'Guardado');
          return;
        }
        const merged = mergeCanvas(this.base, local, res.canvas);
        copies.push(
          ...Object.keys(merged.boards)
            .filter((name) => !local.boards[name] && !res.canvas.boards[name])
            .map((name) => merged.boards[name].title || name),
        );
        this.base = res.canvas;
        this.meta = { ...this.meta, revision: res.canvas.revision };
        if (!this.disposed) this.applyCanvas(merged);
      }
      throw new Error('el lienzo cambió mientras guardabas');
    } catch (err) {
      this.dirty = true;
      if (!this.disposed) this.host.status(`No guardado: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  applyCanvas(canvas: DesignCanvas): void {
    this.index = indexFromCanvas(canvas);
    for (const name of this.index.order) {
      const html = canvas.boards[name]?.html ?? BLANK_BOARD;
      if (this.boards.has(name) && this.serialize(name) === html) continue;
      this.mount(name, html);
      if (this.sel && this.selBoard === name) this.select(null, name);
    }
    if (this.selBoard && !this.index.boards[this.selBoard]) this.select(null);
    if (this.selNote && !this.index.notes[this.selNote]) this.select(null);
    this.layout();
    this.props();
  }

  reload(server: DesignCanvas): void {
    if (this.disposed || server.revision === this.base.revision) return;
    if (this.dirty || this.timer) {
      void this.flush();
      return;
    }
    this.base = structuredClone(server);
    this.meta = { ...this.meta, revision: server.revision, updatedAt: server.updatedAt, title: server.title };
    this.applyCanvas(server);
    this.host.status('Actualizado por el agente');
  }

  record(entry: UndoEntry): void {
    this.undo.push(entry);
    this.redo.length = 0;
  }

  undoLast(): void {
    stepHistory(this, this.undo, this.redo);
  }

  redoLast(): void {
    stepHistory(this, this.redo, this.undo);
  }

  // ---- selection and editing

  select(target: HTMLElement | null, name?: string | null, note?: string | null): void {
    if (this.editing) this.editing.blur();
    this.sel = target;
    this.selBoard = name || null;
    this.selNote = note || null;
    this.props();
    this.trackOutline();
    this.reportView();
  }

  private reportView(): void {
    const { host } = this;
    if (!host.view) return;
    if (this.viewTimer) clearTimeout(this.viewTimer);
    this.viewTimer = setTimeout(() => {
      const { sel, selBoard } = this;
      host.view?.(
        selBoard ? { board: selBoard, path: sel ? elementPath(sel) : '', label: sel ? elementLabel(sel) : '' } : null,
      );
    }, VIEW_DELAY_MS);
  }

  type(target: HTMLElement, done: () => void): void {
    this.editing = target;
    target.setAttribute('contenteditable', 'plaintext-only');
    target.focus();
    const finish = () => {
      target.removeEventListener('blur', finish);
      target.removeAttribute('contenteditable');
      this.editing = null;
      done();
    };
    target.addEventListener('blur', finish);
  }

  editText(): void {
    const { sel, selBoard } = this;
    if (!sel || !selBoard || sel.tagName === 'IMG') return;
    this.record(this.historyEntry(selBoard));
    this.type(sel, () => this.touch());
  }

  drag(e: PointerEvent, pos: { x: number; y: number }, onClick: () => void): void {
    if (e.button || this.editing || this.spacePan) return;
    e.stopPropagation();
    e.preventDefault();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const ox = pos.x;
    const oy = pos.y;
    let moved = false;
    trackPointer(
      this,
      e,
      (m) => {
        if (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 4) return;
        if (!moved) this.record(this.historyEntry());
        moved = true;
        pos.x = Math.round(ox + (m.clientX - x0) / this.zoom);
        pos.y = Math.round(oy + (m.clientY - y0) / this.zoom);
        this.layout();
      },
      () => {
        if (moved) this.touch();
        else onClick();
      },
    );
  }

  addBoard(): void {
    const right = Math.max(0, ...Object.values(this.index.boards).map((f) => f.x + f.w + 80));
    const name = freshName(this.index, 'Board');
    const like = this.index.boards[this.selBoard || this.index.order[this.index.order.length - 1] || ''] || {
      w: 640,
      h: 400,
    };
    this.change(() => {
      this.index.boards[name] = { x: right, y: 0, w: like.w, h: like.h };
      this.index.order.push(name);
      this.mount(name, BLANK_BOARD);
    });
    this.select(null, name);
    this.fit([name]);
  }

  addNote(): void {
    const id = `n${Date.now().toString(36)}`;
    this.change(() => {
      this.index.notes[id] = {
        x: Math.round((80 - this.px) / this.zoom),
        y: Math.round((80 - this.py) / this.zoom),
        w: 220,
        s: Math.max(1, +(1.25 / this.zoom).toFixed(1)),
        text: 'Nota',
        fill: 'yellow',
      };
    });
    this.select(null, null, id);
  }

  insert(html: string): void {
    const b = this.selBoard ? this.boards.get(this.selBoard) : null;
    if (!b?.doc || !this.selBoard) return this.host.status('Selecciona antes un artboard o un elemento');
    const doc = b.doc;
    const leaf = ['IMG', 'P', 'H1', 'H2', 'H3', 'SPAN', 'A', 'BUTTON'];
    const into = this.sel && !leaf.includes(this.sel.tagName) ? this.sel : (this.sel?.parentElement ?? doc.body);
    this.change(() => {
      const t = doc.createElement('template');
      t.innerHTML = html;
      const node = t.content.firstElementChild as HTMLElement | null;
      if (!node) return;
      into.append(node);
      this.sel = node;
    }, this.selBoard);
  }

  del(): void {
    const { sel, selBoard, selNote } = this;
    if (sel && selBoard) {
      this.change(() => {
        const next = sel.parentElement;
        sel.remove();
        this.sel = next && next.tagName !== 'BODY' ? next : null;
      }, selBoard);
    } else if (selBoard) {
      void this.host.confirmRemoveBoard(selBoard).then((ok) => {
        if (ok) this.removeBoard(selBoard);
      });
    } else if (selNote) {
      this.change(() => {
        delete this.index.notes[selNote];
      });
      this.select(null);
    }
  }

  get canAsk(): boolean {
    return Boolean(this.host.ask);
  }

  async askAgent(text: string): Promise<void> {
    const { sel, selBoard } = this;
    if (!sel || !selBoard || !this.host.ask) return;
    await this.flush();
    await this.host.ask(selBoard, elementPath(sel), elementLabel(sel), text);
  }

  removeBoard(name: string): void {
    if (!this.index.boards[name]) return;
    if (this.selBoard === name) this.select(null);
    this.change(() => {
      delete this.index.boards[name];
      this.index.order = this.index.order.filter((o) => o !== name);
    }, name);
  }

  focusBoard(name: string): void {
    if (!this.index.boards[name]) return;
    this.select(null, name);
    this.fit([name]);
  }

  props(): void {
    renderPanel(this);
  }

  // ---- view: pan, zoom, keys

  fit(names = this.index.order): void {
    fitCanvasView(this, names);
  }

  zoomBy(k: number, cx = this.view.clientWidth / 2, cy = this.view.clientHeight / 2): void {
    const z = Math.min(4, Math.max(0.05, this.zoom * k));
    this.px = cx - (cx - this.px) * (z / this.zoom);
    this.py = cy - (cy - this.py) * (z / this.zoom);
    this.zoom = z;
    this.applyView();
  }

  zoomTo(z: number): void {
    this.zoomBy(z / this.zoom);
  }

  setSpacePan(on: boolean): void {
    this.spacePan = on;
    this.view.classList.toggle('cv-space', on);
  }

  onKey(e: KeyboardEvent): void {
    handleCanvasKey(this, e);
  }

  onKeyUp(e: KeyboardEvent): void {
    if (e.code === 'Space') this.setSpacePan(false);
  }

  private trackOutline(): void {
    if (this.outlining || this.disposed) return;
    this.outlining = true;
    this.outline();
  }

  private outline = (): void => {
    if (this.disposed) return;
    if (!this.selBoard && !this.selNote) {
      this.pick.hidden = true;
      this.outlining = false;
      return;
    }
    const b = this.selBoard ? this.boards.get(this.selBoard) : null;
    const noteEl = this.selNote ? this.world.querySelector<HTMLElement>(`[data-id="${this.selNote}"]`) : null;
    const v = this.view.getBoundingClientRect();
    let box: { left: number; top: number; width: number; height: number } | null = null;
    if (this.sel?.isConnected && b) {
      const f = b.frame.getBoundingClientRect();
      const r = this.sel.getBoundingClientRect();
      box = {
        left: f.left + r.left * this.zoom,
        top: f.top + r.top * this.zoom,
        width: r.width * this.zoom,
        height: r.height * this.zoom,
      };
    } else {
      const target = b?.frame ?? noteEl;
      if (target) box = target.getBoundingClientRect();
    }
    this.pick.hidden = !box;
    if (box)
      Object.assign(this.pick.style, {
        left: `${box.left - v.left}px`,
        top: `${box.top - v.top}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
      });
    this.frameId = requestAnimationFrame(this.outline);
  };
}
