'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const cloud = require('../electron/cloud-connector-common');
const { pollMail } = require('../electron/agent-mail-watcher');
const { pollDrive } = require('../electron/agent-drive-watcher');

test('el conector corta la lectura si cambió la cuenta y desactiva las redirecciones', async (t) => {
  let account = 'otra';
  let calls = 0;
  cloud._setDeps({
    session: { getValidTokens: async () => ({ account, access_token: 'prueba' }) },
    fetch: async (_url, options) => {
      calls++;
      assert.equal(options.redirect, 'error');
      return new Response('{}');
    },
  });
  t.after(() => cloud._setDeps(null));
  const read = () =>
    cloud.request('google', 'Google', 'https://gmail.googleapis.com/', undefined, { account: 'cuenta' });
  await assert.rejects(read(), (err) => err.code === 'connection_unavailable');
  assert.equal(calls, 0);
  account = 'cuenta';
  assert.deepEqual(await read(), {});
  assert.equal(calls, 1);
});

test('Gmail intersecta messagesAdded con la query paginada y avanza historyId', async (t) => {
  const trigger = { provider: 'google', query: 'from:ventas@example.com subject:pedido' };
  const request = t.mock.method(cloud, 'request', async (_provider, _name, link, _options, { account }) => {
    assert.equal(account, 'cuenta');
    const { pathname, searchParams } = new URL(link);
    if (pathname.endsWith('/profile')) return { historyId: '100' };
    if (pathname.endsWith('/history')) {
      if (searchParams.get('startHistoryId') === '102') return { historyId: '103' };
      assert.equal(searchParams.get('startHistoryId'), '100');
      assert.equal(searchParams.get('historyTypes'), 'messageAdded');
      return searchParams.has('pageToken')
        ? { historyId: '102', history: [{ messagesAdded: [{ message: { id: 'match1' } }] }] }
        : {
            historyId: '101',
            nextPageToken: 'hist2',
            history: [{ messagesAdded: [{ message: { id: 'miss1' } }, { message: { id: 'match1' } }] }],
          };
    }
    if (pathname.endsWith('/messages')) {
      assert.equal(searchParams.get('q'), trigger.query);
      return searchParams.has('pageToken')
        ? { messages: [{ id: 'match1' }] }
        : { messages: [{ id: 'antiguo' }], nextPageToken: 'search2' };
    }
    assert.ok(pathname.endsWith('/messages/match1'));
    return { id: 'match1', labelIds: ['INBOX'], payload: { headers: [{ name: 'Subject', value: 'Pedido' }] } };
  });
  const baseline = await pollMail(trigger, null, 'cuenta');
  assert.deepEqual(baseline, { cursor: '100', items: [] });
  const result = await pollMail(trigger, baseline.cursor, 'cuenta');
  assert.equal(result.cursor, '102');
  assert.deepEqual(
    result.items.map(({ id, subject }) => [id, subject]),
    [['match1', 'Pedido']],
  );
  assert.deepEqual(await pollMail(trigger, result.cursor, 'cuenta'), { cursor: '103', items: [] });
  assert.equal(request.mock.callCount(), 7);
});

test('Outlook aplica el filtro al asunto, sigue deltaLink y rechaza saltos de origen', async (t) => {
  const start = Date.parse('2026-01-01T00:00:00Z');
  const base = "https://graph.microsoft.com/v1.0/me/mailfolders('AQMkADN=')/messages/delta";
  const trigger = { provider: 'microsoft', query: 'pedido' };
  const request = t.mock.method(cloud, 'request', async (_provider, _label, url, { headers }) => {
    assert.match(headers.Prefer, /ImmutableId/);
    const params = new URL(url).searchParams;
    if (params.has('$deltatoken')) return { '@odata.deltaLink': url, value: [] };
    if (params.has('$skiptoken'))
      return {
        '@odata.deltaLink': base + '?$deltatoken=done',
        value: [{ id: 'removed', '@removed': { reason: 'deleted' } }],
      };
    assert.equal(params.get('changeType'), 'created');
    const message = (id, subject, time = start + 1) => ({
      id,
      subject,
      receivedDateTime: new Date(time).toISOString(),
    });
    return {
      '@odata.nextLink': base + '?$skiptoken=next',
      value: [
        message('yes', 'Nuevo PEDIDO'),
        message('no', 'Informe'),
        message('old', 'Pedido', start - 1),
        message('removed', 'Pedido'),
      ],
    };
  });
  const result = await pollMail(trigger, null, 'cuenta', start);
  assert.deepEqual(
    result.items.map(({ id }) => id),
    ['yes'],
  );
  assert.equal(result.cursor.link, base + '?$deltatoken=done');
  assert.equal((await pollMail(trigger, result.cursor, 'cuenta', start)).items.length, 0);
  await assert.rejects(pollMail(trigger, { link: 'https://otro.example/delta' }, 'cuenta', start), /Cursor/);
  assert.equal(request.mock.callCount(), 3);
});

for (const provider of ['google', 'microsoft']) {
  test(`${provider}: compara la carpeta paginada y omite subcarpetas y archivos conocidos`, async (t) => {
    let added = false;
    const graph = 'https://graph.microsoft.com/v1.0/me/drive/items/folder123/children?$skiptoken=page2';
    const item = (id, folder = false) =>
      provider === 'google'
        ? { id, name: id, mimeType: folder ? 'application/vnd.google-apps.folder' : 'text/plain' }
        : { id, name: id, ...(folder ? { folder: {} } : { file: {} }) };
    t.mock.method(cloud, 'request', async (_provider, _label, url, _options, flags) => {
      assert.equal(flags.account, 'cuenta');
      const page2 = /page2/.test(url);
      const files = page2 ? (added ? [item('nuevo')] : []) : [item('anterior'), item('carpeta', true)];
      return provider === 'google'
        ? { files, nextPageToken: page2 ? null : 'page2' }
        : { value: files, '@odata.nextLink': page2 ? null : graph };
    });
    const trigger = { provider, folder_id: 'folder123' };
    const initial = await pollDrive(trigger, null, 'cuenta');
    assert.deepEqual(initial, { cursor: ['anterior'], items: [] });
    added = true;
    const result = await pollDrive(trigger, initial.cursor, 'cuenta');
    assert.deepEqual(result.items, [{ id: 'nuevo', name: 'nuevo' }]);
    assert.deepEqual((await pollDrive(trigger, result.cursor, 'cuenta')).items, []);
  });
}

test('Gmail no sustituye un cursor vencido por una línea base que omita correos', async (t) => {
  const request = t.mock.method(cloud, 'request', async (_provider, _name, url) => {
    assert.equal(new URL(url).searchParams.get('startHistoryId'), '100');
    throw Object.assign(new Error('Cursor no disponible'), { status: 404 });
  });
  await assert.rejects(pollMail({ provider: 'google', query: 'pedido' }, '100', 'cuenta'), {
    code: 'external_trigger_cursor_expired',
  });
  assert.equal(request.mock.callCount(), 1);
});
