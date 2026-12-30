import { useLayoutEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react';
import {
  useAnchoredPopover,
  type PopoverPosition,
  type UseAnchoredPopoverOptions,
} from '../../hooks/useAnchoredPopover';

const COMPOSER_MENU_WIDTH = 280;
const PICKER_GAP = 6;
const WINDOW_EDGE = 8;
const MIN_SIDE_WIDTH = 224;
const MIN_LIST_HEIGHT = 160;
export const COMPOSER_PICKER = {
  direction: 'down',
  estimatedWidth: COMPOSER_MENU_WIDTH,
  minHeight: 0,
  maxHeightCap: 560,
} as const;

type PickerPosition = PopoverPosition & { origin?: string; overlaps?: boolean };

function horizontalPosition(panel: DOMRect, trigger: DOMRect) {
  const edge = window.innerWidth - WINDOW_EDGE;
  const width = Math.min(trigger.width || COMPOSER_MENU_WIDTH, edge - WINDOW_EDGE);
  const minimum = Math.min(width, MIN_SIDE_WIDTH);
  const right = panel.right + PICKER_GAP;
  if (edge - right >= minimum) return { left: right, width: Math.min(width, edge - right), origin: 'left' };
  const leftWidth = Math.min(width, panel.left - PICKER_GAP - WINDOW_EDGE);
  if (leftWidth >= minimum) return { left: panel.left - PICKER_GAP - leftWidth, width: leftWidth, origin: 'right' };
  return { left: Math.max(WINDOW_EDGE, Math.min(trigger.left, edge - width)), width, origin: null };
}

function pickerPosition(panel: DOMRect, trigger: DOMRect, popup: HTMLElement | null, cap: number): PickerPosition {
  const { left, width, origin } = horizontalPosition(panel, trigger);
  const bottom = Math.min(panel.bottom || window.innerHeight, window.innerHeight - WINDOW_EDGE);
  const height = popup?.offsetHeight ?? cap;
  const above = trigger.top - PICKER_GAP;
  const limit = !origin && above - WINDOW_EDGE >= Math.min(height, MIN_LIST_HEIGHT) ? above : bottom;
  const maxHeight = Math.min(cap, limit - WINDOW_EDGE);
  const top = Math.max(WINDOW_EDGE, Math.min(trigger.top, limit - Math.min(height, maxHeight)));
  return {
    left,
    top,
    width,
    maxHeight,
    overlaps: !origin,
    origin: origin ? `${origin} ${trigger.top - top + trigger.height / 2}px` : 'bottom center',
  };
}

export function usePickerPopover(options: UseAnchoredPopoverOptions = COMPOSER_PICKER) {
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const positioner = useMemo<UseAnchoredPopoverOptions['positioner']>(() => {
    if (!panel) return undefined;
    const cap = options.maxHeightCap ?? COMPOSER_PICKER.maxHeightCap;
    return (trigger, popup) => pickerPosition(panel.getBoundingClientRect(), trigger, popup, cap);
  }, [panel, options.maxHeightCap]);
  const menu = useAnchoredPopover({ ...options, positioner });
  const { isOpen, popupRef, triggerRef, updatePosition } = menu;
  const [animate, setAnimate] = useState(false);
  const open = (event?: MouseEvent<HTMLButtonElement>) => {
    setPanel(triggerRef.current?.closest<HTMLElement>('.agent-composer-options') ?? null);
    setAnimate(!!event?.detail);
    menu.open();
  };
  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (!isOpen || !panel || !popup) return;
    const observer = new ResizeObserver(updatePosition);
    observer.observe(panel);
    observer.observe(popup);
    return () => observer.disconnect();
  }, [panel, isOpen, popupRef, updatePosition]);
  return {
    ...menu,
    open,
    dismissOnKey(event: KeyboardEvent<HTMLDivElement>) {
      const back = panel && event.key === 'ArrowLeft' && !(event.target instanceof HTMLInputElement);
      if (event.key !== 'Escape' && !back) return;
      event.preventDefault();
      event.stopPropagation();
      menu.close();
      triggerRef.current?.focus();
    },
    toggle: (event: MouseEvent<HTMLButtonElement>) => (menu.isOpen ? menu.close() : open(event)),
    positioned: isOpen && !!menu.position,
    panelStyle: composerMenuStyle(menu.position),
    panelClassName: animate ? `${MENU_PANEL} agent-popover-in` : MENU_PANEL,
  };
}

function composerMenuStyle(position: PickerPosition | null): React.CSSProperties {
  return {
    transformOrigin: position?.origin,
    boxShadow: position?.overlaps ? 'var(--shadow-md)' : undefined,
    top: position?.top ?? -9999,
    left: position?.left ?? -9999,
    width: position?.width ?? COMPOSER_MENU_WIDTH,
    maxHeight: position?.maxHeight,
    visibility: position ? 'visible' : 'hidden',
  };
}

const MENU_PANEL =
  'agent-composer-picker fixed z-menu-raised rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 overscroll-contain';
export const MENU_ROW =
  'flex min-h-[1.875rem] w-full items-center gap-1 rounded-lg px-2 py-1 text-left text-sm hover:bg-[var(--bg-input)] focus-visible:bg-[var(--bg-input)]';
export const MENU_CHECK = 'ml-auto shrink-0 text-[var(--accent-blue)]';
