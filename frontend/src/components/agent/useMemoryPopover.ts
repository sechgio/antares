import { useLayoutEffect, useState } from 'react';
import { useAnchoredPopover, type PopoverPosition } from '../../hooks/useAnchoredPopover';

export const PANEL_HEIGHT = 560;

export function useMemoryPopover() {
  const menu = useAnchoredPopover<HTMLButtonElement, HTMLDivElement>({
    align: 'start',
    estimatedWidth: 432,
    estimatedHeight: PANEL_HEIGHT,
    maxHeightCap: PANEL_HEIGHT,
    stopEscapePropagation: true,
  });
  const { isOpen, position, popupRef, triggerRef } = menu;
  const [exitPosition, setExitPosition] = useState<PopoverPosition | null>(null);
  useLayoutEffect(() => {
    const panel = popupRef.current;
    if (!panel || !position) return;
    if (isOpen) {
      const trigger = triggerRef.current?.getBoundingClientRect();
      if (trigger) {
        const x = trigger.left + trigger.width / 2 - position.left;
        panel.style.transformOrigin = `${x}px ${position.top < trigger.top ? 'bottom' : 'top'}`;
      }
      return;
    }
    const transitions = panel.getAnimations?.();
    if (!transitions?.length) return;
    setExitPosition(position);
    void Promise.allSettled(transitions.map((animation) => animation.finished)).then(() => {
      setExitPosition((current) => (current === position ? null : current));
    });
  }, [isOpen, position, popupRef, triggerRef]);
  const displayed = position ?? exitPosition;
  return { ...menu, position: displayed, mounted: isOpen || Boolean(displayed) };
}
