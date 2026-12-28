'use strict';

const { fileURLToPath } = require('node:url');
const preview = require('./agent-preview');

const URL_SECRET_KEY_RE =
  /([?&])(token|access_token|refresh_token|code|key|secret|password|passwd|sig|signature|session|sessionid|sid|auth|authorization|credential|api_key|apikey|jwt|nonce)=[^&#]*/gi;

function redactUrlSecrets(url) {
  return String(url || '').replace(URL_SECRET_KEY_RE, (match, sep, key) => `${sep}${key}=`);
}

const LOCAL_DOCUMENT = /^(?![a-z][a-z0-9+.-]*:)[^\s/\\]+\.(?:md|markdown|txt|pdf|docx?|csv|xlsx?|json)$/i;

function browserError(message, code, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  return error;
}

function assertAgentTarget(raw) {
  const value = String(raw || '').trim();
  if (!LOCAL_DOCUMENT.test(value)) return;
  throw browserError(
    `«${value}» parece un archivo local; usa fs_read con la ruta o escribe https:// si querías abrir una web`,
    'LOCAL_FILE',
    { recoverable: false },
  );
}

function isWeb(url) {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !(n >= 0 && n <= 255))) return true;
  if ([0, 10, 127].includes(parts[0])) return true;
  if (parts[0] === 169 && parts[1] === 254) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  return parts[0] >= 224 || isSpecialIpv4(parts);
}

function isSpecialIpv4([a, b, c, d]) {
  // @external(IANA) 192.0.0.9 y 192.0.0.10 son direcciones anycast públicas dentro de 192.0.0.0/24.
  const prefix = [a, b, c].join('.');
  if (prefix === '192.0.0') return d !== 9 && d !== 10;
  if (a === 198 && (b === 18 || b === 19)) return true;
  return ['192.0.2', '192.88.99', '198.51.100', '203.0.113'].includes(prefix);
}

function isPrivateHostname(hostname) {
  let host = String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.includes(':')) {
    try {
      host = new URL(`http://[${host}]`).hostname.replace(/^\[|\]$/g, '');
    } catch {}
    if (host === '::' || host === '::1' || host.startsWith('::ffff:')) return true;
    if (/^f[cd][0-9a-f]{2}:/.test(host)) return true;
    if (/^fe[89ab][0-9a-f]:/.test(host)) return true;
    return false;
  }
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) ? isPrivateIpv4(host) : false;
}

function isAllowedWebUrl(url) {
  if (!isWeb(url)) return false;
  try {
    return !isPrivateHostname(new URL(url).hostname);
  } catch {
    return false;
  }
}

function publicWebUrl(url) {
  if (isPrivateHostname(new URL(url).hostname)) {
    throw new Error('El navegador de Agent no accede a direcciones locales ni de la red privada');
  }
  return url;
}

async function isPublicResolution(url) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return false;
  }
  if (isPrivateHostname(host)) return false;
  if (host.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
  const dns = require('node:dns');
  let addresses;
  try {
    addresses = await dns.promises.lookup(host, { all: true });
  } catch {
    return false;
  }
  return addresses.length > 0 && !addresses.some((entry) => isPrivateHostname(entry.address));
}

const PREVIEWABLE_LOCAL = /\.(?:html?|pdf|png|jpe?g|gif|webp|avif|ico|bmp|svg|mp4|webm|mp3|wav|ogg)$/i;
function localTarget(raw) {
  const value = String(raw || '').trim();
  if (/^file:/i.test(value)) {
    try {
      return fileURLToPath(value);
    } catch {
      throw new Error('La dirección file:// no es válida');
    }
  }
  if (isWeb(value) || !PREVIEWABLE_LOCAL.test(value)) return null;
  const first = value.split(/[\\/]/)[0];
  return /^[a-z]:[\\/]/i.test(value) ||
    value.includes('\\') ||
    value.startsWith('.') ||
    !value.includes('/') ||
    !first.includes('.')
    ? value
    : null;
}

function permitted(url, scope) {
  return isAllowedWebUrl(url) || preview.owns(url, true, scope);
}

function normalizeUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) throw new Error('Indica la dirección o la búsqueda');
  if (isWeb(value)) return publicWebUrl(value);
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[\w.-]+:\d+/.test(value))
    throw new Error('Solo se admiten direcciones http y https');
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(value)) return publicWebUrl(`https://${value}`);
  return `https://www.bing.com/search?q=${encodeURIComponent(value)}`;
}

function siteUserAgent(agent) {
  return String(agent).replace(/\s(?!(?:Mozilla|AppleWebKit|Chrome|Safari)\/)[^\s/()]+\/[^\s()]+/g, '');
}

function requestAllowed(url, pageUrl, mainFrame, scope) {
  if (preview.isPage(pageUrl) && !mainFrame) return preview.isPage(url);
  if (preview.owns(url, true, scope)) return true;
  if (url.startsWith('file:')) return false;
  return isPublicResolution(url).catch(() => false);
}

module.exports = {
  redactUrlSecrets,
  browserError,
  isWeb,
  publicWebUrl,
  isPublicResolution,
  siteUserAgent,
  requestAllowed,
  localTarget,
  permitted,
  normalizeUrl,
  assertAgentTarget,
  isPrivateHostname,
  isAllowedWebUrl,
};
