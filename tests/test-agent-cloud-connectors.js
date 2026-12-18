'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assert, finish } = require('./helpers/harness');

const cloud = require('../electron/cloud-connector-common');
const google = require('../electron/google-workspace-service');
const microsoft = require('../electron/microsoft-files-service');
const gmail = require('../electron/gmail-service');
const outlook = require('../electron/microsoft-mail-service');
const github = require('../electron/github-service');
const slack = require('../electron/slack-service');
const { nativeToolSpecs, nativeToolContext, runNativeTool } = require('../electron/agent-native-tools');

const TOKEN = 'token-secreto-123';
const SCOPES = {
  google: 'openid https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/gmail.readonly',
  microsoft: 'User.Read Files.ReadWrite Mail.Read',
  github: 'repo read:user workflow',
  slack: 'channels:read chat:write',
};

function setup(routes, scopes = SCOPES, session = {}) {
  const calls = [];
  cloud._setDeps({
    session: {
      getValidTokens: async (provider) => ({ access_token: TOKEN, account: `${provider}@example.com` }),
      loadTokens: (provider) => ({ access_token: TOKEN, account: `${provider}@example.com`, scope: scopes[provider] }),
      ...session,
    },
    fetch: async (url, options = {}, fetchOptions) => {
      calls.push({ url, method: options.method || 'GET', headers: options.headers || {}, body: options.body, retries: fetchOptions.retries });
      for (const [match, handler] of routes) {
        if (match(url, options)) return handler(url, options);
      }
      throw new Error(`ruta inesperada ${url}`);
    },
  });
  return calls;
}

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const has = (text, method = 'GET') => (url, options) => url.includes(text) && (options.method || 'GET') === method;

async function slackPost(params) {
  return slack.run('slack_post', params, { approvedContext: await slack.context('slack_post') });
}

async function rejects(promise) {
  try { await promise; } catch (err) { return err; }
  return null;
}

async function main() {
  const { getProvider } = require('../electron/connections-providers');
  for (const [id, scopes] of [['google', ['https://www.googleapis.com/auth/gmail.compose']], ['microsoft', ['Mail.ReadWrite', 'Mail.Send']]]) {
    const { auth } = getProvider(id);
    assert(JSON.stringify(auth.mail_scopes) === JSON.stringify(scopes) && scopes.every((scope) => !auth.scopes.includes(scope)),
      id + ' mantiene los permisos de correo fuera de la conexión normal');
  }
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-cloud-')));
  try {
    const reads = setup([[has('/spreadsheets/prueba-hoja/values/'), () => json({ range: 'A1', values: [['PRUEBA-42']] })]]);
    const args = { spreadsheet_id: 'prueba-hoja', range: 'A1', account: 'google@example.com' };
    const started = performance.now();
    const approvedContext = await nativeToolContext('gsheets_read', 'bot-prueba', args);
    const read = await runNativeTool('gsheets_read', args, { sessionId: 'bot-prueba', approvedContext });
    console.log(JSON.stringify({
      scenario: 'A', browser_opens: 0, desktop_actions: 0, human_interventions: 0, duplicate_steps: reads.length - 1,
      total_ms: performance.now() - started, human_wait_ms: 0,
    }));
    assert(read.values[0][0] === 'PRUEBA-42' && reads.length === 1, 'lee la hoja con el conector autorizado una sola vez');
    const wrong = await rejects(nativeToolContext('gsheets_read', 'bot-prueba', { ...args, account: 'otra@example.com' }));
    assert(wrong?.code === 'connection_account_mismatch' && reads.length === 1, 'la cuenta equivocada se rechaza antes de consultar');
    const switchedCalls = setup([], SCOPES, {
      getValidTokens: async () => ({ access_token: TOKEN, account: 'otra@example.com' }),
    });
    const switched = await rejects(runNativeTool('gsheets_read', args, { sessionId: 'bot-prueba', approvedContext }));
    assert(switched?.code === 'connection_account_mismatch' && !switchedCalls.length, 'una conexión sustituida no se usa para la lectura');
    const legacy = { access_token: TOKEN, scope: SCOPES.google };
    setup([[has('/spreadsheets/prueba-hoja/values/'), () => json({ range: 'A1', values: [['PRUEBA-42']] })]],
      SCOPES, { loadTokens: () => legacy, getValidTokens: async () => legacy });
    const legacyRead = await google.run('gsheets_read', { spreadsheet_id: 'prueba-hoja', range: 'A1' });
    assert(legacyRead.values[0][0] === 'PRUEBA-42', 'una conexión anterior sin etiqueta de cuenta sigue pudiendo leer');
    for (const [status, code] of [[403, 'connector_blocked'], [405, 'connector_operation_unavailable'], [503, 'connector_temporary_failure']]) {
      const attempts = setup([[has('/spreadsheets/prueba-hoja/values/'), () => json({}, status)]]);
      const failed = await rejects(runNativeTool('gsheets_read', args, { sessionId: 'bot-prueba', approvedContext }));
      assert(failed?.code === code && attempts.length === 1, `la respuesta ${status} se identifica como ${code}`);
    }

    const specs = nativeToolSpecs().filter((spec) => spec.module === 'connections');
    assert(specs.length === 27, 'veintisiete herramientas registradas en Conexiones, incluidas las de pases');
    assert(specs.filter((spec) => spec.gated).map((spec) => spec.name).sort().join() ===
      'excel_update_range,gdrive_upload,gsheets_append,gsheets_update_range,http_request,lease_issue,mail_send,onedrive_upload,slack_post',
      'las escrituras protegidas, los envíos y los pases pasan por la aprobación');

    setup([]);
    const ctx = await google.context('gsheets_update_range');
    assert(ctx.account === 'google@example.com' && ctx.scopes.length === 5, 'el contexto lleva cuenta y permisos concedidos');
    assert(!JSON.stringify(ctx).includes(TOKEN), 'el contexto no contiene el token');
    setup([], SCOPES, { loadTokens: () => null });
    const disconnected = JSON.parse(cloud.connectionErrorResult(await rejects(gmail.context('gmail_search'))));
    assert(disconnected.code === 'connection_required' && disconnected.provider === 'google',
      'el agente recibe el proveedor al faltar una autorización');
    setup([], { ...SCOPES, google: 'openid https://www.googleapis.com/auth/drive.readonly' });
    const missing = JSON.parse(cloud.connectionErrorResult(await rejects(google.context('gsheets_update_range'))));
    assert(missing.code === 'connection_missing_scopes' && missing.provider === 'google' && /spreadsheets/.test(missing.error),
      'sin permiso de escritura se pide reconectar antes de crear una aprobación');
    assert((await google.context('gdrive_search')).account, 'la lectura sigue disponible con drive.readonly');
    setup([], { ...SCOPES, microsoft: 'User.Read' });
    assert(!!(await rejects(microsoft.context('onedrive_get'))), 'OneDrive exige Files.Read o Files.ReadWrite');
    setup([], { ...SCOPES, google: 'openid https://www.googleapis.com/auth/drive.readonly' });
    assert(/gmail/.test((await rejects(gmail.context('gmail_search')))?.message || ''), 'Gmail exige su permiso de solo lectura');

    setup([[has('/gmail/v1/users/me/messages?'), () => json({}, 401)]]);
    const expired = JSON.parse(cloud.connectionErrorResult(await rejects(gmail.run('gmail_search', { query: 'prueba' }))));
    assert(expired.code === 'connection_reauth_required' && expired.provider === 'google', 'un 401 pide reautorizar');
    setup([[has('/gmail/v1/users/me/messages?'), () => json({}, 403)]]);
    assert(cloud.connectionErrorResult(await rejects(gmail.run('gmail_search', { query: 'prueba' }))) === null,
      'un 403 genérico no se convierte en una solicitud de autorización');
    const unavailableCalls = setup([], SCOPES, { getValidTokens: async () => null });
    const unavailable = JSON.parse(cloud.connectionErrorResult(await rejects(gmail.run('gmail_search', { query: 'prueba' }))));
    assert(unavailable.code === 'connection_unavailable' && unavailableCalls.length === 0,
      'un fallo de renovación indica revisar la conexión sin consultar la API con un token inválido');
    assert(!JSON.stringify([disconnected, missing, expired, unavailable]).includes(TOKEN),
      'los errores de conexión no exponen credenciales');

    let calls = setup([
      [has('/gmail/v1/users/me/messages?'), () => json({ messages: [{ id: 'msg01', threadId: 't1' }], nextPageToken: 'p2' })],
      [has('/messages/msg01?format=metadata'), () => json({
        id: 'msg01', threadId: 't1', internalDate: '1700000000000', snippet: 'Hola', labelIds: ['INBOX'],
        payload: { headers: [{ name: 'From', value: 'Banco <banco@example.com>' }, { name: 'Subject', value: 'Estado' }] },
      })],
      [has('/messages/msg01?format=full'), () => json({
        id: 'msg01', threadId: 't1', internalDate: '1700000000000', snippet: 'Hola',
        payload: { mimeType: 'multipart/mixed', headers: [{ name: 'Subject', value: 'Estado' }], parts: [
          { mimeType: 'text/plain', body: { data: Buffer.from('Cuerpo del correo').toString('base64url') } },
          { mimeType: 'application/pdf', filename: 'estado.pdf', body: { attachmentId: 'a1' } },
        ] },
      })],
    ]);
    const foundMail = await gmail.run('gmail_search', { query: 'from:banco', max_results: 5 });
    assert(foundMail.messages[0].subject === 'Estado' && foundMail.messages[0].internal_date === 1_700_000_000_000,
      'la búsqueda devuelve metadatos y fecha interna');
    assert(new URL(calls[0].url).searchParams.get('q') === 'from:banco'
      && calls[0].headers.Authorization === `Bearer ${TOKEN}`, 'la consulta viaja como q y el token solo en la cabecera');
    const mail = await gmail.run('gmail_get', { id: 'msg01' });
    assert(mail.body === 'Cuerpo del correo' && mail.has_attachments === true, 'el cuerpo se lee y el adjunto solo se anuncia');
    assert(!JSON.stringify([foundMail, mail]).includes(TOKEN), 'los correos no contienen el token');
    setup([[has('/messages/msg01?format=full'), () => json({
      id: 'msg01', payload: { mimeType: 'text/plain', body: { data: '!!!' } },
    })]]);
    const invalidBody = await rejects(gmail.run('gmail_get', { id: 'msg01' }));
    assert(/base64url/.test(invalidBody?.message), 'un cuerpo dañado no parece un correo vacío');

    setup([], { ...SCOPES, microsoft: 'User.Read Files.ReadWrite' });
    assert(/Mail.Read/.test((await rejects(outlook.context('outlook_search')))?.message || ''),
      'Microsoft Mail exige su permiso de solo lectura');

    const outlookMessage = {
      id: 'AAMkAD01', conversationId: 'c1', subject: 'Estado', from: { emailAddress: { name: 'Banco', address: 'banco@example.com' } },
      toRecipients: [{ emailAddress: { address: 'yo@example.com' } }], receivedDateTime: '2026-01-01T00:00:00Z',
      bodyPreview: 'Hola', hasAttachments: true, isRead: false,
    };
    calls = setup([
      [has('/me/messages?'), () => json({ value: [outlookMessage] })],
      [has('/me/messages/AAMkAD01?'), () => json({ ...outlookMessage, body: { contentType: 'html', content: '<p>Cuerpo <b>del</b> correo</p>' } })],
    ]);
    const foundOutlook = await outlook.run('outlook_search', { from: 'banco@example.com', since: '2026-01-01T00:00:00Z' });
    assert(foundOutlook.messages[0].subject === 'Estado' && foundOutlook.messages[0].received_ms === Date.parse('2026-01-01T00:00:00Z'),
      'la búsqueda de Microsoft devuelve metadatos y fecha');
    assert(new URL(calls[0].url).searchParams.get('$filter')?.includes('receivedDateTime ge')
      && new URL(calls[0].url).searchParams.get('$filter')?.includes("'banco@example.com'"),
      'la búsqueda filtra por remitente y fecha en Graph');
    assert(new URL(calls[0].url).searchParams.get('$filter')?.startsWith('receivedDateTime ge '),
      'Graph recibe primero la propiedad ordenada y después el remitente');
    const outlookMail = await outlook.run('outlook_get', { id: 'AAMkAD01' });
    assert(outlookMail.body === 'Cuerpo del correo' && outlookMail.has_attachments === true,
      'el cuerpo HTML se convierte a texto y el adjunto solo se anuncia');
    assert(!JSON.stringify([foundOutlook, outlookMail]).includes(TOKEN), 'los correos de Microsoft no contienen el token');
    calls = setup([[has('/me/messages?'), () => json({ value: [outlookMessage] })]]);
    await outlook.run('outlook_search', { from: 'banco@example.com' });
    assert(new URL(calls[0].url).searchParams.get('$filter')?.startsWith('receivedDateTime ge '),
      'filtrar solo por remitente conserva el orden cronológico con un filtro válido en Graph');

    setup([], { ...SCOPES, github: 'read:user' });
    assert(/repo|public_repo/.test((await rejects(github.context('github_run_get')))?.message || ''),
      'GitHub Actions exige su permiso de lectura de repositorios');

    const workflowRun = {
      id: 42, name: 'CI', workflow_id: 7, head_branch: 'main', head_sha: 'abc', event: 'push',
      status: 'completed', conclusion: 'success', html_url: 'https://github.com/acme/app/actions/runs/42',
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:05:00Z', run_attempt: 1,
    };
    calls = setup([
      [has('/repos/acme/app/actions/runs?'), () => json({ workflow_runs: [workflowRun] })],
      [has('/repos/acme/app/actions/runs/42'), () => json(workflowRun)],
    ]);
    const workflowRuns = await github.run('github_workflow_runs', { repo: 'acme/app', limit: 5 });
    assert(workflowRuns.runs[0].id === 42 && workflowRuns.runs[0].conclusion === 'success',
      'las ejecuciones de GitHub devuelven estado y conclusión');
    assert(calls[0].headers.Authorization === `Bearer ${TOKEN}` && calls[0].headers['X-GitHub-Api-Version'] === '2022-11-28',
      'GitHub recibe el token y la versión de API en cabeceras');
    const workflowRunGet = await github.run('github_run_get', { repo: 'acme/app', run_id: '42' });
    assert(workflowRunGet.run.html_url.endsWith('/42') && !JSON.stringify(workflowRunGet).includes(TOKEN),
      'una ejecución concreta se consulta sin secretos');

    calls = setup([
      [has('/drive/v3/files?'), () => json({ files: [{ id: 'abcde1', name: 'datos.xlsx' }], nextPageToken: 'p2' })],
    ]);
    const found = await google.run('gdrive_search', { query: "it's", folder_id: 'folder01', page_size: 500 });
    const query = new URL(calls[0].url).searchParams;
    assert(found.files.length === 1 && found.next_page_token === 'p2', 'la búsqueda devuelve archivos y página siguiente');
    assert(query.get('q').includes("name contains 'it\\'s'") && query.get('q').includes("'folder01' in parents"), 'la consulta escapa el texto y limita la carpeta');
    assert(query.get('pageSize') === '100', 'el tamaño de página se acota');
    assert(calls[0].headers.Authorization === `Bearer ${TOKEN}`, 'el token viaja solo en la cabecera');

    calls = setup([
      [has('/files/abcde1?fields'), () => json({ id: 'abcde1', name: 'datos.csv', mimeType: 'text/csv', size: '5', version: '7' })],
      [has('/files/abcde1?alt=media'), () => new Response('a,b\n1')],
      [has('/files/gdoc01?fields'), () => json({ id: 'gdoc01', name: 'Informe', mimeType: 'application/vnd.google-apps.document', version: '3' })],
      [has('/files/gdoc01/export'), () => new Response('%PDF-1.4')],
    ]);
    const downloaded = await google.run('gdrive_download', { file_id: 'abcde1' }, { dir });
    assert(fs.readFileSync(downloaded.draft_path, 'utf8') === 'a,b\n1' && downloaded.source.version === '7', 'la descarga queda en borradores con su versión');
    assert(path.dirname(downloaded.draft_path) === dir && !('saved_path' in downloaded), 'la descarga es un borrador interno, no un artefacto PDF');
    const exported = await google.run('gdrive_download', { file_id: 'gdoc01' }, { dir });
    assert(exported.draft_name.endsWith('Informe.pdf') && exported.source.exported_as === 'application/pdf', 'un documento de Google se exporta a PDF');
    assert(!JSON.stringify([downloaded, exported]).includes(TOKEN), 'los resultados no contienen el token');

    fs.writeFileSync(path.join(dir, 'salida.pdf'), '%PDF-borrador');
    calls = setup([
      [has('/upload/drive/v3/files?uploadType=resumable', 'POST'), () => new Response('', { status: 200, headers: { location: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=xyz' } })],
      [has('upload_id=xyz', 'PUT'), () => json({ id: 'nuevo01' })],
      [has('/files/nuevo01?fields'), () => json({ id: 'nuevo01', name: 'salida.pdf', version: '1' })],
    ]);
    const created = await google.run('gdrive_upload', { draft: 'salida.pdf', folder_id: 'folder01' }, { dir });
    assert(created.file.id === 'nuevo01' && created.replaced === false, 'el borrador se sube como archivo nuevo');
    assert(JSON.parse(calls[0].body).parents[0] === 'folder01' && calls[1].body.toString() === '%PDF-borrador', 'sube el contenido exacto del borrador a la carpeta elegida');
    calls = setup([[has('/files/viejo01?fields'), () => json({ id: 'viejo01', version: '9' })]]);
    const stale = await rejects(google.run('gdrive_upload', { draft: 'salida.pdf', replace_file_id: 'viejo01', expected_version: '8' }, { dir }));
    assert(/cambió/.test(stale?.message || '') && calls.every((call) => call.method === 'GET'), 'una versión distinta impide reemplazar');
    assert(!!(await rejects(google.run('gdrive_upload', { draft: '../fuera.pdf' }, { dir }))), 'no se sube nada fuera de los borradores');
    calls = setup([
      [has('/upload/drive/v3/files?uploadType=resumable', 'POST'), () => new Response('', { headers: { location: 'https://evil.example.com/upload' } })],
    ]);
    assert(!!(await rejects(google.run('gdrive_upload', { draft: 'salida.pdf' }, { dir }))) && calls.length === 1, 'una sesión de subida fuera de Google se rechaza');

    calls = setup([
      [has('/values/Hoja1!A1%3AB1?valueInputOption', 'PUT'), () => { throw new Error('socket hang up'); }],
      [has('/values/Hoja1!A1%3AB1?valueRender'), () => json({ range: 'Hoja1!A1:B1', values: [['1', 'x']] })],
    ]);
    const reconciled = await google.run('gsheets_update_range', { spreadsheet_id: 'sheet0001', range: 'Hoja1!A1:B1', values: [[1, 'x']] });
    assert(reconciled.reconciled === true && calls.map((call) => call.method).join() === 'PUT,GET' && calls[0].retries === 0,
      'la lectura confirma el cambio antes de que el transporte pueda repetir la escritura');
    calls = setup([
      [has('?valueInputOption', 'PUT'), () => new Response('{"updatedRange":')],
      [has('?valueRenderOption'), () => json({ values: [['distinto']] })],
    ]);
    const unconfirmed = await rejects(google.run('gsheets_update_range', { spreadsheet_id: 'sheet0001', range: 'A1', values: [['nuevo']] }));
    assert(unconfirmed?.uncertain && calls.map((call) => call.method).join() === 'PUT,GET', 'una escritura que no se pudo verificar queda incierta');
    setup([
      [has(':append', 'POST'), () => new Response('error', { status: 503 })],
    ]);
    const lost = await rejects(google.run('gsheets_append', { spreadsheet_id: 'sheet0001', range: 'Hoja1!A:B', values: [['a']] }));
    assert(lost?.uncertain === true, 'un append sin respuesta queda incierto');
    setup([[has(':append', 'POST'), () => new Response('{}', { status: 403 })]]);
    const denied = await rejects(google.run('gsheets_append', { spreadsheet_id: 'sheet0001', range: 'Hoja1!A:B', values: [['a']] }));
    assert(denied && !denied.uncertain && /rechazó/.test(denied.message), 'un rechazo confirmado es un fallo, no una incertidumbre');
    assert(!!(await rejects(google.run('gsheets_update_range', { spreadsheet_id: 'sheet0001', range: 'A1', values: [[{}]] }))), 'valores no escalares se rechazan');

    calls = setup([[has('graph.microsoft.com'), () => json({ value: [], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/next' })]]);
    assert((await microsoft.run('onedrive_search', { query: "o'k" })).next_page.startsWith('https://graph.microsoft.com/'), 'la búsqueda devuelve la página siguiente de Graph');
    assert(calls[0].url.includes(`search(q='${encodeURIComponent("o''k")}')`), 'la búsqueda usa el texto escapado');
    const foreign = await rejects(microsoft.run('onedrive_search', { next_page: 'https://evil.example.com/steal' }));
    assert(!!foreign && calls.length === 1, 'una página siguiente fuera de Graph no recibe el token');

    calls = setup([[has('/me/drive?$select=driveType'), () => json({ driveType: 'personal' })]]);
    const personal = await rejects(microsoft.run('excel_read_range', { item_id: 'item01', worksheet: 'Hoja1', range: 'A1:B2' }));
    assert(/onedrive_download/.test(personal?.message || '') && !calls.some((c) => c.url.includes('/workbook')), 'Excel personal explica el recorrido de descarga y no llama al libro');

    calls = setup([
      [has('/items/item01?$select'), () => json({ id: 'item01', eTag: '"e1"' })],
      [has('/me/drive?$select=driveType'), () => json({ driveType: 'business' })],
      [has('/workbook/createSession', 'POST'), () => json({ id: 'ses1' })],
      [has("range(address=", 'PATCH'), () => json({ address: 'Hoja1!A1:B1' })],
      [has('/workbook/closeSession', 'POST'), () => new Response(null, { status: 204 })],
    ]);
    const updated = await microsoft.run('excel_update_range', { item_id: 'item01', worksheet: 'Hoja1', range: 'A1:B1', values: [[1, 2]], expected_etag: '"e1"' });
    const patch = calls.find((c) => c.method === 'PATCH');
    assert(updated.address === 'Hoja1!A1:B1' && patch.headers['workbook-session-id'] === 'ses1', 'el cambio usa la sesión del libro');
    assert(calls.at(-1).url.endsWith('/workbook/closeSession'), 'la sesión del libro se cierra');
    calls = setup([[has('/items/item01?$select'), () => json({ id: 'item01', eTag: '"e2"' })]]);
    const changed = await rejects(microsoft.run('excel_update_range', { item_id: 'item01', worksheet: 'Hoja1', range: 'A1', values: [[1]], expected_etag: '"e1"' }));
    assert(/cambió/.test(changed?.message || '') && calls.length === 1, 'un libro modificado no se escribe');

    calls = setup([[has('/items/item01/content', 'PUT'), () => new Response('{}', { status: 412 })]]);
    const conflict = await rejects(microsoft.run('onedrive_upload', { draft: 'salida.pdf', replace_item_id: 'item01', expected_etag: '"e1"' }, { dir }));
    assert(calls[0].headers['If-Match'] === '"e1"' && conflict && !conflict.uncertain, 'el reemplazo exige el eTag aprobado y un conflicto no es incierto');
    const sha1 = require('node:crypto').createHash('sha1').update('%PDF-borrador').digest('hex');
    calls = setup([
      [has('/root:/salida.pdf:/content', 'PUT'), () => { throw new Error('timeout'); }],
      [has('/root:/salida.pdf?$select'), () => json({ id: 'item02', file: { hashes: { sha1Hash: sha1.toUpperCase() } } })],
    ]);
    const confirmed = await microsoft.run('onedrive_upload', { draft: 'salida.pdf' }, { dir });
    assert(confirmed.item.reconciled === true && calls[0].url.includes('conflictBehavior=fail'), 'una subida sin respuesta se confirma por su hash y nunca sobrescribe un archivo nuevo');

    setup([], { ...SCOPES, slack: 'chat:write' });
    assert(/channels:read/.test((await rejects(slack.context('slack_channels')))?.message || ''),
      'listar canales exige el permiso de lectura');
    assert(/channels:read/.test((await rejects(slack.context('slack_post')))?.message || ''),
      'publicar exige permiso para verificar el canal');
    setup([], { ...SCOPES, slack: 'channels:read' });
    assert(/chat:write/.test((await rejects(slack.context('slack_post')))?.message || ''),
      'publicar exige el permiso de escritura');
    calls = setup([
      [has('/conversations.list?'), () => json({
        ok: true,
        channels: [{ id: 'C0123456789', name: 'obra', is_member: true, num_members: 4 }, { id: 'D999', name: 'dm' }],
        response_metadata: { next_cursor: 'cur-1' },
      })],
    ]);
    const listed = await slack.run('slack_channels', { limit: 20 });
    assert(listed.channels.length === 1 && listed.channels[0].name === 'obra' && listed.next_cursor === 'cur-1',
      'solo devuelve canales públicos con id válido');
    assert(new URL(calls[0].url).searchParams.get('types') === 'public_channel'
      && calls[0].headers.Authorization === `Bearer ${TOKEN}`, 'la lista pide canales públicos y el token va en la cabecera');
    assert(!JSON.stringify(listed).includes(TOKEN), 'la lista no contiene el token');
    assert(await rejects(slack.run('slack_channels', { cursor: 'cur 1' })), 'un cursor con espacio se rechaza');
    const revoked = setup([[has('/conversations.list?'), () => json({ ok: false, error: 'invalid_auth' })]]);
    const reauth = JSON.parse(cloud.connectionErrorResult(await rejects(slack.run('slack_channels', {}))));
    assert(reauth.code === 'connection_reauth_required' && reauth.provider === 'slack' && revoked.length === 1,
      'una autorización inválida de Slack pide reconectar');
    calls = setup([
      [has('/conversations.info?channel=C0123456789'), () => json({
        ok: true, channel: { id: 'C0123456789', is_channel: true, is_private: false },
      })],
      [has('/chat.postMessage', 'POST'), () => json({ ok: true, channel: 'C0123456789', ts: '1700000000.000100' })],
    ]);
    const posted = await slackPost({ channel: 'C0123456789', text: 'Listo el informe' });
    assert(posted.ts === '1700000000.000100' && JSON.parse(calls[1].body).text === 'Listo el informe',
      'el mensaje publicado es el texto indicado');
    assert(!JSON.stringify(posted).includes(TOKEN), 'la publicación no contiene el token');
    const direct = setup([[has('/chat.postMessage', 'POST'), () => json({ ok: true })]]);
    assert(await rejects(slackPost({ channel: 'D0123456789', text: 'hola' })) && direct.length === 0,
      'no publica en un mensaje directo');
    const privateChannel = setup([
      [has('/conversations.info?channel=C0123456789'), () => json({
        ok: true, channel: { id: 'C0123456789', is_channel: true, is_private: true },
      })],
    ]);
    assert(/canales públicos/.test((await rejects(slackPost({ channel: 'C0123456789', text: 'hola' })))?.message || '')
      && privateChannel.length === 1, 'no publica en un canal privado con prefijo C');
    setup([[has('/conversations.info?channel=C0123456789'), () => json({ ok: false, error: 'channel_not_found' })]]);
    const missingChannel = await rejects(slackPost({ channel: 'C0123456789', text: 'hola' }));
    assert(cloud.connectionErrorResult(missingChannel) === null && /channel_not_found/.test(missingChannel?.message || ''),
      'un canal inexistente no se convierte en reautorización');
    const publicChannel = { id: 'C0123456789', is_channel: true, is_private: false };
    let accessToken = TOKEN;
    const replaced = setup([
      [has('/conversations.info?'), () => {
        accessToken = 'otra-autorizacion';
        return json({ ok: true, channel: publicChannel });
      }],
    ], SCOPES, { getValidTokens: async () => ({ access_token: accessToken }) });
    const reconnected = await rejects(slackPost({ channel: publicChannel.id, text: 'hola' }));
    assert(/nueva aprobación/.test(reconnected?.message || '') && replaced.length === 1,
      'una reconexión después de verificar el canal invalida la aprobación antes del POST');
    const lostSlackResponse = setup([
      [has('/conversations.info?'), () => json({ ok: true, channel: publicChannel })],
      [has('/chat.postMessage', 'POST'), () => { throw new Error('socket closed'); }],
    ]);
    const uncertain = await rejects(slackPost({ channel: publicChannel.id, text: 'hola' }));
    assert(uncertain?.uncertain === true && lostSlackResponse.filter((call) => call.method === 'POST').length === 1,
      'perder la respuesta de publicación deja el resultado incierto sin repetir el POST');
  } finally {
    cloud._setDeps(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  finish();
}

main().catch((err) => { console.error(err); process.exit(1); });
