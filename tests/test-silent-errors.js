const assert = require('node:assert/strict');
const { test } = require('node:test');
const { stubModule } = require('./helpers/harness');
const { inspect } = require('../scripts/silent-errors');

test('detects empty handlers, fallbacks, fake data and false success', () => {
  const kinds = (code) => inspect('example.ts', code).map(([, kind]) => kind);
  assert.deepEqual(kinds('try { save() } catch (err) { /* ignored */ }'), ['empty']);
  assert.deepEqual(kinds('try { save() } catch (err) { void err; }'), ['empty']);
  assert.deepEqual(kinds('save().catch((err) => { void err; return false })'), ['promise-fallback']);
  assert.deepEqual(kinds('try { save() } catch (err) { void report(err); }'), []);
  assert.deepEqual(kinds('save().catch(() => undefined)'), ['promise-discard']);
  assert.deepEqual(kinds('for (;;) { try { save() } catch { continue } }'), ['continue']);
  assert.deepEqual(kinds('read().then(done, () => [])'), ['promise-fallback']);
  assert.deepEqual(kinds('try { save() } catch { return { success: true } }'), ['false-success']);
  assert.deepEqual(kinds('return mockData'), ['mock']);
  assert.deepEqual(kinds('try { save() } catch (err) { throw err }'), []);
  assert.deepEqual(kinds('const example = "catch {}"; save().catch(showError)'), []);
});

test('Google cleans up locally and reports a failed revocation or spreadsheet read', async () => {
  let response;
  const cleared = [];
  let current = true;
  stubModule('electron/autoimg-user-store.js', {
    loadTokens: () => ({ access_token: 'fixture' }),
    saveTokens: () => {
      throw new Error('storage unavailable');
    },
    clearTokensForUserKey: (key) => cleared.push(key),
    loadSheetConfig: () => ({ sheet_id: '1AbCdEfGhIjKlMnOpQrSt' }),
  });
  stubModule('electron/autoimg-user-scope.js', {
    setActiveUser: () => 'fixture',
    clearActiveUser: () => { current = false; },
    getActiveEmail: () => null,
    normalizeEmail: (email) => email,
    onActiveUserChange: () => () => {},
  });
  stubModule('electron/google-session.js', {
    captureAuthSession: () => 'current',
    isAuthSessionCurrent: (session) => current && session === 'current',
    assertAuthSessionCurrent: (session) => {
      assert.equal(session, 'current');
      if (!current) throw new Error('session changed');
    },
    sessionStoreKey: (session) => session,
    getValidTokens: async () => ({ access_token: 'fixture' }),
  });
  stubModule('electron/autoimg-google-fetch.js', { fetchWithRetry: async () => response() });
  stubModule('electron/google-api-fetch.js', { googleApiFetch: async () => response() });
  const sheets = require('../electron/google-sheets-service');
  response = () => {
    throw new Error('offline');
  };
  await assert.rejects(sheets.revokeAuth(), /revocación/);
  await assert.rejects(sheets.getAuthStatus(), /session changed/);
  current = true;
  await assert.rejects(sheets.restorePersistedSheet(), /offline/);
  assert.equal((await sheets.getAuthStatus()).unreachable, true);
  response = () => new Response('', { status: 503 });
  await assert.rejects(sheets.revokeAuth(), /revocación/);
  response = () => new Response('');
  assert.equal((await sheets.revokeAuth()).success, true);
  assert.deepEqual(cleared, ['current', 'current', 'current']);
  current = true;
  response = () => Response.json({ email: 'fixture@example.test' });
  await assert.rejects(sheets.getAuthStatus(), /storage unavailable/);
});

test('AutoIMG reports failed writes after an export and does not save an unverified destination', async () => {
  let offline = true;
  const saves = [];
  const notices = [];
  function persist() {
    if (offline) throw new Error('offline');
  }
  stubModule('electron/autoimg-user-store.js', {
    saveRenameDest: (id) => {
      saves.push(id);
      persist();
    },
    saveLocalFolders: persist,
  });
  stubModule('electron/autoimg-notify.js', {
    emit: () => {},
    emitError: (code) => notices.push(code),
  });
  stubModule('electron/google-sheets-service.js', {
    readRange: async (range) => ({ values: range.startsWith('BD_IMG') ? [] : [['folder', 'id']] }),
    appendRow: persist,
    writeRange: persist,
  });
  stubModule('electron/autoimg-sheet-config.js', {
    ensureSheetId: async () => 'sheet',
    tryUpsertConfigValues: async () => ({ persisted: true }),
  });
  stubModule('electron/google-drive-service.js', {
    assertDriveFolder: async (id) => {
      if (id === 'invalid') throw new Error('unknown folder');
      return { folder_id: id, name: 'folder' };
    },
  });
  stubModule('electron/autoimg-operations.js', {
    operationState: {},
    throwIfCancelled: () => {},
    runLocked: (_, run) => run(),
  });
  stubModule('electron/autoimg-scan-sync.js', {
    nowStamp: () => 'now',
    scanAllCore: async () => ({ results: { nis_results: [] } }),
  });
  stubModule('electron/app-log.js', { appendLogEvent: () => {} });
  const folders = require('../electron/autoimg-folders');
  folders.persistFoldersLocal([]);
  await folders.markFolderErrorsInSheet([{ folder_id: 'id', error: 'failed' }]);
  assert.deepEqual(notices, ['FOLDERS_CACHE_FAILED', 'FOLDERS_REPORT_FAILED']);
  const { renameExport } = require('../electron/autoimg-rename-export');
  await assert.rejects(renameExport({ dest_folder_id: 'invalid' }), /unknown folder/);
  assert.deepEqual(saves, []);
  const partial = await renameExport({ dest_folder_id: 'valid' });
  assert.equal(partial.partial, true);
  assert.match(partial.warning, /destino.*historial/);
  offline = false;
  assert.equal((await renameExport({ dest_folder_id: 'valid' })).partial, false);
});

test('Spotify rejects unreadable responses and preserves a genuine 204', async () => {
  let response;
  stubModule('electron/cloud-connector-common.js', { bearerRequest: async () => response });
  stubModule('electron/spotify-session.js', { API_BASE: 'https://example.test' });
  const client = require('../electron/spotify-client');
  for (const body of ['{bad', '', '<html>error</html>']) {
    response = new Response(body, { headers: { 'content-type': 'application/json' } });
    await assert.rejects(client.getPlaybackState(), /Spotify/);
  }
  response = new Response(null, { status: 204 });
  assert.equal((await client.getPlaybackState()).empty, true);
  response = Response.json({ is_playing: true });
  assert.equal((await client.getPlaybackState()).is_playing, true);
});
