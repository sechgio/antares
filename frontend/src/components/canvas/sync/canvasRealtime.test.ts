import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { channel, supabaseMock } = vi.hoisted(() => {
  const channel = {
    on: vi.fn(function (this: unknown, _type: string, _filter: unknown, _callback: unknown) {
      return this;
    }),
    subscribe: vi.fn(),
    send: vi.fn(),
    track: vi.fn(),
    presenceState: vi.fn(),
  };

  const supabaseMock = {
    auth: {
      getSession: vi.fn(),
      onAuthStateChange: vi.fn(),
    },
    channel: vi.fn(() => channel),
    removeChannel: vi.fn(async () => 'ok'),
  };

  return { channel, supabaseMock };
});

vi.mock('../../../lib/supabase', () => ({ supabase: supabaseMock }));

import {
  broadcastCanvasDocumentSaved,
  collaboratorsFromPresence,
  getCanvasPresenceIdentity,
  subscribeCanvasDocument,
} from './canvasRealtime';

const presence = { userId: 'user-1', displayName: 'Ana', mode: 'viewing' as const };
const savedEvent = {
  type: 'document_saved' as const,
  documentId: 'doc-1',
  updatedAt: '2026-08-31T12:00:00.000Z',
  updatedBy: 'user-2',
};

let activeSubscription: Awaited<ReturnType<typeof subscribeCanvasDocument>> = null;
let subscriptionStatus: ((status: string) => void) | undefined;
let authStateChangeHandler: ((event: string) => void) | undefined;

function deferTrack() {
  let acknowledge!: (result: string) => void;
  channel.track.mockReturnValueOnce(new Promise<string>((resolve) => { acknowledge = resolve; }));
  return acknowledge;
}

beforeEach(() => {
  vi.clearAllMocks();
  channel.on.mockImplementation(function (this: unknown, _type: string, _filter: unknown, _callback: unknown) {
    return this;
  });
  channel.subscribe.mockImplementation((callback?: (status: string) => void) => {
    subscriptionStatus = callback;
    callback?.('SUBSCRIBED');
    return channel;
  });
  channel.send.mockResolvedValue('ok');
  channel.track.mockResolvedValue('ok');
  channel.presenceState.mockReturnValue({});
  authStateChangeHandler = undefined;
  supabaseMock.auth.getSession.mockResolvedValue({
    data: { session: { user: { id: 'user-1', email: 'ana@example.com', user_metadata: {} } } },
  });
  supabaseMock.auth.onAuthStateChange.mockImplementation((callback: (event: string) => void) => {
    authStateChangeHandler = callback;
    return { data: { subscription: { unsubscribe: vi.fn() } } };
  });
});

afterEach(async () => {
  await activeSubscription?.close();
  activeSubscription = null;
});

describe('canvas realtime transport', () => {
  it('distinguishes missing sessions from failed session reads', async () => {
    supabaseMock.auth.getSession.mockResolvedValueOnce({ data: { session: null } })
      .mockResolvedValueOnce({ data: { session: null }, error: new Error('private') });
    await expect(getCanvasPresenceIdentity()).resolves.toBeNull();
    await expect(getCanvasPresenceIdentity()).rejects.toThrow(/sesión de Canvas/);
  });

  it('opens a private channel and publishes accepted events', async () => {
    const onSaved = vi.fn();
    const onPresence = vi.fn();
    const onStatus = vi.fn();
    activeSubscription = await subscribeCanvasDocument('doc-1', presence, { onSaved, onPresence, onStatus });

    expect(supabaseMock.channel).toHaveBeenCalledWith('canvas-document:doc-1', {
      config: {
        private: true,
        broadcast: { ack: true, self: false },
        presence: { enabled: true, key: 'user-1' },
      },
    });
    expect(onStatus).toHaveBeenCalledWith('live');
    channel.send.mockResolvedValueOnce('timed out');
    await expect(broadcastCanvasDocumentSaved(savedEvent)).rejects.toThrow(/notificación/);
    expect(await broadcastCanvasDocumentSaved(savedEvent)).toBe(true);
    expect(channel.send).toHaveBeenCalledWith({
      type: 'broadcast',
      event: 'document_saved',
      payload: savedEvent,
    });
  });

  it('rejects malformed broadcast payloads before invoking the handler', async () => {
    let broadcastHandler: ((payload: { payload?: unknown }) => void) | undefined;
    channel.on.mockImplementation(function (this: unknown, type: string, _filter: unknown, callback: unknown) {
      if (type === 'broadcast') broadcastHandler = callback as (payload: { payload?: unknown }) => void;
      return this;
    });
    const onSaved = vi.fn();
    activeSubscription = await subscribeCanvasDocument('doc-1', presence, {
      onSaved,
      onPresence: vi.fn(),
      onStatus: vi.fn(),
    });

    broadcastHandler?.({ payload: { ...savedEvent, documentId: 'other-doc' } });
    broadcastHandler?.({ payload: { ...savedEvent, updatedAt: 'not-a-date' } });
    broadcastHandler?.({ payload: { ...savedEvent, document: { layers: [] } } });
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('normalizes presence state with its presence keys', () => {
    expect(collaboratorsFromPresence({
      'user-2': [{ userId: 'user-2', displayName: 'Luis', mode: 'editing' }],
      'invalid': [{ userId: '', displayName: 'Nope', mode: 'editing' }],
    })).toEqual([{
      userId: 'user-2',
      displayName: 'Luis',
      mode: 'editing',
      presenceKey: 'user-2',
    }]);
  });

  it('keeps two clients in sync without exposing transport references', async () => {
    const onPresence = vi.fn();
    activeSubscription = await subscribeCanvasDocument('doc-1', presence, { onSaved: vi.fn(), onPresence, onStatus: vi.fn() });
    const sync = channel.on.mock.calls.find(([event]) => event === 'presence')?.[2];
    if (typeof sync !== 'function') throw new Error('Missing presence sync listener');
    const ana = { ...presence, presence_ref: 'a' };
    const luis = { userId: 'user-2', displayName: 'Luis', mode: 'viewing', presence_ref: 'b' };
    channel.presenceState.mockReturnValue({ a: [ana], b: [luis] });
    sync();
    expect(onPresence).toHaveBeenLastCalledWith([
      { ...presence, presenceKey: 'a' },
      { userId: 'user-2', displayName: 'Luis', mode: 'viewing', presenceKey: 'b' },
    ]);
    channel.presenceState.mockReturnValue({ b: [{ ...luis, mode: 'editing', presence_ref: 'c' }] });
    sync();
    expect(onPresence).toHaveBeenLastCalledWith([
      { userId: 'user-2', displayName: 'Luis', mode: 'editing', presenceKey: 'b' },
    ]);
    channel.presenceState.mockReturnValue({});
    sync();
    expect(onPresence).toHaveBeenLastCalledWith([]);
    expect(await activeSubscription?.updatePresence(ana)).toBe(false);
  });

  it('rejects malformed transport references and other extra fields', () => {
    expect(collaboratorsFromPresence({ key: [
      ...[' ', 3, null, undefined].map((presence_ref) => ({ ...presence, presence_ref })),
      { ...presence, presence_ref: 'ref', other: true },
      { ...presence, phx_ref: 'ref' },
      { ...presence, presence_ref: 'ref', mode: 'unknown' },
    ] })).toEqual([]);
  });

  it('tracks identity and only retracks when the mode changes', async () => {
    activeSubscription = await subscribeCanvasDocument('doc-1', presence, {
      onSaved: vi.fn(),
      onPresence: vi.fn(),
      onStatus: vi.fn(),
    });
    await vi.waitFor(() => expect(channel.track).toHaveBeenCalledWith(presence));
    const initialTrackCalls = channel.track.mock.calls.length;
    await activeSubscription.updatePresence({ ...presence });
    await activeSubscription.updatePresence({ ...presence, mode: 'editing' });

    expect(channel.track).toHaveBeenCalledTimes(initialTrackCalls + 1);
    expect(channel.track).toHaveBeenLastCalledWith({ ...presence, mode: 'editing' });
  });

  it('publishes viewing again when saving before editing is acknowledged', async () => {
    activeSubscription = await subscribeCanvasDocument('doc-1', presence, {
      onSaved: vi.fn(), onPresence: vi.fn(), onStatus: vi.fn(),
    });
    await activeSubscription.updatePresence(presence);
    const acknowledge = deferTrack();
    const editing = activeSubscription.updatePresence({ ...presence, mode: 'editing' });
    const saved = activeSubscription.updatePresence(presence);
    acknowledge('ok');
    expect(await Promise.all([editing, saved])).toEqual([true, true]);
    expect(channel.track.mock.calls.map(([value]) => value.mode)).toEqual(['viewing', 'editing', 'viewing']);
  });

  it('retries a failed edit even if the initial viewing confirmation arrived late', async () => {
    const acknowledge = deferTrack();
    channel.track.mockResolvedValueOnce('error');
    activeSubscription = await subscribeCanvasDocument('doc-1', presence, {
      onSaved: vi.fn(), onPresence: vi.fn(), onStatus: vi.fn(),
    });
    const next = { ...presence, mode: 'editing' as const };
    const editing = activeSubscription.updatePresence(next);
    acknowledge('ok');
    expect(await editing).toBe(false);
    expect(await activeSubscription.updatePresence(next)).toBe(true);
    expect(channel.track.mock.calls.map(([value]) => value.mode)).toEqual(['viewing', 'editing', 'editing']);
  });

  it('skips an obsolete save when editing resumes before the first edit is confirmed', async () => {
    activeSubscription = await subscribeCanvasDocument('doc-1', presence, {
      onSaved: vi.fn(), onPresence: vi.fn(), onStatus: vi.fn(),
    });
    await activeSubscription.updatePresence(presence);
    const acknowledge = deferTrack();
    const next = { ...presence, mode: 'editing' as const };
    const editing = activeSubscription.updatePresence(next);
    const saved = activeSubscription.updatePresence(presence);
    const resumed = activeSubscription.updatePresence(next);
    acknowledge('ok');
    await Promise.all([editing, saved, resumed]);
    expect(channel.track.mock.calls.map(([value]) => value.mode)).toEqual(['viewing', 'editing']);
  });

  it('retracks presence after a channel rejoin', async () => {
    activeSubscription = await subscribeCanvasDocument('doc-1', presence, {
      onSaved: vi.fn(),
      onPresence: vi.fn(),
      onStatus: vi.fn(),
    });
    await vi.waitFor(() => expect(channel.track).toHaveBeenCalledWith(presence));
    const initialTrackCalls = channel.track.mock.calls.length;

    subscriptionStatus?.('SUBSCRIBED');
    await vi.waitFor(() => expect(channel.track).toHaveBeenCalledTimes(initialTrackCalls + 1));
    expect(channel.track).toHaveBeenLastCalledWith(presence);
  });

  it('derives a safe display name from the authenticated session', async () => {
    await expect(getCanvasPresenceIdentity()).resolves.toEqual({
      userId: 'user-1',
      displayName: 'ana',
      mode: 'viewing',
    });
  });

  it('closes the channel idempotently', async () => {
    activeSubscription = await subscribeCanvasDocument('doc-1', presence, {
      onSaved: vi.fn(),
      onPresence: vi.fn(),
      onStatus: vi.fn(),
    });
    await activeSubscription.close();
    await activeSubscription.close();
    expect(supabaseMock.removeChannel).toHaveBeenCalledTimes(1);
  });

  it('closes the channel and clears Presence when the auth session ends', async () => {
    const onPresence = vi.fn();
    const onStatus = vi.fn();
    activeSubscription = await subscribeCanvasDocument('doc-1', presence, {
      onSaved: vi.fn(),
      onPresence,
      onStatus,
    });

    authStateChangeHandler?.('SIGNED_OUT');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onStatus).toHaveBeenCalledWith('offline');
    expect(onPresence).toHaveBeenCalledWith([]);
    expect(supabaseMock.removeChannel).toHaveBeenCalledWith(channel);
  });
});
