import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useGuardedSubmit } from '../hooks/useGuardedSubmit';

it('protege el mismo guardado al reabrir el formulario y permite guardar otros registros', async () => {
  let finish!: () => void;
  const save = vi
    .fn()
    .mockResolvedValue(undefined)
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
  const { result, rerender } = renderHook(() => useGuardedSubmit((id: string) => id, save));
  const first = result.current('a');
  rerender();
  await expect(result.current('a')).rejects.toThrow('en curso');
  await result.current('b');
  expect(save).toHaveBeenCalledTimes(2);
  finish();
  await first;
  await result.current('a');
  expect(save).toHaveBeenCalledTimes(3);
});

it('permite reintentar un guardado que falló', async () => {
  const save = vi.fn().mockRejectedValueOnce(new Error('Sin conexión')).mockResolvedValue(undefined);
  const { result } = renderHook(() => useGuardedSubmit((name: string) => name, save));
  await expect(result.current('Proyecto')).rejects.toThrow('Sin conexión');
  await result.current('Proyecto');
  expect(save).toHaveBeenCalledTimes(2);
});
