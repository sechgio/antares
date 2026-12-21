import { useEffect } from 'react';

export function useCompactRailEscape(compact: boolean, expanded: boolean, close: () => void) {
  useEffect(() => {
    if (!expanded) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && compact) close();
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [compact, expanded, close]);
}

export function compactContentInert(compact: boolean, expanded: boolean) {
  return compact && expanded ? true : undefined;
}
