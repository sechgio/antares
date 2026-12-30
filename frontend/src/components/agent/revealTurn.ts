export function firstVisibleMessage(list: HTMLElement | null) {
  if (!list) return null;
  const top = list.getBoundingClientRect().top;
  return Array.from(list.querySelectorAll<HTMLElement>('[data-entry-ids]')).find(
    (row) => row.getBoundingClientRect().bottom > top,
  );
}

export function revealTurn(turn: HTMLElement | null | undefined) {
  if (!turn) return;
  turn.focus({ preventScroll: true });
  turn.animate?.(
    [
      { backgroundColor: 'color-mix(in srgb, var(--accent-primary) 10%, transparent)' },
      { backgroundColor: 'transparent' },
    ],
    { duration: 1400, easing: 'ease-out' },
  );
}
