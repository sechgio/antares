import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useLocalStorageState } from './useLocalStorageState';

const key = 'test-prefs';
const usePreferences = () => useLocalStorageState(key, { parse: JSON.parse, fallback: 0 });

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(key);
});

it('preserves unreadable data instead of committing a default on mount', () => {
  localStorage.setItem(key, '{');
  expect(() => renderHook(usePreferences)).toThrow(/leer la configuración/);
  expect(localStorage.getItem(key)).toBe('{');
});

it('reports rejected writes and restores the last committed value on remount', () => {
  const { result } = renderHook(usePreferences);
  act(() => result.current[1](12));
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('quota');
  });
  expect(() => act(() => result.current[1](19))).toThrow(/guardar la configuración/);
  write.mockRestore();
  expect(renderHook(usePreferences).result.current[0]).toBe(12);
});
