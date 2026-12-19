import { useCallback, useEffect, useRef } from 'react';
import type { TabId } from '../../navigation';

export function useSidebarPrefetch(load?: (tab: TabId) => void) {
  const timer = useRef<number | undefined>(undefined);
  const cancel = useCallback(() => window.clearTimeout(timer.current), []);
  useEffect(() => cancel, [cancel, load]);
  function schedule(tab: TabId) {
    cancel();
    timer.current = window.setTimeout(() => load?.(tab), 120);
  }
  function focus(tab: TabId) {
    cancel();
    load?.(tab);
  }
  return { schedule, focus, cancel };
}
