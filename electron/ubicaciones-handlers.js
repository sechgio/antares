const {
  getMaskedUbicacionesApiKeys,
  setUbicacionesApiKeys,
} = require('./ubicaciones-secure-keys');

async function handleUbicacionesCall(method, params = {}) {
  switch (method) {
    case 'ubicaciones_keys_get':
      return getMaskedUbicacionesApiKeys();

    case 'ubicaciones_keys_set': {
      const raw = params.keys && typeof params.keys === 'object' ? params.keys : {};
      const { getUbicacionesApiKeys } = require('./ubicaciones-secure-keys');
      const existing = getUbicacionesApiKeys();
      const merged = { ...existing };
      for (const [k, v] of Object.entries(raw)) {
        const s = String(v || '').trim();
        if (!s || s.startsWith('••••')) continue;
        merged[k] = s;
      }
      setUbicacionesApiKeys(merged);
      return getMaskedUbicacionesApiKeys();
    }

    default:
      throw new Error(`Método nativo no soportado: ${method}`);
  }
}

module.exports = { handleUbicacionesCall };
