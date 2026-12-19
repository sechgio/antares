import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import AfterFirstPaint from './AfterFirstPaint';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('omite el trabajo pendiente hasta la primera pintura y responde a datos que llegan antes', () => {
  vi.useFakeTimers();
  const build = vi.fn(() => <button>Exportar</button>);
  const panel = (immediate: boolean) => (
    <AfterFirstPaint immediate={immediate} fallback={null}>
      {build}
    </AfterFirstPaint>
  );
  const { rerender } = render(panel(false));
  expect(build).not.toHaveBeenCalled();
  rerender(panel(true));
  const button = screen.getByRole('button', { name: 'Exportar' });
  act(() => {
    vi.runOnlyPendingTimers();
  });
  rerender(panel(false));
  expect(screen.getByRole('button', { name: 'Exportar' })).toBe(button);
});

it('al volver a una pestaña ya pintada muestra sus controles en el primer render', () => {
  const getEntriesByName = vi.fn(() => [{ name: 'first-contentful-paint' }]);
  vi.stubGlobal('performance', { getEntriesByName, now: () => 1 });
  render(
    <AfterFirstPaint fallback={null}>
      <button>Exportar</button>
    </AfterFirstPaint>,
  );
  expect(getEntriesByName).toHaveBeenCalledWith('first-contentful-paint', 'paint');
  expect(screen.getByRole('button', { name: 'Exportar' })).toBeEnabled();
});
