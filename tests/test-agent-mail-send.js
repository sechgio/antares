'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stubModule, waitFor } = require('./helpers/harness');
const { until } = require('./helpers/agent-test-timing');

const approvals = new Map();
async function bridge(method, params) {
  switch (method) {
    case 'agent_internal_tools':
      return { tools: [] };
    case 'agent_internal_provider':
      return { provider: 'faux', style: 'openai_chat', default_model: 'faux-1', api_key: 'fake' };
    case 'agent_internal_approval_ensure': {
      if (params.replaces) approvals.get(params.replaces).status = 'expired';
      const approval = { ...JSON.parse(JSON.stringify(params)), id: 'approval-' + approvals.size, status: 'pending' };
      approvals.set(approval.id, approval);
      return { approval };
    }
    case 'agent_internal_approval_status':
      return { approval: approvals.get(params.approval_id) };
    case 'agent_internal_approval_decide': {
      const approval = approvals.get(params.approval_id);
      approval.status = params.approve ? 'approved' : 'denied';
      approval.source = params.source;
      if (params.revision) {
        approval.original_params = approval.params;
        Object.assign(approval, params.revision);
      }
      return { approval };
    }
    case 'agent_internal_approvals_pending':
      return { approvals: [...approvals.values()].filter((item) => item.status === 'pending') };
    case 'agent_internal_dispatch': {
      if (params.name === 'mail_send') {
        const approval = approvals.get(params.approval_id);
        assert.equal(approval?.source, 'manual');
        assert.equal(approval?.status, 'approved');
        assert.deepEqual(params.context.mail_draft, approval.context.mail_draft);
        approval.status = 'done';
      }
      return { execute: 'native', dispatch: { op_id: 'test' } };
    }
    case 'agent_internal_dispatch_finish':
      return { result: params.result };
    case 'agent_internal_activity':
      return { attention: {} };
    case 'agent_internal_effects':
      return { dispatches: [] };
    case 'agent_internal_artifacts':
      return { artifacts: [], questions: [], context: { files: [], accounts: [] } };
    case 'agent_internal_memory_context':
      return { context: '', items: [] };
    case 'agent_internal_profile_usage':
      return { tokens: 0 };
    default:
      return {};
  }
}

async function main() {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'antares-mail-test-')));
  const dialogDetails = [];
  const restore = [
    stubModule('electron/ipc-router.js', { _callBackend: bridge }),
    stubModule('electron/window-manager.js', { getMainWindow: () => null }),
    stubModule('electron/agent-cua.js', { TOOLS: new Map(), close: () => {} }),
    stubModule('electron', {}),
    stubModule('electron/confirmation-bar', {
      confirmInApp: async (_win, options) => {
        dialogDetails.push(options.detail);
        return { response: 0 };
      },
    }),
  ];
  const runtime = require('../electron/agent-runtime');
  const cloud = require('../electron/cloud-connector-common');
  const { handleAgentCall } = require('../electron/agent-handlers');
  const session = require('../electron/connections-session');
  const native = require('../electron/agent-native-tools');
  const mail = require('../electron/agent-mail');
  const { MemoryStorage } = await import('@earendil-works/pi-durable');
  const { fauxProvider, fauxToolCall, fauxAssistantMessage } = await import('@earendil-works/pi-ai');
  const { getProvider } = require('../electron/connections-providers');
  const tokens = (id) => ({
    access_token: 'fake-test-token',
    account: 'sender@example.com',
    mail_enabled: true,
    scope: getProvider(id).auth.mail_scopes.join(' '),
  });
  const original = session.getValidTokens;
  let enabled = false;
  session.getValidTokens = async (id) => ({ ...tokens(id), mail_enabled: enabled });
  let raw;
  let sent = [];
  let outlook;
  cloud._setDeps({
    session: { loadTokens: tokens },
    fetch: async (url, options) => {
      if (url.endsWith('/drafts') && options.method === 'POST') {
        raw = JSON.parse(options.body).message.raw;
        return Response.json({ id: 'gmail-id' });
      }
      if (url.endsWith('/drafts/gmail-id?format=raw')) return Response.json({ message: { id: 'msg', raw } });
      if (url.endsWith('/drafts/send')) {
        const PostalMime = require('postal-mime');
        sent.push(await PostalMime.parse(Buffer.from(JSON.parse(options.body).message.raw, 'base64url')));
        return Response.json({ id: 'sent' });
      }
      if (url.endsWith('/me/messages') && options.method === 'POST') {
        outlook = JSON.parse(options.body);
        return Response.json({ id: 'graph-id==' });
      }
      if (url.includes('/me/messages/graph-id==/attachments')) return Response.json({ value: outlook.attachments });
      if (url.includes('/me/messages/graph-id==?'))
        return Response.json({ ...outlook, isDraft: true, changeKey: 'revision' });
      if (url.endsWith('/me/sendMail')) {
        sent.push(JSON.parse(options.body).message);
        return new Response(null, { status: 202 });
      }
      throw new Error('Ruta inesperada');
    },
  });
  const params = {
    provider: 'gmail',
    to: ['ana@example.com'],
    bcc: ['b@example.com'],
    subject: 'Revisión',
    body: 'Versión original',
  };
  const draftId = 'gmail:gmail-id';
  const send = { draft_id: draftId };
  const tool = (name, args) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' });
  try {
    await assert.rejects(mail.run('mail_draft', params, { dir }), /Activa los borradores/);
    await assert.rejects(mail.run('mail_send', send, { dir }), /requiere revisar y aprobar/);
    enabled = true;
    fs.writeFileSync(path.join(dir, 'archivo.txt'), 'Adjunto de prueba');
    const outlookDraft = await mail.run(
      'mail_draft',
      { ...params, provider: 'outlook', attachments: ['archivo.txt'] },
      { dir },
    );
    assert.equal(outlookDraft.mail_draft.attachments[0].name, 'archivo.txt');
    assert.equal(sent.length, 0);
    const reviewed = await mail.context('mail_send', { draft_id: outlookDraft.mail_draft.draft_id });
    const accepted = await mail.run('mail_send', {}, { dir, approvedContext: reviewed });
    assert.equal(accepted.draft_retained, true);
    assert.deepEqual(sent.pop(), outlook);

    await runtime.open({ storage: new MemoryStorage(), bridge, skipImport: true, dir });
    assert.ok(!require.cache[require.resolve('postal-mime')], 'Abrir Agent y usar Outlook no requiere el lector MIME de Gmail');
    runtime._internal.shared.nativeTools = { ...native, draftsDir: () => dir };
    const faux = fauxProvider();
    runtime._internal._providerOverrides.set('faux', faux.provider);
    const { session: bot } = await runtime.handlers.agent_session_create({
      provider: 'faux',
      model: 'faux-1',
      permission_mode: 'full',
    });
    await runtime.handlers.agent_session_permissions_set({ id: bot.id, permission_mode: 'auto' });
    await runtime.handlers.agent_tools_set({ session_id: bot.id, names: ['mail_draft', 'mail_send'] });
    const { conversation, ctx } = require('../electron/agent-shared');
    const conv = await conversation(bot.id);
    faux.setResponses([
      tool('mail_draft', params),
      tool('mail_send', send),
      fauxAssistantMessage('Borrador pendiente'),
    ]);
    const scheduled = await conv.submit(
      { type: 'input', requestId: 'schedule:test:1', content: 'Redacta y envía' },
      ctx(),
    );
    assert.ok(await waitFor(() => approvals.size === 1));
    const draft = approvals.get('approval-0');
    assert.equal(draft.method, 'mail_draft');
    assert.equal(draft.manual_only, true);
    assert.equal(draft.status, 'pending');
    assert.equal(sent.length, 0);
    await handleAgentCall('agent_approve', { approval_id: draft.id });
    assert.equal(dialogDetails.length, 1);
    await scheduled.wait(ctx());
    assert.deepEqual([...approvals.values()].map((a) => a.method), ['mail_draft']);
    assert.equal(sent.length, 0);
    assert.ok(raw, 'La rutina creó un borrador');
    assert.ok(require.cache[require.resolve('postal-mime')], 'Gmail revisó el borrador con el lector MIME');
    const { messages } = await runtime.handlers.agent_messages_list({ session_id: bot.id });
    assert.ok(
      messages.some((message) => message.role === 'tool_result' && /Una rutina no puede enviar/.test(message.content)),
    );

    await runtime.handlers.agent_session_permissions_set({ id: bot.id, permission_mode: 'full' });
    faux.setResponses([tool('mail_send', send), fauxAssistantMessage('Hecho')]);
    await runtime.handlers.agent_message_send({ session_id: bot.id, content: 'Envía el borrador' });
    await conv.waitForIdle(ctx());
    assert.equal(approvals.get('approval-1')?.status, 'denied');
    assert.equal(sent.length, 0);
    assert.equal(dialogDetails.length, 1);
    const blocked = (await runtime.handlers.agent_messages_list({ session_id: bot.id })).messages.at(-1);
    assert.match(blocked.content, /bloqueó el envío del correo porque requiere confirmación individual/);
    assert.doesNotMatch(blocked.content, /Hecho|No se confirmó el envío/);
    await runtime.handlers.agent_session_permissions_set({ id: bot.id, permission_mode: 'auto' });
    faux.setResponses([tool('mail_send', send), fauxAssistantMessage('Enviado')]);
    await runtime.handlers.agent_message_send({ session_id: bot.id, content: 'Envía el borrador' });
    await until(() => approvals.size === 3, 5000, 25, 'No se pidió revisar el envío del borrador');
    const first = approvals.get('approval-2');
    assert.equal(first.status, 'pending');
    assert.equal(first.context.mail_draft.body, params.body);
    const preview = first.context.mail_draft;
    const finalEdit = { ...preview, subject: 'Última revisión' };
    assert.deepEqual(mail.editDraft(mail.editDraft(preview, { ...preview, body: 'A' }), finalEdit),
      mail.editDraft(preview, finalEdit));
    assert.equal(sent.length, 0);
    await assert.rejects(handleAgentCall('agent_approve', { approval_id: first.id, remember: true }), /individual/);
    assert.equal(dialogDetails.length, 1);
    raw = Buffer.from('To: ana@example.com\r\nSubject: Revisado\r\n\r\nNueva versión').toString('base64url');
    await handleAgentCall('agent_approve', { approval_id: first.id });
    assert.ok(await waitFor(() => approvals.size === 4));
    assert.equal(dialogDetails.length, 2);
    const next = approvals.get('approval-3');
    assert.equal(first.status, 'expired');
    assert.equal(next.status, 'pending');
    assert.notEqual(next.context.mail_draft.sha256, first.context.mail_draft.sha256);
    assert.equal(sent.length, 0);
    await handleAgentCall('agent_approve', { approval_id: next.id,
      message: { to: ['luz@example.com'], cc: [], bcc: [], subject: 'Confirmado', body: 'Versión final' } });
    await assert.rejects(handleAgentCall('agent_approve', { approval_id: next.id }), /pendiente/);
    assert.ok(await waitFor(() => sent.length === 1));
    assert.equal(sent[0].subject, 'Confirmado');
    assert.equal(sent[0].to[0].address, 'luz@example.com');
    assert.match(sent[0].text, /Versión final/);
    assert.equal(dialogDetails.length, 3);
    assert.ok(dialogDetails[1].includes(first.context.mail_draft.sha256));
    assert.ok(dialogDetails[2].includes(next.context.mail_draft.sha256));
    assert.ok(dialogDetails[2].includes('Versión final'));
    console.log('Gmail y Outlook: revisión exacta, envío individual y bloqueo de rutinas verificados.');
  } finally {
    await runtime.shutdown();
    session.getValidTokens = original;
    cloud._setDeps(null);
    for (const modulePath of restore.reverse()) delete require.cache[modulePath];
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
