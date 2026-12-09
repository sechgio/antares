import { startTransition, useCallback, useRef, useState } from 'react';
import { agentApi } from '../api/agentApi';
import { DEFAULT_TAB, type TabId } from '../navigation';

export function useAppNavigation() {
  const [activeTab, setActiveTab] = useState<TabId>(DEFAULT_TAB);
  const [canvasMounted, setCanvasMounted] = useState(false);
  const agentSessionsAtEntry = useRef<ReturnType<typeof agentApi.agentSessionsList> | undefined>(undefined);
  const getInitialAgentSessions = useCallback(() => agentSessionsAtEntry.current, []);

  const handleTabChange = useCallback((tab: TabId) => {
    if (tab !== 'agent') {
      agentSessionsAtEntry.current = undefined;
    } else if (!agentSessionsAtEntry.current) {
      agentSessionsAtEntry.current = agentApi.agentSessionsList(true);
      void agentSessionsAtEntry.current.catch(() => {});
    }
    startTransition(() => {
      if (tab === 'canvas') setCanvasMounted(true);
      setActiveTab(tab);
    });
  }, []);

  const returnToConversion = useCallback(() => {
    agentSessionsAtEntry.current = undefined;
    setActiveTab('convert');
  }, []);

  return { activeTab, canvasMounted, setCanvasMounted, getInitialAgentSessions, handleTabChange, returnToConversion };
}
