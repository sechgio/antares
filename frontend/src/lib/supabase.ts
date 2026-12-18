import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseAdminFetch } from '../api/supabaseAdminApi';
import { reportFrontendError } from '../utils/observability';

export type { AppUser } from '../auth/types';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

if (!supabaseUrl || !supabaseAnonKey) {
  const msg =
    '[supabase] Faltan VITE_SUPABASE_URL o VITE_SUPABASE_ANON_KEY en el entorno. ' +
    'En local: copia frontend/.env.example a frontend/.env.local y rellena los valores. ' +
    'En CI: configura los secrets VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en GitHub.';
  console.warn(msg);
  reportFrontendError({
    kind: 'app_error',
    view: 'supabase',
    name: 'ConfigError',
    message: 'Supabase env vars missing (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY)',
  });
}

type SessionBlob = Record<string, string>;

interface ElectronBridge {
  invoke: (method: string, params?: Record<string, unknown> | object) => Promise<unknown>;
}

function electronBridge(): ElectronBridge | null {
  const bridge = (globalThis as unknown as { window?: { electronAPI?: ElectronBridge } }).window?.electronAPI;
  return bridge && typeof bridge.invoke === 'function' ? bridge : null;
}

function confirmSessionWrite(result: unknown): void {
  if (!result || typeof result !== 'object' || !('success' in result) || result.success !== true) {
    throw new Error('No se confirmó el guardado de la sesión de Supabase.');
  }
}

async function persist(bridge: ElectronBridge, blob: SessionBlob): Promise<void> {
  confirmSessionWrite(await bridge.invoke('supabase_session_put', { blob }));
}

async function loadSession(bridge: ElectronBridge): Promise<SessionBlob> {
  const result = await bridge.invoke('supabase_session_get');
  const seed = result && typeof result === 'object' && 'blob' in result ? result.blob : undefined;
  if (seed !== null && (!seed || typeof seed !== 'object' || Array.isArray(seed) ||
      Object.entries(seed).some(([key, value]) => !key.trim() || typeof value !== 'string'))) {
    throw new Error('La sesión de Supabase tiene un formato desconocido.');
  }
  const blob = { ...(seed as SessionBlob | null) };
  const legacy = new Map<string, string>();
  let migrated = false;
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (!key?.startsWith('sb-')) continue;
    const value = window.localStorage.getItem(key);
    if (value === null) continue;
    legacy.set(key, value);
    if (!Object.prototype.hasOwnProperty.call(blob, key)) {
      blob[key] = value;
      migrated = true;
    }
  }
  if (migrated) await persist(bridge, blob);
  for (const [key, value] of legacy) {
    if (window.localStorage.getItem(key) === value) window.localStorage.removeItem(key);
  }
  return blob;
}

export function createSecureSupabaseStorage(): {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
} | null {
  const bridge = electronBridge();
  if (!bridge) return null;
  let blob: SessionBlob | undefined;
  let pending = Promise.resolve();
  const enqueue = <T>(operation: (current: SessionBlob) => Promise<T>) => {
    const result = pending.then(async () => {
      blob ??= await loadSession(bridge);
      return operation(blob);
    });
    pending = result.then(
      () => undefined,
      () => reportFrontendError({ kind: 'storage_error', view: 'supabase', name: 'SessionStorageError' }),
    );
    return result;
  };
  const update = (key: string, value?: string) => enqueue(async (current) => {
    const next = { ...current };
    if (value === undefined) delete next[key];
    else next[key] = value;
    await persist(bridge, next);
    blob = next;
  });
  return {
    getItem: (key) => enqueue(async (current) => Object.prototype.hasOwnProperty.call(current, key) ? current[key] : null),
    setItem: update,
    removeItem: (key) => update(key),
  };
}

const secureStorage = createSecureSupabaseStorage();
const packagedBridge = globalThis.window?.location.protocol === 'file:' ? electronBridge() : null;

export const supabase: SupabaseClient | null =
  supabaseUrl && supabaseAnonKey
    ? createClient(supabaseUrl, supabaseAnonKey, {
        ...(packagedBridge ? { global: { fetch: createSupabaseAdminFetch(supabaseUrl, packagedBridge.invoke) } } : {}),
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false,
          ...(secureStorage ? { storage: secureStorage } : {}),
        },
      })
    : null;
