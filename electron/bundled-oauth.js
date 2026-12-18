'use strict';

const fs = require('node:fs');
const path = require('node:path');

function bundledOAuthConfig(resourcesPath, provider) {
  try {
    const all = JSON.parse(fs.readFileSync(path.join(resourcesPath, 'oauth-clients.json'), 'utf8'));
    if (!all || typeof all !== 'object' || Array.isArray(all)) throw new Error('Configuración OAuth inválida.');
    if (!Object.hasOwn(all, provider)) return {};
    const entry = all[provider];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Proveedor OAuth inválido.');
    return entry;
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('No se pudo leer la configuración OAuth.', { cause: error });
    return {};
  }
}

module.exports = { bundledOAuthConfig };
