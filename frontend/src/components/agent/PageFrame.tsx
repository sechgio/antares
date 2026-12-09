import { useCallback, useEffect, useRef, type RefCallback } from 'react';
import { parsePageAdjustments, type PageAdjustments } from './panelSchemas';

export type { PageAdjustments };

const PAGE_HEIGHT = { initial: 360, min: 120, max: 20000 };
const PAGE_REVEAL_MS = 1500;
export const PAGE_INLINE_MAX = 640;
const PAGE_THEME = {
  '--page-text': '--text-primary',
  '--page-muted': '--text-secondary',
  '--page-line': '--border-subtle',
  '--page-field': '--bg-input',
  '--page-accent': '--accent-primary',
} as const;

function reveal(frame: HTMLIFrameElement) {
  frame.classList.remove('is-loading');
  frame.setAttribute('aria-busy', 'false');
}

function seatFrame(slot: HTMLElement, frame: HTMLIFrameElement) {
  if (frame.parentElement === slot) return;
  // Element.moveBefore keeps the iframe document (Chromium 133+). appendChild can discard it.
  const host = slot as HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void };
  if (frame.isConnected && slot.isConnected && typeof host.moveBefore === 'function') host.moveBefore(frame, null);
  else slot.appendChild(frame);
}

export function useAgentPageFrame(
  url: string,
  title: string,
  colorScheme: 'light' | 'dark',
  onHeight?: (height: number) => void,
  onAdjustments?: (values: PageAdjustments) => void,
): { clipSeat: RefCallback<HTMLDivElement>; viewerSeat: RefCallback<HTMLDivElement> } {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const measuredHeight = useRef<number | null>(null);
  const clipRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<HTMLDivElement | null>(null);
  const urlRef = useRef(url);
  const titleRef = useRef(title);
  const schemeRef = useRef(colorScheme);
  const onHeightRef = useRef(onHeight);
  const onAdjustmentsRef = useRef(onAdjustments);
  const api = useRef({ seat(_slot: HTMLDivElement | null) {}, sendTheme() {} });
  urlRef.current = url;
  titleRef.current = title;
  schemeRef.current = colorScheme;
  onHeightRef.current = onHeight;
  onAdjustmentsRef.current = onAdjustments;
  api.current.seat = (slot) => {
    if (!slot || !urlRef.current) return;
    let frame = frameRef.current;
    if (!frame) {
      frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.referrerPolicy = 'no-referrer';
      frame.className = 'is-loading';
      frame.setAttribute('aria-busy', 'true');
      frame.style.height = `${PAGE_HEIGHT.initial}px`;
      frame.style.colorScheme = schemeRef.current;
      frame.setAttribute('src', urlRef.current);
      const created = frame;
      created.addEventListener('load', () => {
        api.current.sendTheme();
        // A page that never reports its height would stay invisible as an empty box.
        window.setTimeout(() => reveal(created), PAGE_REVEAL_MS);
      });
      frameRef.current = frame;
    }
    frame.title = titleRef.current;
    seatFrame(slot, frame);
  };

  const drop = () => {
    frameRef.current?.remove();
    frameRef.current = null;
    measuredHeight.current = null;
  };
  // A new callback identity makes React pass null, and drop() reloads the page.
  // React 19 detaches the ref before removeChild, so viewerSeat(null) is the
  // moment moveBefore can return the iframe while the viewer is still connected.
  // The seat div must stay empty of React children or that commit deletes the iframe.
  const clipSeat = useCallback((node: HTMLDivElement | null) => {
    clipRef.current = node;
    if (node) {
      if (!viewerRef.current) api.current.seat(node);
      return;
    }
    if (!viewerRef.current) drop();
  }, []);
  const viewerSeat = useCallback((node: HTMLDivElement | null) => {
    viewerRef.current = node;
    if (node) api.current.seat(node);
    else if (clipRef.current) api.current.seat(clipRef.current);
    else drop();
  }, []);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !url || frame.getAttribute('src') === url) return;
    measuredHeight.current = null;
    frame.classList.add('is-loading');
    frame.setAttribute('aria-busy', 'true');
    frame.style.height = `${PAGE_HEIGHT.initial}px`;
    frame.setAttribute('src', url);
  }, [url]);

  api.current.sendTheme = () => {
    const frame = frameRef.current;
    if (!frame) return;
    frame.style.colorScheme = schemeRef.current;
    const tokens = getComputedStyle(document.documentElement);
    const vars = Object.fromEntries(
      Object.entries(PAGE_THEME).map(([name, token]) => [name, tokens.getPropertyValue(token).trim()]),
    );
    frame.contentWindow?.postMessage({ type: 'antares-page-theme', colorScheme: schemeRef.current, vars }, '*');
  };

  useEffect(() => api.current.sendTheme(), [colorScheme, url]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame?.contentWindow || event.source !== frame.contentWindow) return;
      if (event.data?.type === 'antares-design-adjustments' && onAdjustmentsRef.current) {
        const parsed = parsePageAdjustments(event.data.adjustments);
        if (parsed) onAdjustmentsRef.current(parsed);
      }
      if (event.data?.type !== 'antares-page-height') return;
      const next = Number(event.data.height);
      if (!Number.isFinite(next)) return;
      const clamped = Math.min(PAGE_HEIGHT.max, Math.max(PAGE_HEIGHT.min, Math.ceil(next)));
      if (measuredHeight.current === clamped) return;
      measuredHeight.current = clamped;
      frame.style.height = `${clamped}px`;
      reveal(frame);
      onHeightRef.current?.(clamped);
    };
    window.addEventListener('message', onMessage);
    const observer = new MutationObserver(() => api.current.sendTheme());
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    return () => {
      window.removeEventListener('message', onMessage);
      observer.disconnect();
    };
  }, []);

  useEffect(() => () => drop(), []);

  return { clipSeat, viewerSeat };
}
