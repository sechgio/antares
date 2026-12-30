'use strict';

const dns = require('node:dns');
const https = require('node:https');
const { isIP } = require('node:net');
const { isPrivateHostname, redactUrlSecrets } = require('./agent-browser-url');

const HTML_LIMIT = 192 * 1024;
const IMAGE_LIMIT = 1024 * 1024;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/avif']);

function publicUrl(raw, base) {
  const url = new URL(raw, base);
  url.hash = '';
  const host = url.hostname.replace(/\.$/, '');
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    url.href.length > 4096 ||
    !host.includes('.') ||
    host.endsWith('.local') ||
    isIP(host) ||
    isPrivateHostname(host) ||
    redactUrlSecrets(url.search) !== url.search
  ) {
    throw new Error('Destino no permitido');
  }
  return url;
}

// @external(Node.js) Con family 4 y lookup propio, el socket usa la IP validada sin una segunda resolución DNS.
function publicLookup(host, _options, done) {
  dns.lookup(host, { family: 4, all: true }, (error, addresses) => {
    if (error || !addresses.length || addresses.some(({ address }) => isPrivateHostname(address))) {
      return done(new Error('Destino no disponible'));
    }
    done(null, addresses[0].address, 4);
  });
}

function request(url, signal) {
  return new Promise((resolve, reject) => {
    https
      .get(
        url,
        {
          agent: false,
          family: 4,
          lookup: publicLookup,
          signal,
          headers: { 'User-Agent': 'Antares-LinkPreview', 'Accept-Encoding': 'identity' },
        },
        resolve,
      )
      .on('error', reject);
  });
}

async function download(url, image, signal, remaining = 3) {
  const response = await request(url, signal);
  const { statusCode, headers } = response;
  if ([301, 302, 303, 307, 308].includes(statusCode) && headers.location && remaining) {
    response.destroy();
    return download(publicUrl(headers.location, url), image, signal, remaining - 1);
  }
  const type = headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (statusCode !== 200 || !(image ? IMAGE_TYPES.has(type) : type === 'text/html')) {
    response.destroy();
    throw new Error('Contenido no disponible');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (image && size > IMAGE_LIMIT) throw new Error('Imagen demasiado grande');
    chunks.push(chunk);
    if (!image && (size >= HTML_LIMIT || chunk.includes('</head>'))) break;
  }
  return { url, type, data: Buffer.concat(chunks).subarray(0, image ? IMAGE_LIMIT : HTML_LIMIT) };
}

function metadata(html) {
  const document = require('parse5').parse(html);
  const root = document.childNodes.find((node) => node.tagName === 'html');
  const head = root.childNodes.find((node) => node.tagName === 'head');
  const fields = new Map();
  let title = '';
  for (const node of head.childNodes) {
    if (node.tagName === 'title') title ||= node.childNodes[0]?.value || '';
    if (node.tagName !== 'meta') continue;
    const attrs = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]));
    const name = (attrs.property || attrs.name || '').toLowerCase();
    if (attrs.content && !fields.has(name)) fields.set(name, attrs.content.trim());
  }
  const clean = (text, limit) => text.replace(/\s+/g, ' ').trim().slice(0, limit);
  return {
    title: clean(fields.get('og:title') || fields.get('twitter:title') || title, 200),
    description: clean(
      fields.get('og:description') || fields.get('twitter:description') || fields.get('description') || '',
      500,
    ),
    image: fields.get('og:image') || fields.get('og:image:url') || fields.get('twitter:image'),
  };
}

async function linkPreview(raw) {
  const signal = AbortSignal.timeout(6000);
  let page;
  try {
    page = await download(publicUrl(raw), false, signal);
  } catch {
    throw new Error('No se pudo cargar la vista previa del enlace');
  }
  const { title, description, image } = metadata(page.data.toString('utf8'));
  if (!image) return { title, description };
  try {
    const { type, data } = await download(publicUrl(image, page.url), true, signal);
    return { title, description, image: 'data:' + type + ';base64,' + data.toString('base64') };
  } catch {
    return { title, description, image: null };
  }
}

module.exports = { linkPreview };
