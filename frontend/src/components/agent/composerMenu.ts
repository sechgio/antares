import { useLayoutEffect, useMemo, useState, type MouseEvent } from 'react';
import {
  useAnchoredPopover,
  type PopoverPosition,
  type UseAnchoredPopoverOptions,
} from '../../hooks/useAnchoredPopover';

const COMPOSER_MENU_WIDTH = 280;
const PICKER_GAP = 6;
const WINDOW_EDGE = 8;
const MIN_LIST_HEIGHT = 120;
export const COMPOSER_PICKER = {
  direction: 'down',
  estimatedWidth: COMPOSER_MENU_WIDTH,
  minHeight: 0,
  maxHeightCap: 560,
} as const;

function pickerPosition(panel: DOMRect, trigger: DOMRect, popup: HTMLElement | null, cap: number): PopoverPosition {
  const width = trigger.width || COMPOSER_MENU_WIDTH;
  const bottom = panel.bottom || window.innerHeight - WINDOW_EDGE;
  const below = trigger.bottom + PICKER_GAP;
  const room = bottom - below;
  const height = popup?.offsetHeight ?? cap;
  if (room >= Math.min(height, MIN_LIST_HEIGHT)) {
    return { left: trigger.left, top: below, width, maxHeight: Math.min(room, cap) };
  }

  const right = panel.right + PICKER_GAP;
  const left = panel.left - PICKER_GAP - width;
  const side = right + width <= window.innerWidth - WINDOW_EDGE ? right : left >= WINDOW_EDGE ? left : null;
  const maxHeight = Math.min(cap, bottom - WINDOW_EDGE);
  return {
    left: side ?? trigger.left,
    top: Math.min(side === null ? below : trigger.top, bottom - Math.min(height, maxHeight)),
    width,
    maxHeight,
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
    toggle: (event: MouseEvent<HTMLButtonElement>) => (menu.isOpen ? menu.close() : open(event)),
    positioned: isOpen && !!menu.position,
    panelStyle: composerMenuStyle(menu.position),
    panelClassName: animate ? `${MENU_PANEL} agent-popover-in` : MENU_PANEL,
  };
}

function composerMenuStyle(position: PopoverPosition | null): React.CSSProperties {
  return {
    top: position?.top ?? -9999,
    left: position?.left ?? -9999,
    width: position?.width ?? COMPOSER_MENU_WIDTH,
    maxHeight: position?.maxHeight,
    visibility: position ? 'visible' : 'hidden',
  };
}

const MENU_PANEL =
  'fixed z-menu-raised rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 overscroll-contain';
export const MENU_ROW =
  'flex min-h-[1.875rem] w-full items-center gap-1 rounded-lg px-2 py-1 text-left text-sm hover:bg-[var(--bg-input)] focus-visible:bg-[var(--bg-input)]';
export const MENU_CHECK = 'ml-auto shrink-0 text-[var(--accent-blue)]';
