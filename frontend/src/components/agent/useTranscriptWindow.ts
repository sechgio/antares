import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { useAgentTranscript } from './useAgentTranscript';

const FIRST_PAINT_TURNS = 4;

export function useFirstShownTurn(
  sessionId: string,
  transcript: ReturnType<typeof useAgentTranscript>,
  showsContent: boolean,
) {
  const { earlier, historyTarget, listRef, turns } = transcript;
  const [completeSession, setCompleteSession] = useState('');
  const [firstPaint, setFirstPaint] = useState({ sessionId, turns: FIRST_PAINT_TURNS });
  const hasTurns = turns.length > 0;
  const paintTurns = firstPaint.sessionId === sessionId ? firstPaint.turns : FIRST_PAINT_TURNS;
  const showAll = earlier || historyTarget !== null || completeSession === sessionId;
  const firstShown = showAll ? 0 : Math.max(0, turns.length - paintTurns);
  useEffect(() => {
    if (!hasTurns || !showsContent) return;
    let finalFrame: number | undefined;
    const firstFrame = requestAnimationFrame(() => {
      finalFrame = requestAnimationFrame(() => startTransition(() => setCompleteSession(sessionId)));
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      if (finalFrame !== undefined) cancelAnimationFrame(finalFrame);
    };
  }, [sessionId, hasTurns, showsContent]);
  useLayoutEffect(() => {
    if (historyTarget !== null) setCompleteSession(sessionId);
    const list = listRef.current;
    if (showsContent && firstShown > 0 && list && list.clientHeight > 0 && list.scrollHeight <= list.clientHeight) {
      setFirstPaint({ sessionId, turns: paintTurns + FIRST_PAINT_TURNS });
    }
  }, [firstShown, historyTarget, listRef, paintTurns, sessionId, showsContent]);
  return firstShown;
}

const PREFETCH_OLDER_PX = 4000;

export function useAutoLoadOlder(transcript: ReturnType<typeof useAgentTranscript>, firstShown: number) {
  const { earlier, before, historyBusy, listRef, turns, visitHistory } = transcript;
  const cursor = earlier ? earlier.before : before;
  const failedCursor = useRef<number | null>(null);
  const latest = useRef({ cursor, historyBusy, firstShown, visitHistory });
  useLayoutEffect(() => {
    latest.current = { cursor, historyBusy, firstShown, visitHistory };
  });
  const maybeLoadOlder = useCallback(() => {
    const { cursor, historyBusy, firstShown, visitHistory } = latest.current;
    const list = listRef.current;
    if (!list || cursor === null || historyBusy || firstShown > 0 || cursor === failedCursor.current) return;
    if (list.scrollTop > PREFETCH_OLDER_PX) return;
    void visitHistory().then((ok) => {
      if (!ok) failedCursor.current = cursor;
    });
  }, [listRef]);
  useEffect(maybeLoadOlder, [maybeLoadOlder, cursor, historyBusy, firstShown, turns.length]);
  return maybeLoadOlder;
}
