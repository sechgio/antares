const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const { evictModule, makeTempDir, stubModule } = require('./helpers/harness');
const { loadIpcRouter } = require('./helpers/ipc-router');

test('the packaged router forwards only the two admin operations to the configured project', async (t) => {
  const appPath = makeTempDir('antares-supabase-admin-');
  const dist = path.join(appPath, 'frontend', 'dist');
  mkdirSync(dist, { recursive: true });
  const url = 'https://configured.example.test';
  writeFileSync(path.join(dist, 'supabase-admin.json'), JSON.stringify({ url }));
  const handlers = new Map();
  const frame = { url: pathToFileURL(path.resolve(__dirname, '..', 'frontend/dist/index.html')).href };
  const sender = { id: 1, mainFrame: frame };
  const event = { sender, senderFrame: frame };
  const calls = [];
  const appendLogEvent = t.mock.fn();
  stubModule('electron/app-log', { appendLogEvent });
  t.after(() => evictModule('electron/app-log'));
  const router = loadIpcRouter({
    electron: {
      app: { isPackaged: true, getAppPath: () => appPath },
      ipcMain: { handle: (channel, callback) => handlers.set(channel, callback) },
      net: {
        fetch: async (destination, options) => {
          calls.push({ destination, options });
          return Response.json({ success: true });
        },
      },
    },
    windowManager: { getMainWindow: () => ({ webContents: sender }), getIsDev: () => false },
  });

  router.registerIpcHandlers();
  const invoke = handlers.get('ipc-call');
  const method = 'supabase_admin_invoke';
  const params = { function_name: 'admin-create-user', authorization: 'Bearer user-token', api_key: 'public-key' };
  const createBody = JSON.stringify({ email: 'user@example.test', password: 'fixture-password' });
  const deleteBody = JSON.stringify({ user_id: 'new-user' });

  await assert.rejects(() => invoke(event, method, { ...params, body: createBody, url }), /VALIDATION_ERROR/);
  await assert.rejects(
    () => invoke(event, method, { ...params, body: createBody, function_name: 'other-function' }),
    /VALIDATION_ERROR/,
  );
  await assert.rejects(
    () => invoke({ ...event, senderFrame: { ...frame, parent: frame } }, method, { ...params, body: createBody }),
    /untrusted sender frame/,
  );
  assert.equal(calls.length, 0);

  const created = await invoke(event, method, { ...params, body: createBody });
  const deleted = await invoke(event, method, { ...params, body: deleteBody, function_name: 'admin-delete-user' });
  assert.deepEqual(created, {
    status: 200,
    body: '{"success":true}',
    content_type: 'application/json',
    relay_error: null,
  });
  assert.deepEqual(deleted, created);
  assert.deepEqual(
    calls.map(({ destination }) => destination),
    [`${url}/functions/v1/admin-create-user`, `${url}/functions/v1/admin-delete-user`],
  );
  assert.deepEqual(
    calls.map(({ options }) => options.body),
    [createBody, deleteBody],
  );
  for (const { options } of calls) {
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.deepEqual(options.headers, {
      Authorization: params.authorization,
      apikey: params.api_key,
      'Content-Type': 'application/json',
    });
  }
  assert.ok(appendLogEvent.mock.callCount() > 0);
  const logged = JSON.stringify(appendLogEvent.mock.calls.map((call) => call.arguments));
  assert.doesNotMatch(logged, /fixture-password|user-token|public-key/);
});
