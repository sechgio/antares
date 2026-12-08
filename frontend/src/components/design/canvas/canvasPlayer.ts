import { HINT_STYLE, boardStem, el, frameDocument } from './canvasFrame';
import type { CanvasEditor } from './canvasEditor';

const SWIPE_PX = 60;
const NEXT = /^(ArrowRight|ArrowDown|PageDown| )$/;
const PREV = /^(ArrowLeft|ArrowUp|PageUp)$/;

export function linkTarget(href: string | null | undefined): string | null {
  if (!href) return null;
  return href.replace(/^\.\//, '').split('#')[0] || null;
}

export class CanvasPlayer {
  cur: string | null = null;
  private trail: string[] = [];
  private shown: HTMLIFrameElement | null = null;
  private hintTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly stage: HTMLElement;
  private readonly title: HTMLElement;
  private readonly count: HTMLElement;
  private readonly back: HTMLButtonElement;
  private readonly prev: HTMLButtonElement;
  private readonly next: HTMLButtonElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly editor: CanvasEditor,
  ) {
    this.stage = root.querySelector('.cv-stage') as HTMLElement;
    this.title = root.querySelector('.cv-ptitle') as HTMLElement;
    this.count = root.querySelector('.cv-pcount') as HTMLElement;
    this.back = root.querySelector('[data-p="back"]') as HTMLButtonElement;
    this.prev = root.querySelector('[data-p="prev"]') as HTMLButtonElement;
    this.next = root.querySelector('[data-p="next"]') as HTMLButtonElement;
    (root.querySelector('[data-p="close"]') as HTMLButtonElement).onclick = () => this.stop();
    this.back.onclick = () => this.goBack();
    this.prev.onclick = () => this.step(-1);
    this.next.onclick = () => this.step(1);
    let x0: number | null = null;
    this.stage.addEventListener('pointerdown', (e) => {
      x0 = e.clientX;
    });
    this.stage.addEventListener('pointerup', (e) => {
      const dx = x0 == null ? 0 : e.clientX - x0;
      x0 = null;
      if (Math.abs(dx) > SWIPE_PX) this.step(dx < 0 ? 1 : -1);
    });
    addEventListener('resize', this.place);
  }

  dispose(): void {
    removeEventListener('resize', this.place);
  }

  get active(): boolean {
    return this.cur !== null;
  }

  playFrom(name: string): void {
    if (!this.editor.boards.has(name)) return;
    this.editor.editing?.blur();
    this.trail = [];
    this.cur = null;
    this.root.hidden = false;
    this.show(name);
  }

  stop(): void {
    this.cur = null;
    this.root.hidden = true;
    this.stage.replaceChildren();
    this.shown = null;
  }

  onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') this.stop();
    else if (e.key === 'Backspace') this.goBack();
    else if (NEXT.test(e.key)) this.step(1);
    else if (PREV.test(e.key)) this.step(-1);
    else return;
    e.preventDefault();
  }

  show(name: string, going: 'on' | 'back' = 'on'): void {
    const { index } = this.editor;
    const f = index.boards[name];
    if (!f) return;
    if (going === 'on' && this.cur && this.cur !== name) this.trail.push(this.cur);
    this.cur = name;
    const frame = el('iframe', { className: 'cv-frame', title: `Reproduciendo ${f.title || boardStem(name)}` });
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.srcdoc = frameDocument(this.editor.serialize(name), HINT_STYLE);
    frame.addEventListener('load', () => {
      const doc = frame.contentDocument;
      doc?.addEventListener('click', (e) => this.onFrameClick(e, doc));
      doc?.addEventListener('keydown', (e) => this.onKey(e));
    });
    this.stage.replaceChildren(frame);
    this.shown = frame;
    this.place();
    const i = index.order.indexOf(name);
    this.title.textContent = f.title || boardStem(name);
    this.count.textContent = `${i + 1} / ${index.order.length}`;
    this.back.disabled = !this.trail.length;
    this.prev.disabled = i <= 0;
    this.next.disabled = i >= index.order.length - 1;
  }

  private onFrameClick(e: MouseEvent, doc: Document): void {
    e.preventDefault();
    const anchor = (e.target as Element | null)?.closest?.('a');
    const href = anchor?.getAttribute('href');
    const to = linkTarget(href);
    if (to && this.editor.boards.has(to)) return this.show(to);
    if (href && /^https?:/.test(href)) {
      window.open(href, '_blank', 'noopener');
      return;
    }
    const html = doc.documentElement;
    html.classList.remove('cv-hint');
    void html.offsetWidth;
    html.classList.add('cv-hint');
    if (this.hintTimer) clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => html.classList.remove('cv-hint'), 700);
  }

  place = (): void => {
    if (!this.cur || !this.shown) return;
    const f = this.editor.index.boards[this.cur];
    if (!f) return;
    const pad = innerWidth <= 720 ? 0 : 32;
    const k = Math.min((this.stage.clientWidth - pad * 2) / f.w, (this.stage.clientHeight - pad * 2) / f.h) || 1;
    Object.assign(this.shown.style, {
      width: `${f.w}px`,
      height: `${f.h}px`,
      transform: `translate(-50%,-50%) scale(${k})`,
    });
  };

  goBack(): void {
    const previous = this.trail.pop();
    if (previous) this.show(previous, 'back');
  }

  step(d: number): void {
    const { order } = this.editor.index;
    const i = order.indexOf(this.cur ?? '');
    const to = order[Math.min(order.length - 1, Math.max(0, i + d))];
    if (d && to && to !== this.cur) this.show(to);
  }
}
