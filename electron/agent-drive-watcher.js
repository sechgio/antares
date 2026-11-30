'use strict';

const google = require('./google-workspace-service');
const microsoft = require('./microsoft-files-service');
const CHILDREN_PATH = /^\/v1\.0\/(?:me\/drive|drives\/[\w%!.=-]+)\/items\/([\w%!.=-]+)\/children$/i;

function driveContext(provider) {
  return provider === 'google' ? google.context('gdrive_search') : microsoft.context('onedrive_search');
}

async function pollDrive({ provider, folder_id }, cursor, account) {
  const googleDrive = provider === 'google';
  const known = new Set(cursor || []);
  const files = new Map();
  let link;
  do {
    if (googleDrive) {
      const page = await google.search({ folder_id, page_size: 100, page_token: link }, { account });
      for (const file of page.files) {
        if (file.mimeType !== 'application/vnd.google-apps.folder') files.set(file.id, file.name);
      }
      link = page.next_page_token;
    } else {
      if (link) {
        const url = new URL(link);
        const match = CHILDREN_PATH.exec(url.pathname);
        if (
          url.origin !== 'https://graph.microsoft.com' ||
          !match ||
          decodeURIComponent(match[1]) !== folder_id ||
          url.username ||
          url.password
        ) {
          throw new Error('Página de OneDrive no válida');
        }
      }
      const page = await microsoft.search({ folder_id, page_size: 100, next_page: link }, { account });
      for (const file of page.items) {
        if (file.file) files.set(file.id, file.name);
      }
      link = page.next_page;
    }
  } while (link);
  const items = cursor ? [...files].filter(([id]) => !known.has(id)).map(([id, name]) => ({ id, name })) : [];
  return { cursor: [...files.keys()], items };
}

module.exports = { pollDrive, driveContext };
