const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_MANIFEST_B64_CHARS = Math.ceil(MAX_MANIFEST_BYTES / 3) * 4;

function validateManifest(manifestB64) {
  if (typeof manifestB64 !== 'string' || !manifestB64 || /[^A-Za-z0-9+/=]/.test(manifestB64)) {
    throw new Error('El manifiesto PDF debe ser base64 válido');
  }
  if (manifestB64.length > MAX_MANIFEST_B64_CHARS) {
    throw new Error('El manifiesto PDF supera el límite de 2 MiB');
  }
  if (manifestB64.length % 4 === 1 || (manifestB64.includes('=') && !/=+$/.test(manifestB64))) {
    throw new Error('El manifiesto PDF debe ser base64 válido');
  }
  const bytes = Buffer.from(manifestB64, 'base64');
  const normalizedInput = manifestB64.replace(/=+$/, '');
  const normalizedOutput = bytes.toString('base64').replace(/=+$/, '');
  if (!bytes.length || normalizedInput !== normalizedOutput) {
    throw new Error('El manifiesto PDF debe ser base64 válido');
  }
  if (bytes.length > MAX_MANIFEST_BYTES) {
    throw new Error('El manifiesto PDF supera el límite de 2 MiB');
  }
}

async function embedCanvasManifest(tempDir, pdfBytes, manifestB64) {
  validateManifest(manifestB64);
  await fs.writeFile(path.join(tempDir, 'source.pdf'), pdfBytes, { flag: 'wx', mode: 0o600 });
  const { _callBackend } = require('./ipc-router');
  await _callBackend('canvas_embed_pdf_manifest', {
    job: path.basename(tempDir),
    canvas_manifest_b64: manifestB64,
  });
  return fs.readFile(path.join(tempDir, 'embedded.pdf'));
}

module.exports = {
  embedCanvasManifest,
  MAX_MANIFEST_B64_CHARS,
};
