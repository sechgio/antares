import { useCallback, useMemo, useState } from 'react';
import type { AgentMessage } from '../../api/agentApi';

type OptimisticMessage = { session: string; requestId: string; admitted: boolean; message: AgentMessage };

export function useOptimisticMessages(sessionId: string, storedMessages: AgentMessage[]) {
  const [optimistic, setOptimistic] = useState<OptimisticMessage[]>([]);
  const optimisticHere = useMemo(
    () => optimistic.filter((entry) => entry.session === sessionId).map((entry) => entry.message),
    [optimistic, sessionId],
  );
  const messages = useMemo(
    () => (optimisticHere.length ? [...storedMessages, ...optimisticHere] : storedMessages),
    [storedMessages, optimisticHere],
  );
  const showOptimistic = useCallback((session: string, requestId: string, content: string) => {
    setOptimistic((entries) => [
      ...entries.filter((entry) => entry.requestId !== requestId),
      { session, requestId, admitted: false, message: { role: 'user', content, ts: Date.now() } },
    ]);
  }, []);
  const admitOptimistic = useCallback((requestId: string) => {
    setOptimistic((entries) =>
      entries.map((entry) => (entry.requestId === requestId ? { ...entry, admitted: true } : entry)),
    );
  }, []);
  const dropOptimistic = useCallback((requestId: string, session?: string) => {
    setOptimistic((entries) =>
      entries.filter((entry) => entry.requestId !== requestId || (session !== undefined && entry.session !== session)),
    );
  }, []);

  const clearAdmitted = useCallback((id: string) => {
    setOptimistic((entries) =>
      entries.some((entry) => entry.session === id && entry.admitted)
        ? entries.filter((entry) => entry.session !== id || !entry.admitted)
        : entries,
    );
  }, []);
  return { messages, optimisticHere, showOptimistic, admitOptimistic, dropOptimistic, clearAdmitted };
}
