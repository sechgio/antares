'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SEED_BLOCKED = [
  'bcp.pe', 'interbank.pe', 'scotiabank.pe', 'bbva.pe', 'bancofalabella.pe', 'cajaarequipa.pe',
  'paypal.com', 'mercadopago.com', 'niubiz.com.pe', 'stripe.com', 'sunat.gob.pe', 'reniec.gob.pe',
];

let cache;

function policyFile() {
  return path.join(require('./canvas-assets').antaresUserData('ai-agent'), 'browser-policy.json');
}

function readPolicy() {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(policyFile(), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error('No se pudo leer la política de permisos del navegador.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Formato de política de navegador inválido.');
  }
  for (const key of ['blocked', 'always_allowed']) {
    const list = data[key];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.some((host) => typeof host !== 'string' || !host.trim())) {
      throw new Error('Lista de dominios inválida en la política del navegador.');
    }
  }
  return data;
}

function load() {
  cache ??= readPolicy();
  return cache;
}

function entries(key) {
  const value = load()[key];
  return Array.isArray(value) ? value.map((entry) => String(entry || '').toLowerCase()).filter(Boolean) : [];
}

function matches(host, entry) {
  return !!host && (host === entry || host.endsWith(`.${entry}`));
}

function hostOf(url) {
  try {
    return String(new URL(url).hostname || '').toLowerCase().replace(/\.$/, '');
  } catch {
    return '';
  }
}

function isBlocked(host) {
  return [...SEED_BLOCKED, ...entries('blocked')].some((entry) => matches(host, entry));
}

function isAlwaysAllowed(host) {
  return !isBlocked(host) && entries('always_allowed').some((entry) => matches(host, entry));
}

function addAlwaysAllowed(host) {
  const value = String(host || '').toLowerCase();
  if (!value || isAlwaysAllowed(value)) return;
  const data = { ...load(), always_allowed: [...entries('always_allowed'), value] };
  fs.mkdirSync(path.dirname(policyFile()), { recursive: true });
  fs.writeFileSync(policyFile(), JSON.stringify(data, null, 2));
  cache = data;
}

module.exports = { hostOf, isBlocked, isAlwaysAllowed, addAlwaysAllowed };
