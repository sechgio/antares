import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { _invoke, AntaresAPIError } from './core';

const invoke = vi.fn();
const pressure = new AntaresAPIError('Memoria baja', -32003, 'MEMORY_PRESSURE', { retry_after_ms: 2000 });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(window.electronAPI!, 'invoke').mockImplementation(invoke);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('recupera una ráfaga en grupos pequeños sin bloquear solicitudes nuevas', async () => {
  const release: Array<() => void> = [];
  invoke.mockRejectedValue(pressure);
  const calls = Array.from({ length: 24 }, () => _invoke('version'));
  await vi.advanceTimersByTimeAsync(1999);
  expect(invoke).toHaveBeenCalledTimes(24);
  invoke.mockImplementation(() => new Promise((resolve) => release.push(() => resolve('ok'))));
  await vi.advanceTimersByTimeAsync(1);
  expect(release).toHaveLength(2);
  invoke.mockResolvedValueOnce('nuevo');
  await expect(_invoke('formats')).resolves.toBe('nuevo');
  for (let i = 0; i < calls.length; i++) {
    expect(release.length).toBeLessThanOrEqual(2);
    release.shift()!();
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(await Promise.all(calls)).toEqual(Array(24).fill('ok'));
  expect(invoke).toHaveBeenCalledTimes(49);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  ['theme_save', pressure],
  ['version', new AntaresAPIError('No repetir', -32005, 'CAPACITY_EXCEEDED', { retryable: false })],
  ['version', new AntaresAPIError('Espera larga', -32003, 'MEMORY_PRESSURE', { retry_after_ms: 12000 })],
] as const)('propaga %s sin repetir la operación cuando no procede', async (method, error) => {
  invoke.mockRejectedValue(error);
  const result = expect(_invoke(method)).rejects.toBe(error);
  await vi.runAllTimersAsync();
  await result;
  expect(invoke).toHaveBeenCalledTimes(1);
});

it('respeta los plazos distintos y libera el cupo después de un segundo rechazo', async () => {
  const busy = new AntaresAPIError('Ocupado', -32005, 'CAPACITY_EXCEEDED', { retry_after_ms: 100 });
  invoke
    .mockRejectedValueOnce(pressure)
    .mockRejectedValueOnce(busy)
    .mockRejectedValueOnce(busy)
    .mockResolvedValue('ok');
  const slow = _invoke('version');
  const fast = expect(_invoke('formats')).rejects.toBe(busy);
  await vi.advanceTimersByTimeAsync(100);
  await fast;
  expect(invoke.mock.calls.map(([method]) => method)).toEqual(['version', 'formats', 'formats']);
  await vi.advanceTimersByTimeAsync(1900);
  await expect(slow).resolves.toBe('ok');
  expect(invoke).toHaveBeenCalledTimes(4);
});

it('acota la cola y devuelve el error original si el reintento caduca antes de salir', async () => {
  invoke.mockRejectedValue(pressure);
  const calls = Array.from({ length: 65 }, () => _invoke('version').catch((err: unknown) => err));
  await vi.advanceTimersByTimeAsync(0);
  expect(await calls[64]).toBe(pressure);
  let finish!: () => void;
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  invoke.mockReturnValue(held);
  await vi.advanceTimersByTimeAsync(4000);
  expect(invoke).toHaveBeenCalledTimes(67);
  expect(await Promise.all(calls.slice(2))).toEqual(Array(63).fill(pressure));
  finish();
  await Promise.all(calls);
  expect(invoke).toHaveBeenCalledTimes(67);
  expect(vi.getTimerCount()).toBe(0);
  invoke.mockRejectedValueOnce(pressure).mockResolvedValueOnce('recuperado');
  const next = _invoke('version');
  await vi.advanceTimersByTimeAsync(2000);
  await expect(next).resolves.toBe('recuperado');
});
