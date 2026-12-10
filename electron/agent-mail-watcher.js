'use strict';

const cloud = require('./cloud-connector-common');
const gmail = require('./gmail-service');
const outlook = require('./microsoft-mail-service');

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const OUTLOOK = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta';
const OUTLOOK_DELTA_PATH = /^\/v1\.0\/me\/mailfolders(?:\/[\w%+=.-]+|\('[\w%+=.-]+'\))\/messages\/delta$/i;

async function gmailChanges(query, cursor, account) {
  const request = (path) => cloud.request('google', 'Google', GMAIL + path, undefined, { account });
  const baseline = async () => {
    const { historyId } = await request('/profile');
    return { cursor: historyId, items: [] };
  };
  if (!cursor) return baseline();

  const added = new Set();
  const history = new URLSearchParams({ startHistoryId: cursor, historyTypes: 'messageAdded' });
  let historyId;
  let pageToken;
  do {
    let page;
    try {
      page = await request(`/history?${history}`);
    } catch (err) {
      if (err.status !== 404) throw err;
      throw Object.assign(new Error('El cursor de Gmail venció'), { code: 'external_trigger_cursor_expired' });
    }
    for (const record of page.history || []) {
      for (const { message } of record.messagesAdded || []) added.add(message.id);
    }
    historyId = page.historyId;
    pageToken = page.nextPageToken;
    if (pageToken) history.set('pageToken', pageToken);
  } while (pageToken);

  const items = [];
  const search = new URLSearchParams({ q: query, maxResults: '500' });
  while (added.size) {
    const page = await request(`/messages?${search}`);
    for (const { id } of page.messages || []) {
      if (!added.delete(id)) continue;
      try {
        const message = await gmail.triggerMetadata(id, account);
        if (!message.labels.includes('DRAFT') && (!message.labels.includes('SENT') || message.labels.includes('INBOX')))
          items.push(message);
      } catch (err) {
        if (err.status !== 404) throw err;
      }
    }
    if (!page.nextPageToken) break;
    search.set('pageToken', page.nextPageToken);
  }
  return { cursor: historyId, items };
}

async function outlookChanges(query, cursor, account, createdAt) {
  const checked_at = Date.now();
  const since = Math.max(createdAt, (cursor?.checked_at || 0) - 5 * 60_000);
  const filter = new URLSearchParams({
    changeType: 'created',
    $select: 'id,subject,from,receivedDateTime,bodyPreview',
    $filter: `receivedDateTime ge ${new Date(since).toISOString()}`,
  });
  let link = cursor?.link || `${OUTLOOK}?${filter}`;
  const items = new Map();
  while (link) {
    const url = new URL(link);
    if (
      url.origin !== 'https://graph.microsoft.com' ||
      !OUTLOOK_DELTA_PATH.test(url.pathname) ||
      url.username ||
      url.password
    ) {
      throw new Error('Cursor de Outlook no válido');
    }
    let page;
    try {
      page = await cloud.request(
        'microsoft',
        'Microsoft',
        url.href,
        { headers: { Prefer: 'IdType="ImmutableId"' } },
        { account },
      );
    } catch (err) {
      if (cursor?.link && (err.status === 410 || err.status === 404))
        return outlookChanges(query, { checked_at: cursor.checked_at }, account, createdAt);
      throw err;
    }
    for (const message of page.value || []) {
      if (message['@removed']) {
        items.delete(message.id);
      } else if (
        Date.parse(message.receivedDateTime) >= since &&
        String(message.subject || '')
          .toLowerCase()
          .includes(query.toLowerCase())
      ) {
        items.set(message.id, {
          id: message.id,
          subject: message.subject,
          from: message.from?.emailAddress?.address,
          received: message.receivedDateTime,
          snippet: String(message.bodyPreview || '').slice(0, 500),
        });
      }
    }
    link = page['@odata.nextLink'];
    if (!link) {
      if (!page['@odata.deltaLink']) throw new Error('Outlook no devolvió deltaLink');
      return { cursor: { link: page['@odata.deltaLink'], checked_at }, items: [...items.values()] };
    }
  }
}

function mailContext(provider) {
  return provider === 'google' ? gmail.context('gmail_search') : outlook.context('outlook_search');
}

function pollMail(trigger, cursor, account, createdAt) {
  return trigger.provider === 'google'
    ? gmailChanges(trigger.query, cursor, account)
    : outlookChanges(trigger.query, cursor, account, createdAt);
}

module.exports = { pollMail, mailContext };
