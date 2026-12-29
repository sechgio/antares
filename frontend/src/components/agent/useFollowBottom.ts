import { useEffect, type RefObject } from 'react';

function browserLinkAnchor(list: HTMLElement) {
  let anchor: { link: Element; top: number; width: number; scroll: number } | null = null;
  const remember = (event: MouseEvent) => {
    const link = event.target instanceof Element && event.target.closest('[data-html-link]');
    anchor = link ? { link, top: link.getBoundingClientRect().top, width: list.clientWidth, scroll: list.scrollTop } : null;
  };
  const forgetOnScroll = () => {
    if (anchor && list.scrollTop !== anchor.scroll) anchor = null;
  };
  list.addEventListener('click', remember);
  list.addEventListener('scroll', forgetOnScroll);
  return {
    restore() {
      if (!anchor || anchor.width === list.clientWidth || !list.contains(anchor.link)) return;
      anchor.width = list.clientWidth;
      list.scrollTop += anchor.link.getBoundingClientRect().top - anchor.top;
      anchor.scroll = list.scrollTop;
    },
    disconnect() {
      list.removeEventListener('click', remember);
      list.removeEventListener('scroll', forgetOnScroll);
    },
  };
}

export function useFollowBottom(listRef: RefObject<HTMLDivElement | null>, atBottomRef: RefObject<boolean>) {
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const anchor = browserLinkAnchor(list);
    // @external(ResizeObserver) El aviso llega antes del repintado, a tiempo para evitar saltos al desplazar la lista.
    const follow = new ResizeObserver(() => {
      if (atBottomRef.current) list.scrollTo?.({ top: list.scrollHeight });
      else anchor.restore();
    });
    const watch = () => {
      follow.disconnect();
      for (const element of [list, ...list.children]) follow.observe(element);
    };
    watch();
    const children = new MutationObserver(watch);
    children.observe(list, { childList: true });
    return () => {
      anchor.disconnect();
      children.disconnect();
      follow.disconnect();
    };
  }, []);
}
