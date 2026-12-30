'use strict';

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{40,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /xox[abprs]-[A-Za-z0-9-]{10,}/g,
  /xapp-\d+-[A-Za-z0-9-]{10,}/g,
  /AIza[0-9A-Za-z_-]{30,}/g,
  /1\/\/[0-9A-Za-z_-]{30,}/g,
  /ya29\.[0-9A-Za-z_-]{20,}/g,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /bearer\s+[A-Za-z0-9._~+/-]{16,}/gi,
  /((?:password|contraseña|clave|api[_ -]?key|token|secret|client[_ ]secret)["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+)/gi,
  /\b(?:github_pat_[a-z0-9_]{30,}|xai-[a-z0-9_-]{16,})/gi,
  /((?:password|contrase[ñn]a|clave(?: de acceso)?|passphrase|token|secret|api[_ -]?key)["']?\s*(?:es\b|is\b|[:=])\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+)/gi,
  /(\b(?:password|contrase[ñn]a|clave de acceso|token|api[_ -]?key)\s+)((?=\S*\d)\S+)/gi,
  /(\b(?:tarjeta|card|visa|mastercard|amex)\b.{0,32}?)(\d(?:[ -]?\d){12,18})/gi,
];

function maskCard(value) {
  const digits = value.replace(/\D/g, '').split('').reverse().map(Number);
  const sum = digits.reduce((total, digit, i) => {
    const n = i % 2 ? 2 * digit : digit;
    return total + (n > 9 ? n - 9 : n);
  }, 0);
  return sum % 10 === 0 ? '[REDACTADO]' : value;
}

function redactSecrets(text) {
  let out = String(text || '');
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, prefix, value) => {
      if (typeof prefix !== 'string') return '[REDACTADO]';
      const quote = /^["']/.test(value) && value.endsWith(value[0]) ? value[0] : '';
      return prefix + quote + '[REDACTADO]' + quote;
    });
  }
  return out.replace(/(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g, maskCard);
}

module.exports = { redactSecrets };
