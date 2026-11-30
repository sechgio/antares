const assert = require('node:assert/strict');
const { test } = require('node:test');
const { corsHeaders } = require('../supabase/functions/_shared/cors.ts');

const supabaseUrl = 'https://project.supabase.co';
const extraOrigin = 'https://admin.example.test';
const env = {
  SUPABASE_URL: supabaseUrl,
  SUPABASE_ALLOWED_ORIGINS: `null, ${extraOrigin}`,
};
globalThis.Deno = { env: { get: (name) => env[name] } };

function responseHeaders(origin) {
  const headers = origin === undefined ? {} : { Origin: origin };
  return new Headers(corsHeaders(new Request(`${supabaseUrl}/functions/v1/admin-create-user`, { headers })));
}

test('opaque origins never receive ACAO, even when configured in the allowlist', () => {
  assert.equal(responseHeaders('null').get('Access-Control-Allow-Origin'), null);
});

test('missing and unlisted origins do not receive ACAO', () => {
  for (const origin of [undefined, 'https://unlisted.example.test', '*']) {
    const headers = responseHeaders(origin);
    assert.equal(headers.get('Access-Control-Allow-Origin'), null);
    assert.equal(headers.get('Vary'), 'Origin');
  }
});

test('requests from allowed origins keep their CORS headers', () => {
  for (const origin of ['http://localhost:5173', supabaseUrl, extraOrigin]) {
    const headers = responseHeaders(origin);
    assert.equal(headers.get('Access-Control-Allow-Origin'), origin);
    assert.equal(headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
    assert.equal(headers.get('Access-Control-Allow-Headers'), 'authorization, x-client-info, apikey, content-type');
    assert.equal(headers.get('Vary'), 'Origin');
  }
});
