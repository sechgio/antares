import { useEffect, type RefObject } from 'react';

export function useFollowBottom(listRef: RefObject<HTMLDivElement | null>, atBottomRef: RefObject<boolean>) {
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    // ResizeObserver entrega antes del paint: desplazar aquí evita un frame con el final cortado.
    const follow = new ResizeObserver(() => {
      if (atBottomRef.current) list.scrollTo?.({ top: list.scrollHeight });
    });
    const watch = () => {
      follow.disconnect();
      for (const element of [list, ...list.children]) follow.observe(element);
    };
    watch();
    const children = new MutationObserver(watch);
    children.observe(list, { childList: true });
    return () => {
      children.disconnect();
      follow.disconnect();
    };
  }, []);
}
