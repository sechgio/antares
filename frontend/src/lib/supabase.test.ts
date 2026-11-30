import { createClient, FunctionsHttpError } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createSupabaseAdminFetch } from '../api/supabaseAdminApi';
import { createSecureSupabaseStorage } from './supabase';

type Blob = Record<string, string>;

it('uses IPC for both admin functions and preserves SDK responses', async () => {
  const url = 'https://project.supabase.co';
  const invoke = vi.fn(async (_method: string, params?: Record<string, unknown>) => ({
    status: params?.function_name === 'admin-create-user' ? 200 : 403,
    body: params?.function_name === 'admin-create-user' ? '{"user":{"id":"new-user"}}' : '{"error":"forbidden"}',
    content_type: 'application/json',
    relay_error: null,
  }));
  const client = createClient(url, 'public-key', {
    accessToken: async () => 'user-token',
    global: { fetch: createSupabaseAdminFetch(url, invoke) },
  });
  const createBody = { email: 'user@example.test', password: 'fixture-password', role: 'user' };
  const deleteBody = { user_id: 'new-user' };
  const created = await client.functions.invoke('admin-create-user', { body: createBody });
  const denied = await client.functions.invoke('admin-delete-user', { body: deleteBody });

  expect(created.error).toBeNull();
  expect(created.data).toEqual({ user: { id: 'new-user' } });
  expect(denied.error).toBeInstanceOf(FunctionsHttpError);
  expect(await denied.response?.json()).toEqual({ error: 'forbidden' });
  const requests = [{ name: 'admin-create-user', body: createBody }, { name: 'admin-delete-user', body: deleteBody }];
  for (const [index, { name, body }] of requests.entries()) {
    expect(invoke).toHaveBeenNthCalledWith(index + 1, 'supabase_admin_invoke', {
      function_name: name,
      authorization: 'Bearer user-token',
      api_key: 'public-key',
      client_info: expect.any(String),
      body: JSON.stringify(body),
    });
  }
});

it('leaves other Supabase requests on the normal fetch path', async () => {
  const response = Response.json([]);
  const fetch = vi.fn(async () => response);
  const invoke = vi.fn();
  vi.stubGlobal('fetch', fetch);
  try {
    const url = 'https://project.supabase.co';
    const endpoint = `${url}/rest/v1/rpc/admin_list_users`;
    const options = { method: 'POST' };
    await expect(createSupabaseAdminFetch(url, invoke)(endpoint, options)).resolves.toBe(response);
    expect(fetch).toHaveBeenCalledWith(endpoint, options);
    expect(invoke).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

function installBridge(puts: Blob[], seed: Blob | null = null): void {
  (window as unknown as { electronAPI?: unknown }).electronAPI = {
    invoke: (method: string, params?: { blob?: Blob }) => {
      if (method === 'supabase_session_get') return Promise.resolve({ blob: seed });
      if (method === 'supabase_session_put' && params?.blob) puts.push({ ...params.blob });
      return Promise.resolve({ success: true });
    },
  };
}

describe('createSecureSupabaseStorage (sb-011)', () => {
  beforeEach(() => {
    (window as unknown as { electronAPI?: unknown }).electronAPI = undefined;
    const legacyKeys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith('sb-')) legacyKeys.push(key);
    }
    for (const key of legacyKeys) window.localStorage.removeItem(key);
  });

  it('devuelve null solo sin bridge: fuera de Electron cae al storage clasico', async () => {
    expect(createSecureSupabaseStorage()).toBeNull();
    expect(createSecureSupabaseStorage()).toBeNull();
  });

  it('con bridge y sin seed (primer arranque) instala storage seguro con blob vacio', async () => {
    const puts: Blob[] = [];
    installBridge(puts);
    const storage = createSecureSupabaseStorage();
    expect(storage).not.toBeNull();
    expect(await storage!.getItem('sb-proyecto-auth-token')).toBeNull();

    await storage!.setItem('sb-proyecto-auth-token', 'token-inicial');
    expect(puts.at(-1)).toEqual({ 'sb-proyecto-auth-token': 'token-inicial' });
  });

  it('migra claves sb-* del localStorage clasico al blob cifrado y las elimina del origen', async () => {
    window.localStorage.setItem('sb-proyecto-auth-token', 'token-legacy');
    window.localStorage.setItem('sb-proyecto-auth-token-code-verifier', 'verifier-legacy');
    window.localStorage.setItem('otra-clave', 'intocable');
    const puts: Blob[] = [];
    installBridge(puts);

    const storage = createSecureSupabaseStorage();

    expect(storage).not.toBeNull();
    expect(await storage!.getItem('sb-proyecto-auth-token')).toBe('token-legacy');
    expect(await storage!.getItem('sb-proyecto-auth-token-code-verifier')).toBe('verifier-legacy');
    expect(window.localStorage.getItem('sb-proyecto-auth-token')).toBeNull();
    expect(window.localStorage.getItem('sb-proyecto-auth-token-code-verifier')).toBeNull();
    expect(window.localStorage.getItem('otra-clave')).toBe('intocable');
    expect(puts.at(-1)).toEqual({
      'sb-proyecto-auth-token': 'token-legacy',
      'sb-proyecto-auth-token-code-verifier': 'verifier-legacy',
    });
  });

  it('no sobrescribe claves ya presentes en el seed cifrado pero igual limpia el legacy', async () => {
    window.localStorage.setItem('sb-proyecto-auth-token', 'token-legacy-obsoleto');
    const puts: Blob[] = [];
    installBridge(puts, { 'sb-proyecto-auth-token': 'token-cifrado-vigente' });

    const storage = createSecureSupabaseStorage();

    expect(await storage!.getItem('sb-proyecto-auth-token')).toBe('token-cifrado-vigente');
    expect(window.localStorage.getItem('sb-proyecto-auth-token')).toBeNull();
    expect(puts).toEqual([]);
  });

  it('con seed e bridge: get/put/remove persisten el blob completo cifrado', async () => {
    const puts: Blob[] = [];
    installBridge(puts, { 'sb-seed': 'seeded' });
    const storage = createSecureSupabaseStorage();
    expect(storage).not.toBeNull();
    expect(await storage!.getItem('sb-seed')).toBe('seeded');
    expect(await storage!.getItem('ausente')).toBeNull();

    await storage!.setItem('sb-seed', 'rota-do');
    await storage!.setItem('nuevo', 'valor');
    expect(puts.at(-1)).toEqual({ 'sb-seed': 'rota-do', nuevo: 'valor' });

    await storage!.removeItem('nuevo');
    expect(puts.at(-1)).toEqual({ 'sb-seed': 'rota-do' });
    expect(await storage!.getItem('nuevo')).toBeNull();
  });

  it('la sesion se hidrata por IPC sin exponerse en ningun global de la ventana', async () => {
    const win = window as unknown as Record<string, unknown>;
    const puts: Blob[] = [];
    installBridge(puts, { 'sb-seed': 'secreto-consumido' });

    const storage = createSecureSupabaseStorage();

    expect(storage).not.toBeNull();
    expect(await storage!.getItem('sb-seed')).toBe('secreto-consumido');
    for (const key of Object.keys(win)) {
      expect(key.startsWith('supabase')).toBe(false);
    }
  });
});
