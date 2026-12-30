import { useCallback, useRef, useState } from 'react';

export function useHistoryNavigation() {
  const active = useRef<symbol | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyTarget, setHistoryTarget] = useState<number | null>(null);

  const resetHistory = useCallback(() => {
    active.current = null;
    setHistoryBusy(false);
    setHistoryTarget(null);
  }, []);

  function beginHistory() {
    const token = Symbol('history');
    active.current = token;
    setHistoryBusy(true);
    const isCurrent = () => active.current === token;
    return {
      isCurrent,
      finish() {
        if (!isCurrent()) return;
        active.current = null;
        setHistoryBusy(false);
      },
    };
  }

  return {
    historyBusy,
    historyTarget,
    setHistoryTarget,
    resetHistory,
    beginHistory,
    isLoading: () => active.current !== null,
  };
}
