'use strict';

const cloud = require('./cloud-connector-common');

const API = 'https://slack.com/api/';
const CHANNEL_RE = /^C[A-Z0-9]{8,32}$/;
const CURSOR_RE = /^[A-Za-z0-9+/=._-]{1,200}$/;
const MAX_TEXT = 4000;
const MAX_CHANNELS = 100;

const TOOLS = {
  slack_channels: [
    'Listar canales públicos de Slack',
    {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: MAX_CHANNELS },
        cursor: { type: 'string', description: 'next_cursor de la lista anterior' },
      },
    },
    false,
    ['channels:read'],
  ],
  slack_post: [
    'Publicar un mensaje en un canal de Slack',
    {
      type: 'object',
      properties: {
        channel: { type: 'string', description: 'ID de canal devuelto por slack_channels' },
        text: { type: 'string', minLength: 1, maxLength: MAX_TEXT },
      },
      required: ['channel', 'text'],
    },
    true,
    ['chat:write'],
  ],
};

function _cursor(value) {
  const cursor = String(value || '').trim();
  if (!cursor) return '';
  if (!CURSOR_RE.test(cursor)) throw new Error('Cursor de Slack no válido');
  return cursor;
}

function _channel(value) {
  const channel = String(value || '').trim();
  if (!CHANNEL_RE.test(channel)) {
    throw new Error(
      'ID de canal de Slack no válido; usa el id de slack_channels. Ejemplo: {"channel":"C0123456789","text":"Listo"}',
    );
  }
  return channel;
}

function _text(value) {
  const text = typeof value === 'string' ? value : '';
  if (!text.trim() || text.length > MAX_TEXT || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) {
    throw new Error(`El mensaje de Slack debe tener entre 1 y ${MAX_TEXT} caracteres`);
  }
  return text;
}

function _request(path, options, expectedCredential) {
  const url = `${API}${path}`;
  if (!url.startsWith(API) || url.includes('..')) throw new Error('Dirección de Slack no permitida');
  return cloud.request('slack', 'Slack', url, options, { expectedCredential });
}

async function _ok(body) {
  if (!body || body.ok !== true) {
    const code = String((body && body.error) || 'error').slice(0, 80);
    if (code === 'invalid_auth' || code === 'token_revoked' || code === 'not_authed' || code === 'account_inactive') {
      throw new cloud.ConnectionError(
        'slack',
        'connection_reauth_required',
        'Slack rechazó la autorización. Vuelve a conectar la cuenta en Complementos.',
      );
    }
    throw new Error(`Slack rechazó la operación (${code})`);
  }
  return body;
}

function _row(channel) {
  return {
    id: String(channel.id || ''),
    name: String(channel.name || '').slice(0, 80),
    is_member: channel.is_member === true,
    members: Number(channel.num_members) || 0,
  };
}

async function context(name) {
  const account = cloud.accountContext('slack', 'Slack', TOOLS[name][3]);
  if (name !== 'slack_post') return account;
  cloud.accountContext('slack', 'Slack', TOOLS.slack_channels[3]);
  return { ...account, account_id: cloud.connectionCredentialId('slack') };
}

async function channels(params = {}) {
  const limit = Math.max(1, Math.min(MAX_CHANNELS, Number(params.limit) || 20));
  const query = new URLSearchParams({
    limit: String(limit),
    exclude_archived: 'true',
    types: 'public_channel',
  });
  const cursor = _cursor(params.cursor);
  if (cursor) query.set('cursor', cursor);
  const body = await _ok(await _request(`conversations.list?${query}`));
  return {
    channels: (body.channels || [])
      .slice(0, limit)
      .map(_row)
      .filter((row) => CHANNEL_RE.test(row.id)),
    next_cursor: String(body.response_metadata?.next_cursor || '') || null,
  };
}

async function post(params, expectedCredential) {
  const channel = _channel(params.channel);
  const text = _text(params.text);
  if (!expectedCredential) throw new Error('Publicar en Slack requiere aprobación individual');
  const query = new URLSearchParams({ channel });
  const info = await _ok(await _request(`conversations.info?${query}`, undefined, expectedCredential));
  if (info.channel?.id !== channel || info.channel.is_channel !== true || info.channel.is_private !== false) {
    throw new Error('Slack solo permite publicar en canales públicos');
  }
  const body = await cloud.write(async () => {
    const result = await _request(
      'chat.postMessage',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel, text }),
      },
      expectedCredential,
    );
    if (['fatal_error', 'internal_error'].includes(result?.error)) {
      const error = new Error(`Slack no confirmó la publicación (${result.error})`);
      error.uncertain = true;
      throw error;
    }
    return _ok(result);
  });
  return { channel: String(body.channel || channel), ts: String(body.ts || '') };
}

async function run(name, params = {}, { approvedContext } = {}) {
  if (name === 'slack_channels') return channels(params);
  if (name === 'slack_post') return post(params, approvedContext?.account_id);
  throw new Error(`Herramienta de Slack no disponible: ${name}`);
}

// Proveedores de Complementos cuya conexión activa estas herramientas.
const PROVIDERS = ['slack'];

module.exports = { TOOLS, PROVIDERS, context, run };
