import type { CanvasBoard, CanvasNote, DesignCanvas } from '@/api/designApi';
import { type CanvasIndex, freshName, indexFromCanvas, mergeCanvas, norm } from './canvasModel';
import { stepHistory, type UndoEntry } from './canvasHistory';
import { handleCanvasKey } from './canvasKeys';
import { canvasWheel, trackPointer, wireCanvasView } from './canvasView';
import { elementLabel, elementPath } from '../studio/elementRef';

import { BLANK_BOARD, EDITOR_STYLE, boardStem, el, fragmentFromFrame, frameDocument } from './canvasFrame';
import { renderPanel } from './canvasPanel';
import { CanvasPlayer } from './canvasPlayer';
import { CanvasActivity } from './canvasActivity';

interface Board {
  el: HTMLDivElement;
  label: HTMLDivElement;
  name: HTMLSpanElement;
  frame: HTMLIFrameElement;
  doc: Document | null;
  html: string;
}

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
const PLAY_ICON =
  '<svg viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true"><path d="M4.5 2.8v10.4L13 8z" fill="currentColor"/></svg>';
const NOTE_FILL: Record<string, string> = {
  yellow: '#fde68a',
  gray: '#d6d3d1',
  blue: '#bfdbfe',
  green: '#bbf7d0',
  pink: '#fbcfe8',
};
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
    let b = this.boards.get(name);
    if (!b) {
      const nameSpan = el('span');
      const go = el('button', {
        className: 'cv-go',
        title: 'Reproducir desde aquí',
        ariaLabel: `Reproducir desde ${boardStem(name)}`,
        innerHTML: PLAY_ICON,
      });
      go.addEventListener('pointerdown', (e) => e.stopPropagation());
      go.addEventListener('click', () => this.player.playFrom(name));
      const label = el('div', { className: 'cv-label' }, nameSpan, go);
      const frame = el('iframe', { className: 'cv-surface', title: `Artboard ${boardStem(name)}` });
      frame.setAttribute('sandbox', 'allow-same-origin');
      const board = el('div', { className: 'cv-board' }, label, frame);
      b = { el: board, label, name: nameSpan, frame, doc: null, html };
      this.world.append(board);
      this.boards.set(name, b);
      this.wireBoard(name, b);
    }
    b.html = html;
    b.doc = null;
    b.frame.srcdoc = frameDocument(html, EDITOR_STYLE);
    return b;
  }

  serialize(name: string): string {
    const b = this.boards.get(name);
    if (!b) return '';
    return b.doc?.body ? fragmentFromFrame(b.doc) : b.html;
  }

  layout(): void {
    for (const [name, b] of this.boards) {
      const f = this.index.boards[name];
      if (!f) {
        b.el.remove();
        this.boards.delete(name);
        continue;
      }
      Object.assign(b.el.style, { left: `${f.x}px`, top: `${f.y}px`, zIndex: String(this.index.order.indexOf(name)) });
      Object.assign(b.frame.style, { width: `${f.w}px`, height: `${f.h}px` });
      b.name.textContent = f.title || boardStem(name);
    }
    this.world.querySelectorAll('.cv-note').forEach((n) => n.remove());
    for (const [id, n] of Object.entries(this.index.notes)) this.world.append(this.noteElement(id, n));
    this.applyView();
  }

  /** Pan/zoom only: cheap enough to run on every pointer or wheel event. */
  applyView(): void {
    this.world.style.transform = `translate(${this.px}px,${this.py}px) scale(${this.zoom})`;
    this.world.style.setProperty('--z', String(this.zoom));
    this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
  }

  private noteElement(id: string, n: CanvasNote): HTMLDivElement {
    const title = n.kind === 'title1';
    const node = el('div', { className: `cv-note ${title ? 'cv-title1' : 'cv-sticky'}`, textContent: n.text });
    Object.assign(
      node.style,
      title
        ? { left: `${n.x}px`, top: `${n.y}px`, fontSize: '72px', fontWeight: '700', transform: `scale(${n.s || 1})` }
        : {
            left: `${n.x}px`,
            top: `${n.y}px`,
            width: `${n.w || 220}px`,
            fontSize: '14px',
            borderRadius: '2px',
            background: NOTE_FILL[n.fill || 'yellow'],
            transform: `scale(${n.s || 1})`,
          },
    );
    node.dataset.id = id;
    node.addEventListener('pointerdown', (e) => this.drag(e, n, () => this.select(null, null, id)));
    node.addEventListener('dblclick', () =>
      this.type(node, () =>
        this.change(() => {
          n.text = node.textContent ?? '';
        }),
      ),
    );
    return node;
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

  private wireBoard(name: string, b: Board): void {
    b.label.addEventListener('pointerdown', (e) => {
      const f = this.index.boards[name];
      if (f) this.drag(e, f, () => this.select(null, name));
    });
    b.frame.addEventListener('load', () => {
      const doc = b.frame.contentDocument;
      if (!doc) return;
      b.doc = doc;
      doc.addEventListener('click', (e) => {
        e.preventDefault();
        const target = e.target as HTMLElement | null;
        const inside = target && target !== doc.body && target !== doc.documentElement ? target : null;
        if (this.editing !== target) this.select(inside, name);
      });
      doc.addEventListener('dblclick', (e) => {
        const target = e.target as HTMLElement | null;
        if (!target || target === doc.body || target === doc.documentElement || target.tagName === 'IMG') return;
        this.record(this.historyEntry(name));
        this.type(target, () => this.touch());
      });
      doc.addEventListener('mouseover', (e) => {
        const target = e.target as Element | null;
        this.activity.hover(target && target !== doc.body && target !== doc.documentElement ? target : null);
      });
      doc.documentElement.addEventListener('mouseleave', () => this.activity.hover(null));
      doc.addEventListener('wheel', (e) => canvasWheel(this, e, b.frame), { passive: false });
      doc.addEventListener('keydown', (e) => this.onKey(e));
      doc.addEventListener('keyup', (e) => this.onKeyUp(e));
      if (this.selBoard === name) this.props();
      this.activity.apply(name);
    });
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

  fit(names: string[] = this.index.order): void {
    const fs: Array<{ x: number; y: number; w: number; h: number }> = names
      .map((n) => this.index.boards[n])
      .filter(Boolean);
    if (names === this.index.order) {
      for (const n of Object.values(this.index.notes)) {
        fs.push({
          x: n.x,
          y: n.y,
          w: (n.kind ? n.text.length * 40 : n.w || 220) * (n.s || 1),
          h: (n.kind ? 72 : 120) * (n.s || 1),
        });
      }
    }
    if (!fs.length) return this.layout();
    const x0 = Math.min(...fs.map((f) => f.x));
    const y0 = Math.min(...fs.map((f) => f.y)) - 30;
    const x1 = Math.max(...fs.map((f) => f.x + f.w));
    const y1 = Math.max(...fs.map((f) => f.y + f.h));
    const width = this.view.clientWidth || 800;
    const height = this.view.clientHeight || 600;
    this.zoom = Math.min(1, (width - 80) / (x1 - x0), (height - 80) / (y1 - y0));
    this.px = (width - (x1 - x0) * this.zoom) / 2 - x0 * this.zoom;
    this.py = (height - (y1 - y0) * this.zoom) / 2 - y0 * this.zoom;
    this.layout();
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
