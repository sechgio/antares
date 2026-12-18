import { afterEach, expect, it } from 'vitest';
import { QUEUE_KEY, readQueuedMessages } from './agentMessageQueueStorage';

afterEach(() => localStorage.removeItem(QUEUE_KEY));

it.each(['', '{', '{}', '[{"session":"s","text":"draft"},null]', '[{"session":"s","text":"","attachments":[1]}]'])(
  'rejects unreadable queues without replacing the stored messages (%#)',
  (raw) => {
    localStorage.setItem(QUEUE_KEY, raw);
    expect(readQueuedMessages).toThrow(/cola de mensajes/);
    expect(localStorage.getItem(QUEUE_KEY)).toBe(raw);
  },
);

it('accepts missing queues and restores legacy messages for manual retry', () => {
  expect(readQueuedMessages()).toEqual([]);
  localStorage.setItem(QUEUE_KEY, '[{"session":"s","text":"draft","attachments":["a"]}]');
  expect(readQueuedMessages()).toMatchObject([{ failed: true, text: 'draft', needsFiles: true }]);
});
