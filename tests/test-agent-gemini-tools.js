'use strict';

const assert = require('node:assert/strict');
const { providerTransport, ensureProvider } = require('../electron/agent-provider-registry');
const { shared } = require('../electron/agent-shared');
const { authBaseUrl, modelApis } = require('../electron/agent-model-transport');

const root = 'https://generativelanguage.googleapis.com/v1beta';
const info = { style: 'openai_chat', base_url: root + '/openai' };
assert.equal(authBaseUrl(true, info, info), undefined);
assert.equal(authBaseUrl(false, info, info), info.base_url);
assert.throws(() => authBaseUrl(true, info, { ...info, base_url: 'https://example.org' }), /cambió/);
assert.throws(() => authBaseUrl(true, info, { ...info, style: 'openai_responses' }), /cambió/);
async function testModelApis() {
  const load = (name) => ({ name });
  assert.deepEqual(await modelApis(new Set(['one']), load), { name: 'one' });
  assert.deepEqual(await modelApis(new Set(['one', 'two']), load), { one: { name: 'one' }, two: { name: 'two' } });
  const aiOpenai = await import('@earendil-works/pi-ai/api/openai-completions.lazy');
  const providers = new Map();
  shared.deps = { aiOpenai, bridge: async (_, { provider }) => ({ ...info, provider, custom: true }) };
  shared.state = {
    models: {
      setProvider: (record) => providers.set(record.id, record),
      getModel: (provider, id) =>
        providers
          .get(provider)
          ?.getModels()
          .find((model) => model.id === id),
    },
  };
  const gemma = 'gemma-3-27b-it';
  for (const first of [gemma, ids[0]]) {
    const provider = 'mixed-' + first;
    for (const id of [first, gemma, ids[0], ids[1], first]) await ensureProvider(provider, id);
    const models = shared.state.models;
    assert.equal(models.getModel(provider, gemma).api, 'openai-completions');
    assert.equal(models.getModel(provider, gemma).baseUrl, info.base_url);
    assert.equal(models.getModel(provider, ids[0]).api, 'google-generative-ai');
    assert.equal(models.getModel(provider, ids[1]).baseUrl, root);
    assert.equal((await providers.get(provider).auth.apiKey.resolve()).auth.baseUrl, undefined);
  }
  console.log('Gemini y Gemma conservan sus rutas en ambos órdenes de registro');
}
testModelApis().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
const ids = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
for (const order of [
  [...ids, 'gemma-3-27b-it'],
  ['gemma-3-27b-it', ...ids],
]) {
  const routes = new Map(order.map((id) => [id, providerTransport(info, id)]));
  assert.equal(routes.get(ids[0]).api, 'google-generative-ai');
  assert.equal(routes.get(ids[1]).url, root);
  assert.deepEqual(routes.get('gemma-3-27b-it'), { api: 'openai-completions', url: info.base_url });
}
for (const suffix of ['', '/']) {
  const transport = providerTransport({ ...info, base_url: info.base_url + suffix }, ids[0]);
  assert.deepEqual(transport, { api: 'google-generative-ai', url: root });
}
for (const base_url of [
  'https://generativelanguage.googleapis.com.invalid/v1beta/openai',
  info.base_url + '/proxy',
  'http://localhost:8080/v1',
]) {
  assert.deepEqual(providerTransport({ ...info, base_url }, ids[0]), { api: 'openai-completions', url: base_url });
}
assert.equal(providerTransport(info, 'other').api, 'openai-completions');
assert.equal(providerTransport({ ...info, style: 'openai_responses' }, ids[1]).api, 'openai-responses');
