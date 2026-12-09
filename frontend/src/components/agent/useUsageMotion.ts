import { useEffect, useRef } from 'react';
import { reducedMotion } from './UsageChart';

export function useUsageMotion(view: string, focus: string | null) {
  const body = useRef<HTMLDivElement>(null);
  const lastView = useRef<{ view: string; data: string } | null>(null);
  const data = `${view}|${focus}`;
  useEffect(() => {
    const root = body.current;
    const last = lastView.current;
    lastView.current = root ? { view, data } : null;
    if (!root || !last || last.data === data) return;
    const reduce = reducedMotion();
    const targets = root.querySelectorAll<HTMLElement>(last.view === view ? '[data-swap="data"]' : '[data-swap]');
    for (const target of targets) {
      target.animate?.(
        reduce
          ? [{ opacity: 0.4 }, { opacity: 1 }]
          : [
              { opacity: 0.4, filter: 'blur(2px)' },
              { opacity: 1, filter: 'blur(0)' },
            ],
        { duration: 200, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
      );
    }
  }, [view, data]);
  return body;
}
