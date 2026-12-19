import { startTransition, useCallback, useEffect, useRef, useState } from 'react';
import { agentApi } from '../api/agentApi';
import { DEFAULT_TAB, type TabId } from '../navigation';
import { AGENT_REVIEW_SOURCE_EVENT, reviewSourceFromEvent, type AgentReviewSource } from '../components/espacios/utils/agentReviewSource';

export function useAppNavigation(userId?: string) {
  const [activeTab, setActiveTab] = useState<TabId>(DEFAULT_TAB);
  const [canvasMounted, setCanvasMounted] = useState(false);
  const agentSessionsAtEntry = useRef<ReturnType<typeof agentApi.agentSessionsList> | undefined>(undefined);
  const reviewRequest = useRef<{ userId: string; source: AgentReviewSource } | undefined>(undefined);
  const getInitialAgentSessions = useCallback(() => agentSessionsAtEntry.current, []);

  const handleTabChange = useCallback((tab: TabId) => {
    if (tab !== 'agent') {
      agentSessionsAtEntry.current = undefined;
      reviewRequest.current = undefined;
    } else if (!agentSessionsAtEntry.current) {
      agentSessionsAtEntry.current = agentApi.agentSessionsList(true);
      void agentSessionsAtEntry.current.catch(() => {});
    }
    startTransition(() => {
      if (tab === 'canvas') setCanvasMounted(true);
      setActiveTab(tab);
    });
  }, []);

  const takeAgentReviewSource = useCallback(() => {
    const request = reviewRequest.current;
    reviewRequest.current = undefined;
    if (request?.userId === userId) return request?.source;
  }, [userId]);

  useEffect(() => {
    function openReviewSource(event: Event) {
      const source = reviewSourceFromEvent(event, userId);
      if (!source || !userId) return;
      reviewRequest.current = { userId, source };
      handleTabChange('agent');
    }
    window.addEventListener(AGENT_REVIEW_SOURCE_EVENT, openReviewSource);
    return () => window.removeEventListener(AGENT_REVIEW_SOURCE_EVENT, openReviewSource);
  }, [handleTabChange, userId]);

  const returnToConversion = useCallback(() => {
    agentSessionsAtEntry.current = undefined;
    setActiveTab('convert');
  }, []);

  return { activeTab, canvasMounted, setCanvasMounted, getInitialAgentSessions, takeAgentReviewSource, handleTabChange, returnToConversion };
}
