import { useCallback, useEffect } from 'react';
import { useLiveRef } from '../../../hooks/useLiveRef';

export function useCanvasOpenRequest(onOpenDoc: (id: string) => void) {
  const openRef = useLiveRef(onOpenDoc);
  const open = useCallback(
    (id: string) => {
      void openRef.current(id);
    },
    [openRef],
  );

  useEffect(() => {
    const openRequested = () => {
      const id = sessionStorage.getItem('agent:open:canvas');
      if (!id) return;
      sessionStorage.removeItem('agent:open:canvas');
      open(id);
    };
    openRequested();
    window.addEventListener('agent:open-module', openRequested);
    return () => window.removeEventListener('agent:open-module', openRequested);
  }, [open]);

  return open;
}
