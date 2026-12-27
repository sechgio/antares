import { useEffect, type RefObject } from 'react';
import type { AgentMessage } from '../../api/agentApi';

const POLL_MS = 1500;
const WAITING_HANDOFF = new Set(['pending', 'delivering', 'needs_input', 'to_verify']);

export function transcriptHasPendingHandoff(messages: AgentMessage[]) {
  return messages.some(({ handoff }) => WAITING_HANDOFF.has(handoff?.status ?? ''));
}

export function useTranscriptPolling(
  sessionId: string,
  running: boolean,
  approvalCount: number,
  trackingDelegations: boolean,
  handoffPending: boolean,
  lastLiveUpdate: RefObject<number>,
  loadMessages: (sessionId: string) => Promise<void>,
) {
  useEffect(() => {
    if (!sessionId) return;
    const refresh = () => {
      if (!document.hidden) void loadMessages(sessionId);
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [sessionId, loadMessages]);

  useEffect(() => {
    if (!sessionId || !(running || approvalCount > 0 || trackingDelegations || handoffPending)) return;
    const timer = window.setInterval(() => {
      if (Date.now() - lastLiveUpdate.current >= POLL_MS) void loadMessages(sessionId);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [sessionId, running, approvalCount, trackingDelegations, handoffPending, lastLiveUpdate, loadMessages]);
}
