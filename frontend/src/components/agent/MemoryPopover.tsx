import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Brain } from 'lucide-react';
import { useAnchoredPopover, type PopoverPosition } from '../../hooks/useAnchoredPopover';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import Button from '../ui/Button';
import { WithHoverTooltip } from '../ui/HoverTooltip';

const PANEL_HEIGHT = 560;

export default function MemoryPopover({
  onOpen,
  children,
}: {
  onOpen: () => void;
  children: (close: () => void, activeTab: RefObject<HTMLButtonElement | null>) => ReactNode;
}) {
  const menu = useAnchoredPopover<HTMLButtonElement, HTMLDivElement>({
    align: 'start',
    estimatedWidth: 432,
    estimatedHeight: PANEL_HEIGHT,
    maxHeightCap: PANEL_HEIGHT,
    stopEscapePropagation: true,
  });
  const { isOpen, position, popupRef, close } = menu;
  const activeTab = useRef<HTMLButtonElement>(null);
  const [exitPosition, setExitPosition] = useState<PopoverPosition | null>(null);
  const placement = position ?? exitPosition;
  const visible = isOpen && Boolean(placement);
  const mounted = isOpen || Boolean(placement);
  useFocusTrap(popupRef, visible, activeTab);

  useLayoutEffect(() => {
    if (isOpen || !position) return;
    const transitions = popupRef.current?.getAnimations?.();
    if (!transitions?.length) return;
    setExitPosition(position);
    void Promise.allSettled(transitions.map((animation) => animation.finished)).then(() => {
      setExitPosition((current) => (current === position ? null : current));
    });
  }, [isOpen, position, popupRef]);

  const content = useMemo(() => (mounted ? children(close, activeTab) : null), [mounted, children, close]);
  const toggle = () => {
    if (!mounted) onOpen();
    menu.toggle();
  };

  return (
    <>
      <WithHoverTooltip label="Ver y editar recuerdos" placement="top">
        <Button
          ref={menu.triggerRef}
          variant="none"
          size="none"
          aria-label="Memoria del agente"
          aria-haspopup="dialog"
          aria-expanded={menu.isOpen}
          onClick={toggle}
          className="memory-trigger flex size-10 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] aria-expanded:bg-[var(--bg-input)] aria-expanded:text-[var(--text-primary)]"
        >
          <Brain size={18} aria-hidden="true" />
        </Button>
      </WithHoverTooltip>
      {mounted && (
        <div
          ref={popupRef}
          role="dialog"
          inert={!visible}
          aria-label="Memoria del agente"
          className="memory-panel custom-scrollbar fixed z-menu-raised flex flex-col overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-lg"
          style={{
            top: placement?.top ?? -9999,
            left: placement?.left ?? -9999,
            width: placement?.width ?? 432,
            height: PANEL_HEIGHT,
            maxHeight: placement?.maxHeight,
            visibility: placement ? 'visible' : 'hidden',
          }}
        >
          {content}
        </div>
      )}
    </>
  );
}
