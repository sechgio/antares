const COMPACT_RAIL = '(width < 640px)';

export function isCompactRail() {
  return window.matchMedia(COMPACT_RAIL).matches;
}

export function subscribeCompactRail(onChange: () => void) {
  const query = window.matchMedia(COMPACT_RAIL);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

export function placeRailPopover(
  trigger: DOMRect,
  popup: HTMLElement | null,
  preferredWidth: number,
  fallbackHeight: number,
) {
  const inset = 8;
  const width = Math.min(preferredWidth, window.innerWidth - 2 * inset);
  const compact = isCompactRail();
  const maxHeight = compact ? Math.max(80, window.innerHeight - trigger.bottom - 2 * inset) : undefined;
  const height = Math.min(popup?.offsetHeight ?? fallbackHeight, maxHeight ?? Number.POSITIVE_INFINITY);
  const preferredTop = compact ? trigger.bottom + inset : trigger.bottom - height;
  const preferredLeft = compact ? trigger.right - width : trigger.right + 12;
  return {
    top: Math.max(inset, Math.min(preferredTop, window.innerHeight - height - inset)),
    left: Math.max(inset, Math.min(preferredLeft, window.innerWidth - width - inset)),
    width,
    maxHeight,
  };
}
