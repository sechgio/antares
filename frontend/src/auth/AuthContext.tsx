import React, { createContext, useContext, useEffect, useState, useCallback, useRef, useMemo } from 'react';
import type { AppUser } from './types';
import { reportFrontendError } from '../utils/observability';
import { useLiveRef } from '../hooks/useLiveRef';
import { errorMessage } from '@/utils/errors';

const DISABLED_ACCOUNT_MESSAGE =
  'Tu cuenta ha sido desactivada. Contacta al administrador.';

type AuthClient = import('@supabase/supabase-js').SupabaseClient | null;

interface AuthContextValue {
  user: AppUser | null;
  loading: boolean;
  error: string | null;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signUp: (email: string, password: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function requireAuthSuccess<T extends { error: unknown }>(response: T): T {
  if (response.error) throw new Error('No se pudo completar la operación de sesión.');
  return response;
}

function loadSupabaseModule() {
  return import('../lib/supabase');
}

interface ProfileSnapshot {
  displayName: string | null;
  isAdmin: boolean;
  isDisabled: boolean;
}

const _profileInflight = new Map<string, Promise<ProfileSnapshot | null>>();

async function _fetchProfile(
  client: AuthClient,
  userId: string,
): Promise<ProfileSnapshot | null> {
  if (!client) return null;
  const pending = _profileInflight.get(userId);
  if (pending) return pending;
  const p = (async () => {
    const { data, error } = await client
      .from('user_profiles')
      .select('display_name, is_admin, is_disabled')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return {
      displayName: data.display_name ?? null,
      isAdmin: !!data.is_admin,
      isDisabled: !!data.is_disabled,
    };
  })();
  _profileInflight.set(userId, p);
  try {
    return await p;
  } finally {
    if (_profileInflight.get(userId) === p) _profileInflight.delete(userId);
  }
}

function _mapUser(
  supabaseUser: { id: string; email?: string; created_at?: string },
  profile: ProfileSnapshot | null,
): AppUser {
  return {
    id: supabaseUser.id,
    email: supabaseUser.email ?? '',
    displayName: profile?.displayName ?? null,
    isAdmin: profile?.isAdmin ?? false,
    createdAt: supabaseUser.created_at ?? '',
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AppUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const loadingRef = useLiveRef(loading);
  const clientRef = useRef<AuthClient>(null);
  const authGenRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const revokeDisabledSession = useCallback((userId: string) => {
    const client = clientRef.current;
    authGenRef.current += 1;
    _profileInflight.delete(userId);
    if (mountedRef.current) {
      setUser(null);
      setError(DISABLED_ACCOUNT_MESSAGE);
      setLoading(false);
    }
    if (!client) return;
    void client.auth.signOut({ scope: 'local' }).then(requireAuthSuccess).catch(() => {
      reportFrontendError({ kind: 'storage_error', view: 'auth', name: 'LocalSignOutError' });
      setError((previous) => previous === DISABLED_ACCOUNT_MESSAGE
        ? `${previous} No se pudo cerrar la sesión local.`
        : previous);
    });
  }, []);

  const applyAuthenticatedUser = useCallback(async (
    supabaseUser: { id: string; email?: string; created_at?: string },
    gen: number,
  ): Promise<boolean> => {
    const profile = await _fetchProfile(clientRef.current, supabaseUser.id);
    if (gen !== authGenRef.current || !mountedRef.current) return false;
    if (!profile || profile.isDisabled) {
      revokeDisabledSession(supabaseUser.id);
      return false;
    }
    setUser((prev) => {
      const next = _mapUser(supabaseUser, profile);
      if (
        prev &&
        prev.id === next.id &&
        prev.email === next.email &&
        prev.displayName === next.displayName &&
        prev.isAdmin === next.isAdmin &&
        prev.createdAt === next.createdAt
      ) {
        return prev;
      }
      return next;
    });
    setLoading(false);
    return true;
  }, [revokeDisabledSession]);

  const refreshUser = useCallback(async () => {
    const client = clientRef.current;
    if (!client) { setLoading(false); return; }
    const gen = ++authGenRef.current;
    try {
      const { data: { session } } = requireAuthSuccess(await client.auth.getSession());
      if (gen !== authGenRef.current) return;
      if (!session) {
        if (mountedRef.current) { setUser(null); setLoading(false); }
        return;
      }
      await applyAuthenticatedUser(session.user, gen);
    } catch (err) {
      reportFrontendError({
        kind: 'app_error',
        view: 'auth',
        name: err instanceof Error ? err.name : 'AuthError',
        message: errorMessage(err, String(err)),
      });
      if (gen === authGenRef.current && mountedRef.current) {
        setError('No se pudo comprobar la sesión.');
        setLoading(false);
      }
    }
  }, [applyAuthenticatedUser]);

  useEffect(() => {
    let cancelled = false;
    let subscription: { unsubscribe: () => void } | null = null;
    const deferredProfileFetches = new Set<ReturnType<typeof setTimeout>>();

    const deferProfileFetch = (
      supabaseUser: { id: string; email?: string; created_at?: string },
      gen: number,
    ) => {
      const timer = setTimeout(() => {
        deferredProfileFetches.delete(timer);
        if (cancelled || !mountedRef.current || gen !== authGenRef.current) return;
        applyAuthenticatedUser(supabaseUser, gen).catch((err) => {
          console.warn('[auth] onAuthStateChange profile fetch failed:', err);
          reportFrontendError({
            kind: 'app_error',
            view: 'auth',
            name: err instanceof Error ? err.name : 'AuthError',
            message: errorMessage(err, String(err)),
          });
          if (mountedRef.current && gen === authGenRef.current) {
            setLoading(false);
          }
        });
      }, 0);
      deferredProfileFetches.add(timer);
    };
    const timeout = setTimeout(() => {
      if (mountedRef.current && loadingRef.current) {
        console.warn('[auth] Session check timed out, showing login screen');
        reportFrontendError({
          kind: 'app_error',
          view: 'auth',
          name: 'AuthTimeout',
          message: 'Session check timed out, showing login screen',
        });
        setLoading(false);
      }
    }, 5000);

    const startAuth = () => {
      void (async () => {
      const { supabase } = await loadSupabaseModule();
      if (cancelled || !mountedRef.current) return;
      clientRef.current = supabase;
      if (!supabase) {
        clearTimeout(timeout);
        setLoading(false);
        return;
      }
      let initialHandled = false;
      const { data } = supabase.auth.onAuthStateChange((_event, session) => {
        if (!mountedRef.current) return;
        if (_event === 'INITIAL_SESSION') {
          initialHandled = true;
          clearTimeout(timeout);
        }
        if (!session) {
          const gen = ++authGenRef.current;
          setUser(null);
          if (gen === authGenRef.current) setLoading(false);
          return;
        }
        const gen = ++authGenRef.current;
        setLoading(true);
        deferProfileFetch(session.user, gen);
      });
      subscription = data.subscription;
      await Promise.resolve();
      await Promise.resolve();
      if (cancelled || !mountedRef.current) return;
      if (!initialHandled) {
        await refreshUser();
        if (initialHandled) clearTimeout(timeout);
      } else {
        clearTimeout(timeout);
      }
      })();
    };
    let idleId: number | null = null;
    let fallbackId: ReturnType<typeof setTimeout> | null = null;
    if (typeof requestIdleCallback === 'function') {
      idleId = requestIdleCallback(() => startAuth(), { timeout: 1500 });
    } else {
      fallbackId = setTimeout(startAuth, 0);
    }

    return () => {
      cancelled = true;
      if (idleId !== null && typeof cancelIdleCallback === 'function') cancelIdleCallback(idleId);
      if (fallbackId !== null) clearTimeout(fallbackId);
      clearTimeout(timeout);
      for (const timer of deferredProfileFetches) clearTimeout(timer);
      deferredProfileFetches.clear();
      subscription?.unsubscribe();
    };
  }, [refreshUser, applyAuthenticatedUser]);

  useEffect(() => {
    const client = clientRef.current;
    if (!client || !user?.id) return;
    const userId = user.id;
    const channel = client
      .channel(`user-profile:${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'user_profiles',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const next = payload.new as { is_disabled?: boolean } | null;
          if (next?.is_disabled) {
            revokeDisabledSession(userId);
          }
        },
      )
      .on(
        'postgres_changes',
        {
          event: 'DELETE',
          schema: 'public',
          table: 'user_profiles',
          filter: `user_id=eq.${userId}`,
        },
        () => {
          revokeDisabledSession(userId);
        },
      )
      .subscribe((status) => {
        if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') && mountedRef.current) {
          console.warn(`[auth] user-profile channel ${status.toLowerCase()}`);
          void refreshUser();
        }
      });
    return () => {
      void client.removeChannel(channel);
    };
  }, [user?.id, revokeDisabledSession, refreshUser]);

  useEffect(() => {
    const revalidate = () => {
      if (mountedRef.current) void refreshUser();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') revalidate();
    };
    window.addEventListener('focus', revalidate);
    window.addEventListener('online', revalidate);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('focus', revalidate);
      window.removeEventListener('online', revalidate);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refreshUser]);

  const signIn = useCallback(async (email: string, password: string) => {
    const { supabase } = await loadSupabaseModule();
    clientRef.current = supabase;
    if (!supabase) return { error: 'Supabase no configurado' };
    const { data, error: sbError } = await supabase.auth.signInWithPassword({ email, password });
    if (sbError) {
      setError(sbError.message);
      return { error: sbError.message };
    }
    const userId = data.user?.id;
    if (userId) {
      try {
        const profile = await _fetchProfile(supabase, userId);
        if (!profile || profile.isDisabled) {
          revokeDisabledSession(userId);
          return { error: DISABLED_ACCOUNT_MESSAGE };
        }
      } catch (err) {
        const message = errorMessage(err, String(err));
        setError(message);
        return { error: message };
      }
    }
    setError(null);
    return { error: null };
  }, [revokeDisabledSession]);

  const signUp = useCallback(async (_email: string, _password: string) => {
    const message = 'Registro deshabilitado. Solicita una invitación a un administrador.';
    setError(message);
    return { error: message };
  }, []);

  const signOut = useCallback(async () => {
    const client = clientRef.current;
    if (!client) throw new Error('Sesión no disponible.');
    requireAuthSuccess(await client.auth.signOut());
    if (mountedRef.current) {
      setUser(null);
      setError(null);
    }
  }, []);

  const value = useMemo(
    () => ({ user, loading, error, signIn, signUp, signOut }),
    [user, loading, error, signIn, signUp, signOut],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
