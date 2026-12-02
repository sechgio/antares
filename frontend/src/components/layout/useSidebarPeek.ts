import { useCallback, useEffect, useRef, useState } from 'react';

const PEEK_CLOSE_DELAY_MS = 180;
const PEEK_OPEN_DELAY_MS = 120;

export function useSidebarPeek(expanded: boolean, onOpen: (groupId: string) => void) {
  const [peeking, setPeeking] = useState(false);
  const peekTimer = useRef<number | undefined>(undefined);

  const cancelPeekTimer = useCallback(() => window.clearTimeout(peekTimer.current), []);
  const closePeek = useCallback(() => {
    cancelPeekTimer();
    setPeeking(false);
  }, [cancelPeekTimer]);
  const schedulePeekClose = useCallback(() => {
    cancelPeekTimer();
    peekTimer.current = window.setTimeout(() => setPeeking(false), PEEK_CLOSE_DELAY_MS);
  }, [cancelPeekTimer]);

  useEffect(() => cancelPeekTimer, [cancelPeekTimer]);
  useEffect(() => {
    if (!peeking) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePeek();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closePeek, peeking]);

  function peekGroup(groupId: string, immediate = false) {
    if (expanded) return;
    cancelPeekTimer();
    const open = () => {
      onOpen(groupId);
      setPeeking(true);
    };
    if (immediate || peeking) open();
    else peekTimer.current = window.setTimeout(open, PEEK_OPEN_DELAY_MS);
  }

  return { peeking, cancelPeekTimer, closePeek, schedulePeekClose, peekGroup };
}
