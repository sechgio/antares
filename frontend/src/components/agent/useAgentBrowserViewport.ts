import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { agentApi } from '../../api/agentApi';

const OVERLAY = '.app-dialog-overlay, [role="menu"], [role="dialog"], [role="listbox"], [role="alertdialog"]';

function viewportBounds(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  return {
    x: rect.left + element.clientLeft,
    y: rect.top + element.clientTop,
    width: element.clientWidth || rect.width,
    height: element.clientHeight || rect.height,
  };
}

function boundsMessage(bounds: ReturnType<typeof viewportBounds> | null, hidden: boolean) {
  return {
    key: (hidden ? 'hidden:' : '') + JSON.stringify(bounds),
    shown: !!bounds && !hidden,
    payload: hidden ? { bounds, hidden } : { bounds },
  };
}

export default function useAgentBrowserViewport({
  viewportRef,
  panelRef,
  open,
  setLayout,
}: {
  viewportRef: RefObject<HTMLDivElement | null>;
  panelRef: RefObject<HTMLDivElement | null>;
  open: boolean;
  setLayout: Dispatch<SetStateAction<{ width: number; available: number }>>;
}) {
  const [frozenPage, setFrozenPage] = useState<string | null>(null);
  const [pagePaused, setPagePaused] = useState(false);
  const [pageOnTop, setPageOnTop] = useState(false);
  const annotatingRef = useRef(false);
  const capturingRef = useRef(false);
  const frozenRef = useRef(false);
  const freezingRef = useRef(false);
  const coveredRef = useRef(false);
  const dockedRef = useRef(false);
  const mountedRef = useRef(false);
  const openRef = useRef(false);
  const boundsKeyRef = useRef('');
  const reportRef = useRef<() => void>(() => {});
  openRef.current = open;

  const releaseFrozen = useCallback(() => {
    frozenRef.current = false;
    setFrozenPage(null);
    setPagePaused(false);
  }, []);

  useEffect(() => {
    if (open) return;
    releaseFrozen();
    setPageOnTop(false);
  }, [open, releaseFrozen]);

  const dockViewport = useCallback(async () => {
    const element = viewportRef.current;
    if (!element) return false;
    const bounds = viewportBounds(element);
    if (!(bounds.width > 0 && bounds.height > 0)) return false;
    try {
      await agentApi.agentBrowser('bounds', { bounds });
      boundsKeyRef.current = JSON.stringify(bounds);
      dockedRef.current = true;
      setPageOnTop(true);
      return true;
    } catch {
      dockedRef.current = false;
      setPageOnTop(false);
      return false;
    }
  }, [viewportRef]);

  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (!element) return undefined;
    mountedRef.current = true;
    let frame = 0;
    const sendBounds = (bounds: ReturnType<typeof viewportBounds> | null, hidden?: boolean) => {
      const { key, shown, payload } = boundsMessage(bounds, hidden === true);
      if (key === boundsKeyRef.current) return null;
      boundsKeyRef.current = key;
      dockedRef.current = shown;
      // @external(Electron) La vista nativa WebContentsView se dibuja por encima del DOM.
      setPageOnTop((current) => current || shown);
      const request = agentApi.agentBrowser('bounds', payload);
      void request.then(
        () => {
          if (!shown && boundsKeyRef.current === key) setPageOnTop(false);
        },
        () => {
          dockedRef.current = false;
          boundsKeyRef.current = '';
          setPageOnTop(false);
        },
      );
      return request;
    };
    const clearFrozen = () => {
      frozenRef.current = false;
      setFrozenPage(null);
    };
    const hideUnderOverlay = () => sendBounds(viewportBounds(element), true);
    const freezePage = () => {
      if (freezingRef.current || frozenRef.current || capturingRef.current) return;
      freezingRef.current = true;
      void agentApi
        .agentBrowserCapture()
        .then((shot) => {
          freezingRef.current = false;
          if (!mountedRef.current || annotatingRef.current || capturingRef.current) return;
          if (!openRef.current) {
            sendBounds(null);
            return;
          }
          if (!coveredRef.current) {
            void sendBounds(viewportBounds(element));
            return;
          }
          frozenRef.current = true;
          setFrozenPage(`data:image/png;base64,${shot.png_base64}`);
          requestAnimationFrame(() => {
            if (mountedRef.current && coveredRef.current && !annotatingRef.current && !capturingRef.current)
              hideUnderOverlay();
          });
        })
        .catch(() => {
          freezingRef.current = false;
          if (!mountedRef.current || annotatingRef.current || capturingRef.current) return;
          if (!openRef.current) sendBounds(null);
          else if (coveredRef.current) hideUnderOverlay();
          else void sendBounds(viewportBounds(element));
        });
    };
    const report = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (capturingRef.current) return;
        const panel = panelRef.current;
        const conversation = panel?.parentElement?.querySelector(':scope > .agent-conversation');
        if (panel && conversation) {
          const width = panel.getBoundingClientRect().width;
          const available = width + conversation.getBoundingClientRect().width;
          setLayout((prev) => (prev.width === width && prev.available === available ? prev : { width, available }));
        }
        const rect = element.getBoundingClientRect();
        const measured = rect.width > 0 && rect.height > 0;
        const offscreen =
          measured &&
          (rect.right <= 0 || rect.bottom <= 0 || rect.left >= window.innerWidth || rect.top >= window.innerHeight);
        const covered = Array.from(document.querySelectorAll(OVERLAY)).some((overlay) => {
          const box = overlay.getBoundingClientRect();
          return (
            box.width > 0 &&
            box.height > 0 &&
            box.left < rect.right &&
            box.right > rect.left &&
            box.top < rect.bottom &&
            box.bottom > rect.top
          );
        });
        coveredRef.current = covered;
        if (document.hidden || offscreen || annotatingRef.current) {
          setPagePaused(false);
          sendBounds(null);
          return;
        }
        if (!covered) {
          setPagePaused(false);
          const request = sendBounds(viewportBounds(element));
          if (frozenRef.current) {
            const clear = () =>
              requestAnimationFrame(() => {
                if (!coveredRef.current && !annotatingRef.current) clearFrozen();
              });
            if (request) void request.then(clear).catch(() => console.warn('No se pudo actualizar el área del navegador.'));
            else clear();
          }
          return;
        }
        if (frozenRef.current || document.querySelector('.agent-panel-viewer')) {
          setPagePaused(false);
          hideUnderOverlay();
          return;
        }
        if (!openRef.current || !dockedRef.current) {
          setPagePaused(false);
          sendBounds(null);
          return;
        }
        setPagePaused(true);
        if (!freezingRef.current) freezePage();
      });
    };
    reportRef.current = report;
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    if (panelRef.current?.parentElement) observer.observe(panelRef.current.parentElement);
    const overlays = new MutationObserver(report);
    overlays.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', report);
    document.addEventListener('visibilitychange', report);
    return () => {
      mountedRef.current = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      overlays.disconnect();
      window.removeEventListener('resize', report);
      document.removeEventListener('visibilitychange', report);
      boundsKeyRef.current = 'null';
      dockedRef.current = false;
      freezingRef.current = false;
      frozenRef.current = false;
      void agentApi.agentBrowser('bounds', { bounds: null }).catch(() => console.warn('No se pudo retirar el navegador de la vista.'));
    };
  }, [panelRef, setLayout, viewportRef]);

  return {
    frozenPage,
    pagePaused,
    pageOnTop,
    annotatingRef,
    capturingRef,
    reportRef,
    dockViewport,
    releaseFrozen,
  };
}
