import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentApi, type AgentRoom } from '../../api/agentApi';
import { useAgentTranscript } from './useAgentTranscript';
import {
  cachedTranscript,
  clearTranscriptCache,
  fetchTranscript,
  forgetTranscript,
  prefetchTranscript,
  storeTranscript,
  storeTranscriptRooms,
  useTranscriptCacheOwner,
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

it('evicts by size, including tool results and rooms, without truncating a visible transcript', () => {
  const content = 'x'.repeat(1536 * 1024);
  const page = { ...settled, messages: [{ ...settled.messages[0], content }] };
  storeTranscript('a', page);
  storeTranscript('b', page);
  expect(cachedTranscript('a')?.messages[0].content).toBe(content);
  storeTranscript('c', { ...settled, messages: [{ ...settled.messages[0], tool_calls: [
    { id: 't', name: 'read', gated: false, status: 'done', params: {}, result: content },
  ] }] });
  expect(cachedTranscript('b')).toBeUndefined();
  expect(cachedTranscript('a')).toBeDefined();
  storeTranscriptRooms('a', [{ ...room, transcript: content.repeat(3) }]);
  expect(cachedTranscript('a')).toBeUndefined();
  expect(cachedTranscript('c')).toBeDefined();
  expect(page.messages[0].content.length).toBe(content.length);
});

it('limits simultaneous speculative reads while allowing a visible chat to load', async () => {
  const pending = deferred<typeof settled>();
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockReturnValue(pending.promise);
  for (const id of ['a', 'b', 'c', 'd']) prefetchTranscript(id);
  await Promise.resolve();
  expect(list).toHaveBeenCalledTimes(2);
  const visible = fetchTranscript('d');
  expect(list).toHaveBeenCalledTimes(3);
  pending.resolve(settled);
  await expect(visible).resolves.toBe(settled);
  await vi.waitFor(() => expect(cachedTranscript('a')).toBeDefined());
  prefetchTranscript('c');
  await vi.waitFor(() => expect(cachedTranscript('c')).toBeDefined());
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const room: AgentRoom = {
  room_id: 'previa',
  topic: 'Anterior',
  status: 'closed',
  rounds: 1,
  round: 1,
  members: [],
  transcript: 'Anterior',
};

function openChat() {
  const addToast = vi.fn();
  return renderHook(() => useAgentTranscript({ sessionId: 's1', addToast }));
}

it('una página tardía no reemplaza el salto más reciente ni reinicia la navegación', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(settled);
  vi.spyOn(agentApi, 'agentRoomsList').mockResolvedValue({ rooms: [] });
  const first = deferred<Awaited<ReturnType<typeof agentApi.agentMessagesAround>>>();
  const second = deferred<Awaited<ReturnType<typeof agentApi.agentMessagesAround>>>();
  const around = vi.spyOn(agentApi, 'agentMessagesAround')
    .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const { result } = openChat();
  act(() => { void result.current.visitHistory(11); });
  act(() => { void result.current.visitHistory(22); });
  expect(around.mock.calls).toEqual([['s1', 11], ['s1', 22]]);
  await act(async () => first.resolve({ before: null, messages: [{ ...settled.messages[0], id: 11 }] }));
  expect(result.current.earlier).toBeNull();
  expect(result.current.historyBusy).toBe(true);
  await act(async () => second.resolve({ before: null, messages: [{ ...settled.messages[0], id: 22 }] }));
  expect(result.current.earlier?.messages[0].id).toBe(22);
  expect(result.current.historyBusy).toBe(false);
});

it('prioriza el último salto aunque los orígenes lleguen en orden inverso', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(settled);
  vi.spyOn(agentApi, 'agentRoomsList').mockResolvedValue({ rooms: [] });
  const first = deferred<{ id: number }>();
  vi.spyOn(agentApi, 'agentMessageOrigin').mockReturnValueOnce(first.promise).mockResolvedValueOnce({ id: 22 });
  const around = vi.spyOn(agentApi, 'agentMessagesAround').mockImplementation(async (_, id) => ({
    before: null, messages: [{ ...settled.messages[0], id }],
  }));
  const { result } = openChat();
  await act(async () => {
    const pending = result.current.jumpToOrigin('artifact', 'a');
    await result.current.jumpToOrigin('artifact', 'b');
    first.resolve({ id: 11 });
    await pending;
  });
  expect(around.mock.calls).toEqual([['s1', 22]]);
  expect(result.current.earlier?.messages[0].id).toBe(22);
  act(() => result.current.jumpToEnd());
  expect(result.current.earlier).toBeNull();
  expect(result.current.historyBusy).toBe(false);
});

it.each(['volver', 'cambiar de chat'])('invalida un origen pendiente al %s', async (action) => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(settled);
  vi.spyOn(agentApi, 'agentRoomsList').mockResolvedValue({ rooms: [] });
  const origin = deferred<{ id: number }>();
  vi.spyOn(agentApi, 'agentMessageOrigin').mockReturnValue(origin.promise);
  const around = vi.spyOn(agentApi, 'agentMessagesAround').mockResolvedValue({ before: null, messages: [] });
  const addToast = vi.fn();
  const { result, rerender } = renderHook((sessionId) => useAgentTranscript({ sessionId, addToast }), { initialProps: 's1' });
  let pending!: Promise<void>;
  act(() => { pending = result.current.jumpToOrigin('artifact', 'a'); });
  if (action === 'volver') act(() => result.current.jumpToEnd());
  else {
    rerender('s2');
    rerender('s1');
  }
  await act(async () => {
    origin.resolve({ id: 12 });
    await pending;
  });
  expect(around).not.toHaveBeenCalled();
  expect(result.current.earlier).toBeNull();
  expect(result.current.historyBusy).toBe(false);
  expect(addToast).not.toHaveBeenCalled();
});

it('la primera carga de otra cuenta recibe solo los mensajes nuevos', async () => {
  const pending = deferred<typeof settled>();
  vi.spyOn(agentApi, 'agentMessagesList').mockReturnValue(pending.promise);
  vi.spyOn(agentApi, 'agentRoomsList').mockResolvedValue({ rooms: [] });
  const addToast = vi.fn();
  const { result, rerender } = renderHook(
    ({ user, sessionId }) => {
      useTranscriptCacheOwner(user);
      return useAgentTranscript({ sessionId, addToast });
    },
    { initialProps: { user: { id: 'a' }, sessionId: '' } },
  );
  storeTranscript('s1', settled);
  rerender({ user: { id: 'b' }, sessionId: 's1' });
  expect(result.current.messages).toEqual([]);
  const next = { ...settled, messages: [{ ...settled.messages[0], content: 'nueva' }] };
  await act(async () => {
    pending.resolve(next);
  });
  expect(result.current.messages).toEqual(next.messages);
});

it('olvidar un chat conserva la precarga de los demás', async () => {
  const pending = deferred<typeof settled>();
  vi.spyOn(agentApi, 'agentMessagesList').mockReturnValue(pending.promise);
  prefetchTranscript('s1');
  prefetchTranscript('s2');
  await Promise.resolve();
  forgetTranscript('s1');
  await act(async () => {
    pending.resolve(settled);
  });
  expect(cachedTranscript('s1')).toBeUndefined();
  expect(cachedTranscript('s2')?.messages).toEqual(settled.messages);
});

describe.each([
  { action: 'cambiar de cuenta', invalidate: clearTranscriptCache },
  { action: 'eliminar la conversación', invalidate: () => forgetTranscript('s1') },
])('al $action', ({ invalidate }) => {
  it('cancela la precarga diferida antes de iniciar la lectura', async () => {
    const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(settled);
    prefetchTranscript('s1');
    invalidate();
    await Promise.resolve();
    expect(list).not.toHaveBeenCalled();
  });

  it('descarta la precarga que se resuelve después de la invalidación', async () => {
    const pending = deferred<typeof settled>();
    const list = vi.spyOn(agentApi, 'agentMessagesList').mockReturnValue(pending.promise);
    prefetchTranscript('s1');
    await Promise.resolve();
    expect(list).toHaveBeenCalledOnce();
    invalidate();
    await act(async () => {
      pending.resolve(settled);
    });
    expect(cachedTranscript('s1')).toBeUndefined();
  });

  it('una respuesta visible antigua no sobrescribe la nueva ni solicita sus salas', async () => {
    const pending = deferred<typeof settled>();
    const next = { ...settled, messages: [{ ...settled.messages[0], content: 'nueva' }] };
    vi.spyOn(agentApi, 'agentMessagesList').mockReturnValueOnce(pending.promise).mockResolvedValue(next);
    const rooms = vi.spyOn(agentApi, 'agentRoomsList').mockResolvedValue({ rooms: [] });
    const { result } = openChat();
    invalidate();
    await act(async () => {
      result.current.reloadVisibleMessages();
    });
    expect(result.current.messages).toEqual(next.messages);
    await act(async () => {
      pending.resolve(settled);
    });
    expect(result.current.messages).toEqual(next.messages);
    expect(cachedTranscript('s1')?.messages).toEqual(next.messages);
    expect(rooms).toHaveBeenCalledOnce();
  });

  it('descarta también la recarga en espera', async () => {
    const pending = deferred<typeof settled>();
    const list = vi.spyOn(agentApi, 'agentMessagesList').mockReturnValue(pending.promise);
    const rooms = vi.spyOn(agentApi, 'agentRoomsList').mockResolvedValue({ rooms: [] });
    const { result } = openChat();
    result.current.reloadVisibleMessages();
    invalidate();
    await act(async () => {
      pending.resolve(settled);
    });
    expect(list).toHaveBeenCalledOnce();
    expect(rooms).not.toHaveBeenCalled();
    expect(result.current.messages).toEqual([]);
    expect(cachedTranscript('s1')).toBeUndefined();
  });

  it('las salas antiguas no se aplican a la conversación restaurada', async () => {
    const pending = deferred<{ rooms: AgentRoom[] }>();
    vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(settled);
    const list = vi.spyOn(agentApi, 'agentRoomsList').mockReturnValueOnce(pending.promise);
    const { result } = openChat();
    await vi.waitFor(() => expect(list).toHaveBeenCalledOnce());
    invalidate();
    storeTranscript('s1', { ...settled, rooms: [] });
    await act(async () => {
      pending.resolve({ rooms: [room] });
    });
    expect(result.current.rooms).toEqual([]);
    expect(cachedTranscript('s1')?.rooms).toEqual([]);
    list.mockResolvedValue({ rooms: [room] });
    await act(async () => {
      result.current.reloadVisibleMessages();
    });
    expect(result.current.rooms).toEqual([room]);
    expect(cachedTranscript('s1')?.rooms).toEqual([room]);
  });
});
