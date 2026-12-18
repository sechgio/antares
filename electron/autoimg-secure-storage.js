const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

let app;
let safeStorage;
try {
  ({ app, safeStorage } = require('electron'));
} catch {
  app = undefined;
  safeStorage = undefined;
}

function _safeStorageAvailable() {
  return !!(
    safeStorage &&
    typeof safeStorage.isEncryptionAvailable === 'function' &&
    safeStorage.isEncryptionAvailable()
  );
}

function _deriveKey(namespace) {
  const appName = app && typeof app.getName === 'function' ? app.getName() : 'antares';
  const base =
    app && typeof app.getPath === 'function' ? app.getPath('userData') : path.join(os.tmpdir(), 'antares-autoimg');
  const seed = `${appName}:${base}:autoimg:${namespace}`;
  return crypto.createHash('sha256').update(seed).digest();
}

function decryptPayloadAes(namespace, encoded) {
  const buf = Buffer.from(encoded, 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const data = buf.subarray(28);
  const key = _deriveKey(namespace);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8'));
}

function encryptPayload(namespace, payload) {
  const json = JSON.stringify(payload);
  if (_safeStorageAvailable()) {
    const buf = safeStorage.encryptString(json);
    return { v: 2, data: Buffer.from(buf).toString('base64') };
  }
  throw new Error(
    'El cifrado de credenciales (safeStorage/DPAPI) no está disponible: Antares no guardará los secretos sin cifrado confidencial. Reinicia la sesión de Windows e inténtalo de nuevo.',
  );
}

function isConfidentialStorage() {
  return _safeStorageAvailable();
}

function decryptPayload(namespace, encoded, version = 1) {
  if (version === 2) {
    if (!_safeStorageAvailable()) {
      throw new Error('safeStorage unavailable for v2 payload');
    }
    const plain = safeStorage.decryptString(Buffer.from(encoded, 'base64'));
    return JSON.parse(plain);
  }
  return decryptPayloadAes(namespace, encoded);
}

function userDataPath(filename) {
  const base =
    app && typeof app.getPath === 'function' ? app.getPath('userData') : path.join(os.tmpdir(), 'antares-autoimg');
  return path.join(base, filename);
}

function readStoredJson(filePath) {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Formato de almacenamiento cifrado inválido.');
    return raw;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error('No se pudo leer el almacenamiento cifrado.');
  }
}

function envelopeVersion(raw) {
  if (raw.v === undefined || raw.v === 1 || raw.v === '1') return 1;
  if (raw.v === 2 || raw.v === '2') return 2;
  throw new Error('Versión de almacenamiento cifrado no compatible. Actualiza Antares.');
}

function readSecureJson(filename, namespace) {
  const raw = readStoredJson(userDataPath(filename));
  if (!raw) return null;
  const version = envelopeVersion(raw);
  if (!raw.data || typeof raw.data !== 'string') throw new Error('Formato de almacenamiento cifrado inválido.');
  let payload;
  try {
    payload = decryptPayload(namespace, raw.data, version);
  } catch {
    throw new Error('No se pudo abrir el almacenamiento cifrado. Comprueba la sesión de Windows.');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Contenido de almacenamiento cifrado inválido.');
  }
  if (version === 1 && _safeStorageAvailable()) {
    try {
      writeSecureJson(filename, namespace, payload);
    } catch (err) {
      require('./app-log').appendLogEvent('WARN', 'autoimg.storage_upgrade_failed', {
        outcome: 'failed',
        message: err.message,
      });
    }
  }
  return payload;
}

function writeSecureJson(filename, namespace, payload) {
  const filePath = userDataPath(filename);
  const current = readStoredJson(filePath);
  if (current) envelopeVersion(current);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const sealed = encryptPayload(namespace, payload);
  const envelope = { v: sealed.v, data: sealed.data, savedAt: new Date().toISOString() };
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(envelope, null, 2), { mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch (cleanupError) {
      throw new AggregateError([err, cleanupError], 'Falló la escritura y la limpieza del almacenamiento cifrado.');
    }
    throw err;
  }
}

function clearSecureJson(filename) {
  fs.rmSync(userDataPath(filename), { force: true });
}

function migratePlaintextJson(filename, namespace, isPlaintext) {
  const raw = readStoredJson(userDataPath(filename));
  if (!raw || typeof raw.data === 'string' || !isPlaintext(raw)) return false;
  writeSecureJson(filename, namespace, raw);
  return true;
}

module.exports = {
  readSecureJson,
  writeSecureJson,
  clearSecureJson,
  migratePlaintextJson,
  isConfidentialStorage,
};
