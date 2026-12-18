import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useConversationDrafts } from './useConversationDrafts';

it('retains an unsaved draft in memory and retries the next edit', () => {
  const notify = vi.fn();
  const { result } = renderHook(() => useConversationDrafts('s', [], notify));
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
    throw new Error('quota');
  });
  try {
    act(() => result.current.update('s', () => ({ text: 'first' })));
    expect(notify).toHaveBeenCalledWith({ message: expect.stringContaining('guardar'), type: 'error' });
    expect(result.current.current.text).toBe('first');
    act(() => result.current.update('s', () => ({ text: 'second' })));
    expect(localStorage.getItem('antares-agent-draft:s')).toBe('second');
  } finally {
    write.mockRestore();
    localStorage.removeItem('antares-agent-draft:s');
  }
});
