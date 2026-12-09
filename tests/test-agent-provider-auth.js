'use strict';

const { assert, finish } = require('./helpers/harness');
const { shared } = require('../electron/agent-shared');
const { freshProviderInfo } = require('../electron/agent-provider-registry');

function capacityError() {
  const err = new Error('IPC pending request capacity exceeded');
  err.details = { retryable: true };
  return err;
}

(async () => {
  const cached = { provider: 'deepseek', api_key: 'sk-cached' };
  const record = { info: cached };
  let reply = async () => ({ provider: 'deepseek', api_key: 'sk-fresh' });
  shared.deps = { ...shared.deps, bridge: (method, params) => reply(method, params) };

  assert((await freshProviderInfo(record, 'deepseek')).api_key === 'sk-fresh', 'lee la clave vigente del backend');

  reply = async () => {
    throw capacityError();
  };
  assert(
    (await freshProviderInfo(record, 'deepseek')) === cached,
    'con la cola de IPC llena reutiliza la clave ya cargada en vez de fallar como error de autenticación',
  );

  let other = null;
  await freshProviderInfo(record, 'otro').catch((err) => {
    other = err;
  });
  assert(other?.details?.retryable === true, 'no reutiliza la clave de otro proveedor');

  reply = async () => {
    throw new Error('Proveedor no configurado');
  };
  let fatal = null;
  await freshProviderInfo(record, 'deepseek').catch((err) => {
    fatal = err;
  });
  assert(fatal?.message === 'Proveedor no configurado', 'un fallo definitivo sigue propagándose');
  finish();
})();
