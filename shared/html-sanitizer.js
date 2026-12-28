const { parse, parseFragment, serialize } = require('parse5');
const { tokenize } = require('@csstools/css-tokenizer');

const GOOGLE_FONT_HOST_RE = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//i;

const CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\' https://fonts.googleapis.com; img-src data:; font-src data: https://fonts.gstatic.com;">';

const PREVIEW_CSP_META =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:; connect-src 'none'; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'\">";

const CANVAS_PREVIEW_CSP_META =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; img-src data: blob:; font-src data: https://fonts.gstatic.com; connect-src 'none'; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'\">";

function isSafeDataUrl(url) {
  return /^data:image\/(?:png|jpe?g|gif|bmp|webp|x-icon)(?:;|,)/i.test(String(url).trim());
}

function isAllowedGoogleFontUrl(url) {
  return GOOGLE_FONT_HOST_RE.test(String(url).trim());
}

const DROP = new Set([
  'script', 'iframe', 'object', 'embed', 'base', 'frame', 'frameset', 'noscript', 'template',
  'animate', 'set', 'animatetransform', 'animatemotion', 'discard',
]);
const URL_ATTRS = new Set([
  'href', 'src', 'poster', 'action', 'formaction', 'background', 'cite', 'longdesc', 'xlink:href',
]);
const CSS_ATTRS = new Set([
  'style', 'fill', 'stroke', 'filter', 'clip-path', 'mask', 'cursor', 'marker-start', 'marker-mid', 'marker-end',
]);

function safeResource(value, policy) {
  const url = value.trim();
  return url.startsWith('#') || isSafeDataUrl(url) || (policy.blobs && /^blob:/i.test(url))
    || (policy.fonts && isAllowedGoogleFontUrl(url));
}

function safeSrcset(value) {
  return value.split(/,\s*(?=data:)/i).every((item) =>
    /^data:image\/(?:png|jpe?g|gif|bmp|webp|x-icon);base64,[a-z0-9+/=]+(?:\s+[\d.]+[wx])?$/i.test(item.trim()),
  );
}

function cssFunctionEnd(tokens, index) {
  let depth = 1;
  while (depth && index + 1 < tokens.length) {
    const kind = tokens[++index][0];
    if (kind === 'function-token' || kind === '(-token') depth++;
    if (kind === ')-token') depth--;
  }
  return index;
}

function sanitizeCss(css, policy) {
  const tokens = tokenize({ css });
  const output = [];
  let importing = false;
  for (let i = 0; i < tokens.length; i++) {
    const [type, raw, , , data] = tokens[i];
    const name = type === 'function-token' || type === 'at-keyword-token' ? data.value.toLowerCase() : '';
    if (type === 'at-keyword-token' && name === 'import') importing = true;
    if (type === 'semicolon-token' || type === '{-token') importing = false;
    if (type === 'string-token' && importing && !(policy.fonts && isAllowedGoogleFontUrl(data.value))) {
      output.push("''");
    } else if (type === 'bad-url-token' || (type === 'url-token' && !safeResource(data.value, policy))) {
      output.push("url('')");
    } else if (type === 'function-token' && ['url', 'src', 'image', 'image-set', '-webkit-image-set', 'expression'].includes(name)) {
      const start = i;
      i = cssFunctionEnd(tokens, start);
      const args = tokens.slice(start + 1, i).filter(([kind]) => kind !== 'whitespace-token' && kind !== 'comment');
      if (name === 'url' && tokens[i][0] === ')-token' && args.length === 1 && args[0][0] === 'string-token' && safeResource(args[0][4].value, policy)) {
        output.push(tokens.slice(start, i + 1).map((token) => token[1]).join(''));
      } else {
        output.push("url('')");
      }
    } else {
      output.push(raw);
    }
  }
  return output.join('');
}

function sanitizeAttribute(attr, tag, policy) {
  const name = attr.name.toLowerCase();
  if (name.includes('&') || name.startsWith('on') || ['srcdoc', 'ping', 'imagesrcset'].includes(name)) return false;
  if (name === 'srcset') return safeSrcset(attr.value);
  if (tag === 'img' && name === 'src' && policy.pdf && /^antares-local-image:[a-zA-Z0-9_-]{1,120}$/.test(attr.value)) return true;
  if (URL_ATTRS.has(name)) {
    if (safeResource(attr.value, policy)) return true;
    if ((name === 'src' || name === 'href') && /^blob:/i.test(attr.value.trim())) return true;
    if (name !== 'src') return false;
    attr.value = '';
  }
  if (CSS_ATTRS.has(name)) attr.value = sanitizeCss(attr.value, policy);
  return true;
}

function sanitizeElement(node, policy) {
  if (!node.tagName) return node.nodeName !== '#comment';
  const tag = node.tagName.toLowerCase();
  if (DROP.has(tag)) return false;
  if (tag === 'meta' && node.attrs.some((attr) => attr.name === 'http-equiv')) return false;
  if (tag === 'link') {
    const href = node.attrs.find((attr) => attr.name === 'href')?.value;
    if (!policy.fonts || !isAllowedGoogleFontUrl(href)) return false;
  }
  node.attrs = node.attrs.filter((attr) => sanitizeAttribute(attr, tag, policy));
  if (tag === 'style') {
    if (node.childNodes.some((child) => child.nodeName !== '#text')) return false;
    for (const child of node.childNodes) child.value = sanitizeCss(child.value, policy);
  }
  return true;
}

function sanitize(html, csp, policy) {
  const source = String(html);
  const tree = /<(?:html|head|body)\b/i.test(source) ? parse(source) : parseFragment(source);
  const pending = [tree];
  while (pending.length) {
    const node = pending.pop();
    node.childNodes = node.childNodes.filter((child) => sanitizeElement(child, policy));
    for (const child of node.childNodes) {
      if (child.childNodes?.length) pending.push(child);
    }
  }
  return csp + serialize(tree);
}

function sanitizeHtmlForPdf(html) {
  return sanitize(html, CSP_META, { fonts: true, blobs: false, pdf: true });
}

function sanitizeHtmlForPreview(html) {
  return sanitize(html, PREVIEW_CSP_META, { fonts: false, blobs: true });
}

function sanitizeHtmlForCanvasPreview(html) {
  return sanitize(html, CANVAS_PREVIEW_CSP_META, { fonts: true, blobs: true });
}

module.exports = {
  sanitizeHtmlForPdf,
  sanitizeHtmlForPreview,
  sanitizeHtmlForCanvasPreview,
  CSP_META,
  PREVIEW_CSP_META,
  CANVAS_PREVIEW_CSP_META,
  isSafeDataUrl,
  isAllowedGoogleFontUrl,
};
