const path = require('node:path');
const { app, net } = require('electron');

const SUPABASE_ADMIN_METHODS = new Set(['supabase_admin_invoke']);

async function handleSupabaseAdminCall(method, params) {
  if (!SUPABASE_ADMIN_METHODS.has(method)) return { handled: false };

  const { url } = require(path.join(app.getAppPath(), 'frontend', 'dist', 'supabase-admin.json'));
  const base = new URL(url);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('Invalid packaged Supabase URL');
  }

  const endpoint = new URL('functions/v1/' + params.function_name, base.href.replace(/\/?$/, '/'));
  const headers = {
    Authorization: params.authorization,
    apikey: params.api_key,
    'Content-Type': 'application/json',
    ...(params.client_info ? { 'x-client-info': params.client_info } : {}),
  };
  const response = await net.fetch(endpoint.href, {
    method: 'POST',
    headers,
    body: params.body,
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  return {
    handled: true,
    result: {
      status: response.status,
      body: await response.text(),
      content_type: response.headers.get('content-type'),
      relay_error: response.headers.get('x-relay-error'),
    },
  };
}

module.exports = { SUPABASE_ADMIN_METHODS, handleSupabaseAdminCall };
