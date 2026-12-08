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
