'use strict';

const { createHash, randomUUID } = require('node:crypto');
const cloud = require('./cloud-connector-common');
const providers = require('./connections-providers');
const connections = require('./connections-session');
const gmail = require('./gmail-service');
const outlook = require('./microsoft-mail-service');

const MAX_BODY = 6000;
const MAX_ATTACHMENTS = 5;
const MAX_BYTES = 2 * 1024 * 1024;
const SERVICES = {
  gmail: { id: 'google', request: gmail.mailRequest },
  outlook: { id: 'microsoft', request: outlook.mailRequest },
};
const SEND = Symbol('reviewed mail');
const hash = (data) => createHash('sha256').update(data).digest('hex');

const TOOLS = {
  mail_draft: [
    'Guardar un borrador de correo sin enviarlo. En rutinas, informa que quedó pendiente de envío.',
    {
      type: 'object',
      properties: {
        provider: { type: 'string', enum: ['gmail', 'outlook'] },
        to: { type: 'array', items: { type: 'string' }, description: 'Direcciones de correo' },
        cc: { type: 'array', items: { type: 'string' } },
        bcc: { type: 'array', items: { type: 'string' } },
        subject: { type: 'string' },
        body: { type: 'string', description: 'Texto del correo, máximo 6000 caracteres' },
        attachments: {
          type: 'array',
          items: { type: 'string' },
          description: 'Nombres de archivos ya guardados como borradores en este chat',
        },
      },
      required: ['provider', 'to', 'subject', 'body'],
    },
    false,
  ],
  mail_send: [
    'Enviar el borrador exacto con aprobación individual. Las rutinas solo pueden usar mail_draft.',
    {
      type: 'object',
      properties: { draft_id: { type: 'string', description: 'ID devuelto por mail_draft' } },
      required: ['draft_id'],
    },
    true,
  ],
};

function service(provider) {
  if (!Object.hasOwn(SERVICES, provider)) throw new Error('Indica provider=gmail u outlook');
  return SERVICES[provider];
}

async function authorized(provider) {
  const current = service(provider);
  const { id } = current;
  const { auth } = providers.getProvider(id);
  const tokens = await connections.getValidTokens(id);
  if (
    !tokens?.mail_enabled ||
    !tokens.account ||
    !auth.mail_scopes.every((scope) => connections.scopeGranted(String(tokens.scope || '').split(/[\s,]+/), scope))
  ) {
    throw new cloud.ConnectionError(
      id,
      'connection_missing_scopes',
      'Activa los borradores y el envío de correo en Complementos.',
    );
  }
  return { tokens, account: tokens.account, request: (endpoint, data) => current.request(endpoint, tokens, data) };
}

function addressList(value = []) {
  if (
    !Array.isArray(value) ||
    value.length > 20 ||
    value.some(
      (address) =>
        typeof address !== 'string' ||
        address.length > 254 ||
        !/^[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(address),
    )
  ) {
    throw new Error('Usa direcciones de correo sin nombres, por ejemplo ["ana@example.com"]');
  }
  return value;
}

function mailContent({ to, cc, bcc, subject, body, body_type = 'text', attachments }) {
  const lists = { to: addressList(to), cc: addressList(cc), bcc: addressList(bcc) };
  if (
    !lists.to.length ||
    typeof subject !== 'string' ||
    /[\x00-\x1f\x7f]/.test(subject) ||
    subject.length > 200 ||
    typeof body !== 'string' ||
    body.length > MAX_BODY ||
    !['text', 'html'].includes(body_type)
  ) {
    throw new Error(
      'El correo necesita destinatarios, asunto de hasta 200 caracteres y cuerpo de hasta 6000 caracteres',
    );
  }
  if (
    attachments.length > MAX_ATTACHMENTS ||
    attachments.reduce((sum, { bytes }) => sum + bytes.length, 0) > MAX_BYTES ||
    attachments.some(
      ({ name, type }) =>
        typeof name !== 'string' ||
        !name ||
        name.length > 150 ||
        /[\x00-\x1f\x7f]/.test(name) ||
        !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(type),
    )
  ) {
    throw new Error('Solo se admiten hasta 5 archivos adjuntos que sumen hasta 2 MiB');
  }
  return { ...lists, subject, body, body_type, attachments };
}

function draftId(value) {
  const match = typeof value === 'string' && /^(gmail|outlook):([A-Za-z0-9!_.=-]{3,300})$/.exec(value);
  if (!match || match[2] === '...' || match[2] === '..') throw new Error('Usa el draft_id devuelto por mail_draft');
  return match.slice(1);
}

function b64Lines(bytes) {
  return (
    Buffer.from(bytes)
      .toString('base64')
      .match(/.{1,76}/g) || []
  ).join('\r\n');
}

function mime(mail, account) {
  const boundary = randomUUID();
  const subject = (mail.subject.match(/.{1,12}/gu) || [])
    .map((word) => '=?UTF-8?B?' + Buffer.from(word).toString('base64') + '?=')
    .join('\r\n ');
  const headers = [
    ['To', mail.to],
    ['Cc', mail.cc],
    ['Bcc', mail.bcc],
  ]
    .filter(([, values]) => values.length)
    .map(([name, values]) => name + ': ' + values.join(',\r\n '));
  const body = [
    'Content-Type: ' + (mail.body_type === 'html' ? 'text/html' : 'text/plain') + '; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64Lines(mail.body),
  ];
  const parts = mail.attachments.map(({ name, bytes, type }) => [
    'Content-Type: ' + type,
    'Content-Transfer-Encoding: base64',
    "Content-Disposition: attachment; filename*=UTF-8''" +
      encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)),
    '',
    b64Lines(bytes),
  ]);
  const content = parts.length
    ? [
        'Content-Type: multipart/mixed; boundary="' + boundary + '"',
        '',
        ...[body, ...parts].flatMap((part) => ['--' + boundary, ...part]),
        '--' + boundary + '--',
      ]
    : body;
  const [from] = addressList([account]);
  return Buffer.from(
    [
      'From: ' + from,
      ...headers,
      'Subject: ' + subject,
      'Date: ' + new Date().toUTCString(),
      'MIME-Version: 1.0',
      ...content,
      '',
    ].join('\r\n'),
  ).toString('base64url');
}

function graphMessage({ to, cc, bcc, body, body_type, subject, attachments }) {
  const recipients = (list) => list.map((address) => ({ emailAddress: { address } }));
  return {
    toRecipients: recipients(to),
    ccRecipients: recipients(cc),
    bccRecipients: recipients(bcc),
    subject,
    body: { contentType: body_type, content: body },
    attachments: attachments.map(({ name, bytes, type }) => ({
      '@odata.type': '#microsoft.graph.fileAttachment',
      name,
      contentType: type,
      contentBytes: bytes.toString('base64'),
    })),
  };
}

async function readGmail(request, id) {
  const { message } = await request('/' + id + '?format=raw');
  if (!message?.id || typeof message.raw !== 'string' || message.raw.length > 5 * 1024 * 1024) {
    throw new Error('No se pudo revisar el contenido completo del borrador de Gmail');
  }
  const raw = Buffer.from(message.raw, 'base64url');
  const PostalMime = require('postal-mime');
  const email = await PostalMime.parse(raw, { forceRfc822Attachments: true, maxNestingDepth: 12 });
  const recipients = (list = []) => list.map((recipient) => recipient.address);
  if (email.attachments.some((attachment) => attachment.related || attachment.disposition === 'inline')) {
    throw new Error('El borrador contiene adjuntos insertados en el cuerpo; guárdalos como archivos adjuntos');
  }
  return {
    revision: message.id + ':' + hash(raw),
    mail: mailContent({
      to: recipients(email.to),
      cc: recipients(email.cc),
      bcc: recipients(email.bcc),
      subject: email.subject ?? '',
      body: email.html ?? email.text ?? '',
      body_type: email.html === undefined ? 'text' : 'html',
      attachments: email.attachments.map(({ filename, content, mimeType }) => ({
        name: filename,
        bytes: Buffer.from(content),
        type: mimeType,
      })),
    }),
  };
}

async function readOutlook(request, id) {
  const endpoint = 'messages/' + id;
  const draft = await request(
    endpoint + '?$select=isDraft,changeKey,toRecipients,ccRecipients,bccRecipients,subject,body',
  );
  if (!draft.isDraft || !draft.changeKey) throw new Error('El mensaje de Outlook ya no es un borrador');
  const files = await request(endpoint + '/attachments?$top=6');
  if (
    files['@odata.nextLink'] ||
    !Array.isArray(files.value) ||
    files.value.some(
      (file) =>
        !['#microsoft.graph.fileAttachment', 'microsoft.graph.fileAttachment'].includes(file['@odata.type']) ||
        file.isInline ||
        typeof file.contentBytes !== 'string' ||
        file.contentBytes.length > 3 * 1024 * 1024,
    )
  ) {
    throw new Error('El borrador contiene adjuntos que no se pueden revisar');
  }
  const current = await request(endpoint + '?$select=isDraft,changeKey');
  if (!current.isDraft || current.changeKey !== draft.changeKey) {
    throw new Error('El borrador cambió mientras se leía. Vuelve a pedir la revisión');
  }
  const recipients = (list = []) => list.map((recipient) => recipient.emailAddress?.address);
  return {
    revision: draft.changeKey,
    mail: mailContent({
      to: recipients(draft.toRecipients),
      cc: recipients(draft.ccRecipients),
      bcc: recipients(draft.bccRecipients),
      subject: draft.subject ?? '',
      body: draft.body?.content,
      body_type: draft.body?.contentType?.toLowerCase(),
      attachments: files.value.map(({ name, contentType, contentBytes }) => ({
        name,
        type: contentType || 'application/octet-stream',
        bytes: Buffer.from(contentBytes, 'base64'),
      })),
    }),
  };
}

function editDraft(draft, changes) {
  const { to, cc, bcc, subject, body } = changes;
  const fields = { to, cc, bcc, subject, body };
  mailContent({ ...fields, body_type: draft.body_type, attachments: [] });
  const source_sha256 = draft.source_sha256 ?? draft.sha256;
  return { ...draft, ...fields, source_sha256, sha256: hash(JSON.stringify([source_sha256, fields])) };
}

function reviewedDraft(original, preview, edits) {
  if (!edits) return { reviewed: preview, mail: original };
  const reviewed = editDraft(preview, edits);
  return { reviewed, mail: mailContent({ ...reviewed, attachments: original.attachments }) };
}

async function review(value, authorization, edits) {
  const [provider, id] = draftId(value);
  const { account, request } = authorization || (await authorized(provider));
  const { mail: original, revision } = await (provider === 'gmail' ? readGmail : readOutlook)(request, id);
  const preview = {
    ...original,
    provider,
    account,
    draft_id: value,
    attachments: original.attachments.map(({ name, type, bytes }) => ({
      name,
      type,
      size: bytes.length,
      sha256: hash(bytes),
    })),
  };
  preview.sha256 = hash(JSON.stringify({ ...preview, revision }));
  const { reviewed, mail } = reviewedDraft(original, preview, edits);
  const context = { account, account_id: hash(provider + ':' + account), mail_draft: reviewed };
  Object.defineProperty(context, SEND, {
    value: () =>
      cloud.write(async () => {
        if (provider === 'gmail') {
          await request('/send', { id, message: { raw: mime(mail, account) } });
        } else {
          await request('sendMail', { message: graphMessage(mail) });
        }
        return { submitted: true, draft_id: value, sha256: reviewed.sha256, draft_retained: provider === 'outlook' };
      }),
  });
  return context;
}

async function context(name, params) {
  if (name === 'mail_send') return review(params.draft_id, undefined, params.reviewed_message);
  const { account } = await authorized(params.provider);
  return { account };
}

async function run(name, params, { dir, approvedContext }) {
  if (name === 'mail_send') {
    if (!approvedContext?.[SEND]) throw new Error('El envío requiere revisar y aprobar el borrador');
    return approvedContext[SEND]();
  }
  const { provider } = params;
  const { request, account } = await authorized(provider);
  const names = params.attachments ?? [];
  if (!Array.isArray(names) || names.length > MAX_ATTACHMENTS || names.some((item) => typeof item !== 'string')) {
    throw new Error('Indica hasta 5 nombres de archivos de esta conversación en attachments');
  }
  const attachments = [];
  for (const name of names) {
    const file = await cloud.readDraft(dir, name, MAX_BYTES);
    attachments.push({ name: file.name, bytes: file.bytes, type: 'application/octet-stream' });
  }
  const mail = mailContent({ ...params, body_type: 'text', attachments });
  const created = await cloud.write(() =>
    provider === 'gmail'
      ? request('', { message: { raw: mime(mail, account) } })
      : request('messages', graphMessage(mail)),
  );
  const id = provider + ':' + created.id;
  try {
    return { mail_draft: (await review(id, { request, account })).mail_draft };
  } catch {
    const err = new Error(
      'El borrador ' + id + ' quedó guardado, pero no se pudo revisar. Compruébalo en el proveedor.',
    );
    err.uncertain = true;
    throw err;
  }
}

const PROVIDERS = ['google', 'microsoft'];

module.exports = { TOOLS, PROVIDERS, context, run, editDraft };
