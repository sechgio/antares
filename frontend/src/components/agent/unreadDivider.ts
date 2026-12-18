import { useEffect, useLayoutEffect, useState } from 'react';
import type { useAgentTranscript } from './useAgentTranscript';
import type { TimelineTurn } from './AgentTimeline';
import { readProgress } from './readProgress';

const SEEN_KEY = 'antares.agent.seen';
const MAX_SESSIONS = 500;

export function lastSeenMessage(sessionId: string): number | undefined {
  const id = readProgress(SEEN_KEY)?.[sessionId];
  return typeof id === 'number' ? id : undefined;
}

export function markMessagesSeen(sessionId: string, id: number) {
  const seen = readProgress(SEEN_KEY) ?? {};
  if ((seen[sessionId] ?? -Infinity) >= id) return;
  delete seen[sessionId];
  seen[sessionId] = id;
  const sessions = Object.keys(seen);
  for (const stale of sessions.slice(0, Math.max(0, sessions.length - MAX_SESSIONS))) delete seen[stale];
  localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
}

function turnIds(turn: TimelineTurn): number[] {
  const messages = turn.role === 'user' ? [turn.message] : turn.messages;
  return messages.flatMap((message) => (typeof message.id === 'number' ? [message.id] : []));
}

export function newestMessageId(turns: TimelineTurn[]): number | undefined {
  for (let i = turns.length - 1; i >= 0; i--) {
    const ids = turnIds(turns[i]);
    if (ids.length) return Math.max(...ids);
  }
  return undefined;
}

export function firstUnreadMessage(turns: TimelineTurn[], seen: number | undefined): number | undefined {
  if (seen === undefined) return undefined;
  for (const turn of turns) {
    if (turn.role !== 'assistant') continue;
    const unread = turnIds(turn).find((id) => id > seen);
    if (unread !== undefined) return unread;
  }
  return undefined;
}

export function turnHolding(turns: TimelineTurn[], id: number | undefined): number {
  return id === undefined ? -1 : turns.findIndex((turn) => turnIds(turn).includes(id));
}

function initialDivider(sessionId: string, turns: TimelineTurn[]) {
  try {
    return { sessionId, unread: firstUnreadMessage(turns, lastSeenMessage(sessionId)), landed: false, failed: false };
  } catch {
    return { sessionId, unread: undefined, landed: false, failed: true };
  }
}

export function useUnreadDivider(
  sessionId: string,
  transcript: ReturnType<typeof useAgentTranscript>,
  firstShown: number,
) {
  const { atBottomRef, listRef, messagesSessionId, turns } = transcript;
  const loaded = messagesSessionId === sessionId;
  const [frozen, setFrozen] = useState<ReturnType<typeof initialDivider> | null>(null);
  const [failedWrite, setFailedWrite] = useState<string | null>(null);
  if (loaded && frozen?.sessionId !== sessionId) {
    setFrozen(initialDivider(sessionId, turns));
  }
  const current = frozen?.sessionId === sessionId ? frozen : null;
  const dividerTurn = turnHolding(turns, current?.unread);
  const newest = newestMessageId(turns);
  useEffect(() => {
    if (!loaded || newest === undefined) return;
    const mark = () => {
      if (document.visibilityState !== 'visible') return;
      try {
        markMessagesSeen(sessionId, newest);
        setFailedWrite(null);
      } catch {
        setFailedWrite(sessionId);
      }
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [loaded, newest, sessionId]);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!current || current.landed || dividerTurn < 0 || firstShown > 0 || !list) return;
    const divider = list.querySelector<HTMLElement>('[data-unread-divider]');
    if (!divider) return;
    const offset = divider.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (offset < 0) {
      atBottomRef.current = false;
      list.scrollTop += offset - 12;
    }
    setFrozen({ ...current, landed: true });
  }, [atBottomRef, current, dividerTurn, firstShown, listRef]);
  return { dividerTurn, progressFailed: current?.failed || failedWrite === sessionId };
}
