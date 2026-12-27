import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentMessage, AgentMessageStatus } from '../../api/agentApi';

type OptimisticMessage = { session: string; requestId: string; receipt?: AgentMessageStatus; message: AgentMessage };
type TurnTiming = {
  session: string;
  requestId: string;
  start: number;
  ts: number;
  userTs?: number;
  entryId?: number;
  text: boolean;
  tool: boolean;
};

function measureCommit(name: string, start: number) {
  performance.clearMeasures?.(name);
  performance.measure?.(name, { start });
}

function observeReply(turn: TurnTiming, messages: AgentMessage[]) {
  let index = messages.length - 1;
  while (index >= 0 && (messages[index].role !== 'user' || messages[index].received)) index--;
  if (turn.entryId !== undefined && messages[index]?.id !== turn.entryId) return;
  if (index < 0 || (turn.entryId === undefined && messages[index].ts < turn.ts)) return;
  turn.userTs ??= messages[index].ts;
  if (turn.userTs !== messages[index].ts) return;
  for (let i = index + 1; i < messages.length; i++) {
    const message = messages[i];
    if (message.role !== 'assistant' || message.notice) continue;
    if (!turn.tool && message.tool_calls?.length) {
      measureCommit('agent.first-tool-commit', turn.start);
      turn.tool = true;
    }
    if (!turn.text && message.content.trim()) {
      measureCommit('agent.first-text-commit', turn.start);
      turn.text = true;
    }
  }
}

export function useOptimisticMessages(sessionId: string, storedMessages: AgentMessage[]) {
  const [optimistic, setOptimistic] = useState<OptimisticMessage[]>([]);
  const timing = useRef<TurnTiming | null>(null);
  useEffect(() => {
    const turn = timing.current;
    if (!turn) return;
    if (turn.session !== sessionId) {
      timing.current = null;
      return;
    }
    observeReply(turn, storedMessages);
    if (turn.tool && turn.text) timing.current = null;
  }, [sessionId, storedMessages]);
  const optimisticHere = useMemo(
    () => optimistic.filter(({ session, receipt }) => session === sessionId && !hasEcho(storedMessages, receipt))
      .map((entry) => entry.message),
    [optimistic, sessionId, storedMessages],
  );
  const messages = useMemo(
    () => (optimisticHere.length ? [...storedMessages, ...optimisticHere] : storedMessages),
    [storedMessages, optimisticHere],
  );
  const showOptimistic = useCallback((session: string, requestId: string, content: string) => {
    const ts = Date.now();
    if (session) timing.current = { session, requestId, ts, start: performance.now(), text: false, tool: false };
    setOptimistic((entries) => [
      ...entries.filter((entry) => entry.requestId !== requestId),
      { session, requestId, message: { role: 'user', content, ts } },
    ]);
  }, []);
  const admitOptimistic = useCallback((requestId: string, status?: AgentMessageStatus) => {
    const turn = timing.current;
    if (turn?.requestId === requestId) {
      turn.entryId = status?.entry_id;
      measureCommit('agent.send-ack', turn.start);
    }
    setOptimistic((entries) =>
      entries.map((entry) => (entry.requestId === requestId ? { ...entry, receipt: status ?? { status: 'placed' } } : entry)),
    );
  }, []);
  const dropOptimistic = useCallback((requestId: string, session?: string) => {
    const turn = timing.current;
    if (turn?.requestId === requestId && (session === undefined || turn.session === session)) timing.current = null;
    setOptimistic((entries) =>
      entries.filter((entry) => entry.requestId !== requestId || (session !== undefined && entry.session !== session)),
    );
  }, []);

  const clearAdmitted = useCallback((id: string, snapshot: AgentMessage[], running: boolean) => {
    setOptimistic((entries) => {
      const remaining = entries.filter(({ session, receipt }) =>
        session !== id || !receipt || (running && receipt.entry_id !== undefined && !hasEcho(snapshot, receipt)),
      );
      return remaining.length === entries.length ? entries : remaining;
    });
  }, []);
  return { messages, optimisticHere, showOptimistic, admitOptimistic, dropOptimistic, clearAdmitted };
}

function hasEcho(messages: AgentMessage[], receipt: AgentMessageStatus | undefined) {
  if (receipt?.entry_id === undefined && receipt?.submission_id === undefined) return false;
  return messages.some((message) => message.role === 'user' && (
    (receipt.entry_id !== undefined && message.id === receipt.entry_id) ||
    (receipt.submission_id !== undefined && message.submission_id === receipt.submission_id)
  ));
}
