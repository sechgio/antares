import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { useAuth, AuthProvider } from './AuthContext';
import { supabase } from '../lib/supabase';

vi.mock('../lib/supabase', () => {
  const mockAuth = {
    getSession: vi.fn(),
    onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    signInWithPassword: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
    admin: {
      listUsers: vi.fn(),
      createUser: vi.fn(),
      updateUserById: vi.fn(),
      deleteUser: vi.fn(),
    },
  };
  const mockFrom = vi.fn(() => ({
    select: vi.fn(() => ({
      eq: vi.fn(() => ({
        maybeSingle: vi.fn(() => ({ data: null, error: null })),
      })),
    })),
  }));
  const channel = {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn().mockReturnThis(),
  };
  return {
    supabase: {
      auth: mockAuth,
      from: mockFrom,
      rpc: vi.fn(),
      channel: vi.fn(() => channel),
      removeChannel: vi.fn(),
    },
  };
});

function mockProfile(
  row: { display_name: string; is_admin: boolean; is_disabled: boolean } | null,
  error: { message: string } | null = null,
) {
  (supabase.from as any).mockReturnValue({
    select: vi.fn(() => ({
      eq: vi.fn(() => ({
        maybeSingle: vi.fn(() => ({
          data: row,
          error,
        })),
      })),
    })),
  });
}

describe('AuthProvider', () => {
  beforeEach(() => {
    vi.mocked(supabase!.auth.getSession).mockClear();
    vi.mocked(supabase!.auth.onAuthStateChange).mockClear();
    vi.mocked(supabase!.auth.signInWithPassword).mockClear();
    vi.mocked(supabase!.auth.signOut).mockClear();
    vi.mocked(supabase!.from).mockClear();
    vi.mocked(supabase!.channel).mockClear();
    vi.mocked(supabase!.removeChannel).mockClear();
    vi.mocked(supabase!.auth.onAuthStateChange).mockImplementation(() => ({
      data: { subscription: { unsubscribe: vi.fn() } },
    }));
    const channel = {
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn().mockReturnThis(),
    };
    (supabase.channel as any).mockReturnValue(channel);
  });

  it('clears error on signOut after a failed signIn', async () => {
    (supabase.auth.getSession as any).mockResolvedValue({ data: { session: null }, error: null });
    (supabase.auth.signInWithPassword as any).mockResolvedValue({
      error: { message: 'Invalid credentials' },
    });
    (supabase.auth.signOut as any).mockResolvedValue({ error: null });

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

    await waitFor(() => {
      expect(result.current.error).toBeNull();
    });

    await act(async () => {
      await result.current.signIn('a@b.com', 'wrong');
    });

    await waitFor(() => {
      expect(result.current.error).toBe('Invalid credentials');
    });

    await act(async () => {
      await result.current.signOut();
    });

    expect(result.current.error).toBeNull();
  });

  it('applies a late valid session after the safety timeout without invalidating gen', async () => {
    let resolveSession: (value: unknown) => void = () => {};
    const sessionPromise = new Promise((resolve) => {
      resolveSession = resolve;
    });
    (supabase.auth.getSession as any).mockReturnValue(sessionPromise);
    mockProfile({ display_name: 'Late', is_admin: false, is_disabled: false });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.user).toBeNull();

    await act(async () => {
      resolveSession({
        data: {
          session: {
            access_token: 'tok',
            user: { id: 'u-late', email: 'late@b.com', created_at: '2026-01-01' },
          },
        },
        error: null,
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current.user?.email).toBe('late@b.com');
    });
    vi.useRealTimers();
  });

  it('starts without a session and rejects signUp without calling Supabase', async () => {
    (supabase.auth.getSession as any).mockResolvedValue({ data: { session: null }, error: null });

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });
    expect(result.current.loading).toBe(true);
    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.user).toBeNull();
    });

    let signUpResult: { error: string | null } = { error: null };
    await act(async () => {
      signUpResult = await result.current.signUp('new@b.com', 'secret');
    });

    expect(supabase.auth.signUp).not.toHaveBeenCalled();
    expect(signUpResult.error).toBe(
      'Registro deshabilitado. Solicita una invitación a un administrador.',
    );
    expect(result.current.error).toBe(
      'Registro deshabilitado. Solicita una invitación a un administrador.',
    );
  });

  const revokedProfiles = [
    { state: 'disabled', profile: { display_name: 'Disabled', is_admin: false, is_disabled: true } },
    { state: 'deleted', profile: null },
  ];

  it.each(revokedProfiles)('signs out and clears user when session profile is $state', async ({ state, profile }) => {
    (supabase.auth.getSession as any).mockResolvedValue({
      data: {
        session: {
          access_token: 'tok',
          user: { id: `u-${state}`, email: `${state}@b.com`, created_at: '2026-01-01' },
        },
      },
      error: null,
    });
    mockProfile(profile);
    (supabase.auth.signOut as any).mockResolvedValue({ error: null });

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(supabase.auth.signOut).toHaveBeenCalled();
    expect(result.current.user).toBeNull();
    expect(result.current.error).toMatch(/desactivad/i);
  });

  it('keeps profile lookup failures retryable without signing out', async () => {
    const user = { id: 'u1', email: 'a@b.com', created_at: '2026-01-01' };
    vi.mocked(supabase!.auth.getSession).mockResolvedValue(
      { data: { session: { access_token: 'tok', user } }, error: null } as unknown as
        Awaited<ReturnType<NonNullable<typeof supabase>['auth']['getSession']>>,
    );
    mockProfile(null, { message: 'temporary network failure' });

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    vi.mocked(supabase!.auth.signInWithPassword).mockResolvedValue(
      { data: { user }, error: null } as unknown as
        Awaited<ReturnType<NonNullable<typeof supabase>['auth']['signInWithPassword']>>,
    );

    let signInResult: { error: string | null } = { error: null };
    await act(async () => {
      signInResult = await result.current.signIn('a@b.com', 'secret');
    });

    expect(signInResult.error).toBe('temporary network failure');
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
  });

  it.each(revokedProfiles)('rejects signIn when the profile is $state', async ({ state, profile }) => {
    const email = `${state}@b.com`;
    (supabase.auth.getSession as any).mockResolvedValue({ data: { session: null }, error: null });
    (supabase.auth.signInWithPassword as any).mockResolvedValue({
      data: {
        session: { access_token: 'tok' },
        user: { id: `u-${state}`, email, created_at: '2026-01-01' },
      },
      error: null,
    });
    mockProfile(profile);
    (supabase.auth.signOut as any).mockResolvedValue({ error: null });

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    let signInResult: { error: string | null } = { error: null };
    await act(async () => {
      signInResult = await result.current.signIn(email, 'secret');
    });

    expect(signInResult.error).toMatch(/desactivad/i);
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(result.current.user).toBeNull();
  });

  function mockRealtimeProfile() {
    const handlers: Record<string, (payload?: unknown) => void> = {};
    const channel = {
      on: vi.fn((_event: string, filter: { event: string }, cb: (payload?: unknown) => void) => {
        handlers[filter.event] = cb;
        return channel;
      }),
      subscribe: vi.fn().mockReturnThis(),
    };
    (supabase.channel as any).mockReturnValue(channel);

    (supabase.auth.getSession as any).mockResolvedValue({
      data: {
        session: {
          access_token: 'tok',
          user: { id: 'u1', email: 'a@b.com', created_at: '2026-01-01' },
        },
      },
      error: null,
    });
    mockProfile({ display_name: 'A', is_admin: false, is_disabled: false });
    return { channel, handlers };
  }

  it('signs out when realtime marks the current profile as disabled', async () => {
    const { channel, handlers } = mockRealtimeProfile();
    (supabase.auth.signOut as any).mockResolvedValue({ error: null });

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

    await waitFor(() => {
      expect(result.current.user?.email).toBe('a@b.com');
    });
    await waitFor(() => expect(handlers.UPDATE).toBeDefined());
    expect(channel.on).toHaveBeenCalledWith('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'user_profiles', filter: 'user_id=eq.u1' }, expect.any(Function));

    await act(async () => { handlers.UPDATE({ new: { user_id: 'u1', is_disabled: false } }); });
    expect(result.current.user?.id).toBe('u1');
    expect(supabase.auth.signOut).not.toHaveBeenCalled();

    await act(async () => { handlers.UPDATE({ new: { user_id: 'u1', is_disabled: true, is_admin: false, display_name: 'A' } }); });

    await waitFor(() => {
      expect(result.current.user).toBeNull();
    });
    expect(supabase.auth.signOut).toHaveBeenCalled();
    expect(result.current.error).toMatch(/desactivad/i);
  });

  it('signs out when realtime deletes the current profile', async () => {
    const { handlers } = mockRealtimeProfile();
    (supabase.auth.signOut as any).mockImplementation(() => new Promise(() => {}));

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

    await waitFor(() => {
      expect(result.current.user?.email).toBe('a@b.com');
    });
    await waitFor(() => {
      expect(handlers['DELETE']).toBeDefined();
    });

    await act(async () => {
      handlers['DELETE']?.();
    });

    await waitFor(() => {
      expect(result.current.user).toBeNull();
    });
    expect(supabase.auth.signOut).toHaveBeenCalled();
    expect(result.current.error).toMatch(/desactivad/i);
  });

  it.each(['synchronous', 'microtask'])('fetches the profile once for a %s INITIAL_SESSION', async (timing) => {
    const session = {
      access_token: 'tok',
      user: { id: 'u1', email: 'a@b.com', created_at: '2026-01-01' },
    };
    (supabase.auth.getSession as any).mockResolvedValue({ data: { session }, error: null });

    mockProfile({ display_name: 'A', is_admin: false, is_disabled: false });

    (supabase.auth.onAuthStateChange as any).mockImplementation((cb: any) => {
      const notify = () => cb('INITIAL_SESSION', session);
      if (timing === 'synchronous') notify();
      else queueMicrotask(notify);
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });

    const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.user?.email).toBe('a@b.com');
    });

    await new Promise((r) => setTimeout(r, 20));

    expect(supabase!.auth.getSession).not.toHaveBeenCalled();
    expect(supabase!.from).toHaveBeenCalledTimes(1);
  });
});
