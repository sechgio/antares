'use strict';

function authBaseUrl(nativeGoogle, info, fresh) {
  if (!nativeGoogle) return fresh.base_url || undefined;
  if (fresh.base_url !== info.base_url || fresh.style !== info.style)
    throw new Error('La conexión de Gemini cambió. Vuelve a cargar el proveedor antes de continuar.');
  // @external(pi-ai) auth.baseUrl overrides each model's own URL, including other models on this connection.
  return undefined;
}

async function modelApis(apis, load) {
  if (apis.size === 1) return load(apis.values().next().value);
  return Object.fromEntries(await Promise.all([...apis].map(async (api) => [api, await load(api)])));
}

module.exports = { authBaseUrl, modelApis };
