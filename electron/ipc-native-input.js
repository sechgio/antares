const Ajv = require('ajv/dist/2020');

const validator = new Ajv({ allowUnionTypes: true, ownProperties: true, strict: true });

function assertNativeInput(schema, params) {
  if (!schema || !validator.compile(schema)(params ?? {})) {
    throw new Error('Los parámetros no cumplen el esquema del método IPC');
  }
}

module.exports = { assertNativeInput };
