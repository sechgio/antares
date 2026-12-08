import {
  Children,
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';

type Placement = 'right' | 'bottom' | 'top' | 'left';

type TooltipBox = { width: number; height: number };
type ViewportBox = { width: number; height: number };
type TooltipPosition = {
  top: number;
  left: number;
  caretOffset: number;
  placement: Placement;
};

const GAP = 8;
const MARGIN = 8;
const CARET_INSET = 10;

const CARET_CLASS: Record<Placement, string> = {
  top: 'pointer-events-none absolute top-full h-0 w-0 border-[5px] border-transparent border-t-[var(--text-primary)]',
  bottom:
    'pointer-events-none absolute bottom-full h-0 w-0 border-[5px] border-transparent border-b-[var(--text-primary)]',
  left: 'pointer-events-none absolute left-full h-0 w-0 border-[5px] border-transparent border-l-[var(--text-primary)]',
  right:
    'pointer-events-none absolute right-full h-0 w-0 border-[5px] border-transparent border-r-[var(--text-primary)]',
};

const TOOLTIP_SURFACE =
  'pointer-events-none z-tooltip flex w-max max-w-[calc(100vw-16px)] items-center gap-2 rounded-md bg-[var(--text-primary)] px-2 py-[5px] text-xs font-medium leading-none text-[var(--bg-base)] shadow-md';

// Tailwind emite `relative` e `inline-flex` después de las variantes que los reemplazan.
const POSITION_CLASS = /(?:^|\s)(?:absolute|fixed|sticky|static)(?=\s|$)/;
const DISPLAY_CLASS = /(?:^|\s)(?:block|inline-block|inline|flex|grid|inline-grid|contents|hidden)(?=\s|$)/;

function triggerClass(className = ''): string {
  return cn(!POSITION_CLASS.test(className) && 'relative', !DISPLAY_CLASS.test(className) && 'inline-flex', className);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function computeTooltipPosition(
  trigger: Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left' | 'width' | 'height'>,
  tip: TooltipBox,
  placement: Placement,
  viewport: ViewportBox,
): TooltipPosition {
  const tw = Math.max(0, tip.width);
  const th = Math.max(0, tip.height);
  const vw = viewport.width;
  const vh = viewport.height;

  const fitsBottom = trigger.bottom + GAP + th <= vh - MARGIN;
  const fitsTop = trigger.top - GAP - th >= MARGIN;
  const fitsRight = trigger.right + GAP + tw <= vw - MARGIN;
  const fitsLeft = trigger.left - GAP - tw >= MARGIN;

  let resolved = placement;
  if (placement === 'bottom' && !fitsBottom && fitsTop) resolved = 'top';
  else if (placement === 'top' && !fitsTop && fitsBottom) resolved = 'bottom';
  else if (placement === 'right' && !fitsRight && fitsLeft) resolved = 'left';
  else if (placement === 'left' && !fitsLeft && fitsRight) resolved = 'right';

  let top = 0;
  let left = 0;
  switch (resolved) {
    case 'top':
      top = trigger.top - GAP - th;
      left = trigger.left + trigger.width / 2 - tw / 2;
      break;
    case 'bottom':
      top = trigger.bottom + GAP;
      left = trigger.left + trigger.width / 2 - tw / 2;
      break;
    case 'left':
      top = trigger.top + trigger.height / 2 - th / 2;
      left = trigger.left - GAP - tw;
      break;
    case 'right':
      top = trigger.top + trigger.height / 2 - th / 2;
      left = trigger.right + GAP;
      break;
  }

  const maxLeft = Math.max(MARGIN, vw - tw - MARGIN);
  const maxTop = Math.max(MARGIN, vh - th - MARGIN);
  left = clamp(left, MARGIN, maxLeft);
  top = clamp(top, MARGIN, maxTop);

  const alongStart = resolved === 'top' || resolved === 'bottom';
  const triggerCenter = alongStart
    ? trigger.left + trigger.width / 2
    : trigger.top + trigger.height / 2;
  const origin = alongStart ? left : top;
  const size = alongStart ? tw : th;
  const caretMax = Math.max(CARET_INSET, size - CARET_INSET);
  const caretOffset = size <= CARET_INSET * 2 ? size / 2 : clamp(triggerCenter - origin, CARET_INSET, caretMax);

  return { top, left, caretOffset, placement: resolved };
}

function hasTooltipLabel(label: ReactNode): boolean {
  if (label == null || label === false) return false;
  if (typeof label === 'string') return label.trim().length > 0;
  return true;
}

const OPEN_DELAY_MS = 400;
const WARM_WINDOW_MS = 300;
const POINTER_FOCUS_MS = 500;
let openCount = 0;
let warmUntil = 0;

// Al recorrer una toolbar, el siguiente tooltip aparece sin espera ni fundido.
function isWarm(): boolean {
  return openCount > 0 || Date.now() < warmUntil;
}

function useTooltipOpen(canShow: boolean) {
  const [state, setState] = useState({ open: false, instant: false });
  const timer = useRef<number | undefined>(undefined);
  const openRef = useRef(false);
  const pointerDownAt = useRef(-Infinity);

  const setOpen = useCallback((open: boolean, instant: boolean) => {
    if (open !== openRef.current) {
      openCount += open ? 1 : -1;
      if (!open) warmUntil = Date.now() + WARM_WINDOW_MS;
      openRef.current = open;
    }
    setState((prev) => (prev.open === open && prev.instant === instant ? prev : { open, instant }));
  }, []);

  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    setOpen(false, false);
  }, [setOpen]);

  const showOnHover = useCallback(() => {
    if (!canShow || openRef.current) return;
    window.clearTimeout(timer.current);
    if (isWarm()) {
      setOpen(true, true);
      return;
    }
    timer.current = window.setTimeout(() => setOpen(true, false), OPEN_DELAY_MS);
  }, [canShow, setOpen]);

  // El foco que provoca un clic no reabre el tooltip; el foco por teclado sí.
  const showOnFocus = useCallback(() => {
    if (!canShow || Date.now() - pointerDownAt.current < POINTER_FOCUS_MS) return;
    window.clearTimeout(timer.current);
    setOpen(true, isWarm());
  }, [canShow, setOpen]);

  const onPointerDown = useCallback(() => {
    pointerDownAt.current = Date.now();
    hide();
  }, [hide]);

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      if (openRef.current) {
        openCount -= 1;
        openRef.current = false;
      }
    },
    [],
  );

  return { open: state.open, instant: state.instant, showOnHover, showOnFocus, hide, onPointerDown };
}

function useTooltipPosition(
  active: boolean,
  placement: Placement,
  getTrigger: () => HTMLElement | null,
  tipRef: RefObject<HTMLDivElement | null>,
) {
  const [pos, setPos] = useState<TooltipPosition | null>(null);

  const update = useCallback(() => {
    const trigger = getTrigger();
    const tip = tipRef.current;
    if (!trigger || !tip) return;
    const next = computeTooltipPosition(
      trigger.getBoundingClientRect(),
      { width: tip.offsetWidth, height: tip.offsetHeight },
      placement,
      { width: window.innerWidth, height: window.innerHeight },
    );
    setPos((prev) =>
      prev &&
      prev.top === next.top &&
      prev.left === next.left &&
      prev.placement === next.placement &&
      prev.caretOffset === next.caretOffset
        ? prev
        : next,
    );
  }, [getTrigger, placement, tipRef]);

  useLayoutEffect(() => {
    if (!active) return;
    update();
    const tip = tipRef.current;
    const observer = tip && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    if (tip && observer) observer.observe(tip);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [active, update]);

  return {
    coords: pos ? { top: pos.top, left: pos.left } : null,
    resolvedPlacement: pos?.placement ?? placement,
    caretOffset: pos?.caretOffset ?? 0,
  };
}

function TooltipBubble({
  label,
  shortcut,
  placement,
  caretOffset,
  coords,
  visible,
  instant,
  tipRef,
}: {
  label: ReactNode;
  shortcut?: string;
  placement: Placement;
  caretOffset: number;
  coords: CSSProperties | null;
  visible: boolean;
  instant: boolean;
  tipRef: RefObject<HTMLDivElement | null>;
}) {
  const caretStyle: CSSProperties =
    placement === 'top' || placement === 'bottom'
      ? { left: caretOffset, transform: 'translateX(-50%)' }
      : { top: caretOffset, transform: 'translateY(-50%)' };

  return (
    <div
      ref={tipRef}
      role="tooltip"
      className={cn(
        'fixed',
        TOOLTIP_SURFACE,
        !instant && 'transition-opacity duration-100 ease-[var(--ease-out)] motion-reduce:transition-none',
        visible && coords ? 'opacity-100' : 'opacity-0',
      )}
      style={coords ?? { top: 0, left: 0 }}
    >
      <span className="min-w-0 break-words">{label}</span>
      {shortcut ? (
        <span className="shrink-0 font-normal opacity-70">
          {shortcut}
        </span>
      ) : null}
      <span aria-hidden className={CARET_CLASS[placement]} style={caretStyle} />
    </div>
  );
}

export function HoverTooltip({
  label,
  placement = 'right',
  shortcut,
}: {
  label: ReactNode;
  placement?: Placement;
  shortcut?: string;
}) {
  const markerRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const getTrigger = useCallback(() => markerRef.current?.parentElement ?? null, []);
  const canShow = hasTooltipLabel(label);
  const { open, instant, showOnHover, showOnFocus, hide, onPointerDown } = useTooltipOpen(canShow);
  const active = open && canShow;
  const { coords, resolvedPlacement, caretOffset } = useTooltipPosition(active, placement, getTrigger, tipRef);

  useLayoutEffect(() => {
    const parent = markerRef.current?.parentElement;
    if (!parent) return;
    parent.addEventListener('mouseenter', showOnHover);
    parent.addEventListener('mouseleave', hide);
    parent.addEventListener('focusin', showOnFocus);
    parent.addEventListener('focusout', hide);
    parent.addEventListener('pointerdown', onPointerDown);
    return () => {
      parent.removeEventListener('mouseenter', showOnHover);
      parent.removeEventListener('mouseleave', hide);
      parent.removeEventListener('focusin', showOnFocus);
      parent.removeEventListener('focusout', hide);
      parent.removeEventListener('pointerdown', onPointerDown);
    };
  }, [showOnHover, showOnFocus, hide, onPointerDown]);

  return (
    <>
      <span ref={markerRef} aria-hidden className="pointer-events-none absolute size-0" />
      {active
        ? createPortal(
            <TooltipBubble
              label={label}
              shortcut={shortcut}
              placement={resolvedPlacement}
              caretOffset={caretOffset}
              coords={coords}
              visible={open}
              instant={instant}
              tipRef={tipRef}
            />,
            document.body,
          )
        : null}
    </>
  );
}

export function WithHoverTooltip({
  label,
  shortcut,
  placement = 'bottom',
  className,
  style,
  children,
}: {
  label: ReactNode;
  shortcut?: string;
  placement?: Placement;
  className?: string;
  style?: CSSProperties;
  children: ReactElement;
}) {
  const triggerRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const getTrigger = useCallback(() => triggerRef.current, []);
  const canShow = hasTooltipLabel(label);
  const { open, instant, showOnHover, showOnFocus, hide, onPointerDown } = useTooltipOpen(canShow);
  const active = open && canShow;
  const { coords, resolvedPlacement, caretOffset } = useTooltipPosition(active, placement, getTrigger, tipRef);

  const child = Children.only(children);
  const cleaned = isValidElement(child)
    ? cloneElement(child as ReactElement<{ title?: string }>, { title: undefined })
    : child;

  return (
    <div
      ref={triggerRef}
      className={triggerClass(className)}
      style={style}
      onMouseEnter={showOnHover}
      onMouseLeave={hide}
      onFocus={showOnFocus}
      onBlur={hide}
      onPointerDown={onPointerDown}
    >
      {cleaned}
      {active
        ? createPortal(
            <TooltipBubble
              label={label}
              shortcut={shortcut}
              placement={resolvedPlacement}
              caretOffset={caretOffset}
              coords={coords}
              visible={open}
              instant={instant}
              tipRef={tipRef}
            />,
            document.body,
          )
        : null}
    </div>
  );
}
