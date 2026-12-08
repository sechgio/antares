import { afterEach, expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import {
  cachedTranscript,
  clearTranscriptCache,
  fetchTranscript,
  forgetTranscript,
  prefetchTranscript,
  storeTranscript,
} from './transcriptCache';

const settled = {
  messages: [{ role: 'user' as const, content: 'hola', ts: 1 }],
  running: false,
  pending_approvals: [],
};

afterEach(() => {
  clearTranscriptCache();
  vi.restoreAllMocks();
});

it('guarda solo conversaciones en reposo y olvida la anterior si deja de estarlo', () => {
  storeTranscript('a', settled);
  expect(cachedTranscript('a')?.messages).toHaveLength(1);
  storeTranscript('a', { ...settled, running: true });
  expect(cachedTranscript('a')).toBeUndefined();
  storeTranscript('b', { ...settled, messages: [] });
  expect(cachedTranscript('b')).toBeUndefined();
  storeTranscript('c', { ...settled, questions: [{ id: 'q' } as never] });
  expect(cachedTranscript('c')).toBeUndefined();
});

it('descarta la conversación usada hace más tiempo al superar el límite', () => {
  for (let i = 0; i < 16; i += 1) storeTranscript(`s${i}`, settled);
  cachedTranscript('s0');
  storeTranscript('nueva', settled);
  expect(cachedTranscript('s0')).toBeDefined();
  expect(cachedTranscript('s1')).toBeUndefined();
  forgetTranscript('s0');
  expect(cachedTranscript('s0')).toBeUndefined();
});

it('la precarga llena la caché y la carga visible reutiliza su petición en curso', async () => {
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(settled);
  prefetchTranscript('s1');
  await Promise.resolve();
  const visible = fetchTranscript('s1');
  await expect(visible).resolves.toBe(settled);
  await vi.waitFor(() => expect(cachedTranscript('s1')).toBeDefined());
  expect(list).toHaveBeenCalledTimes(1);
  prefetchTranscript('s1');
  expect(list).toHaveBeenCalledTimes(1);
});
