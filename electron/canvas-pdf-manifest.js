const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_MANIFEST_B64_CHARS = Math.ceil(MAX_MANIFEST_BYTES / 3) * 4;

function decodeManifest(manifestB64) {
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
  return bytes;
}

function normalizePdfInput(pdfBytes) {
  if (!pdfBytes || (typeof pdfBytes !== 'string' && !(pdfBytes instanceof Uint8Array))) {
    throw new Error('PDF requerido para adjuntar el manifiesto');
  }
  return Buffer.from(pdfBytes).toString('base64');
}

function extractEmbeddedPdf(result) {
  if (!result || typeof result.pdf_base64 !== 'string') {
    throw new Error('El backend no devolvió el PDF con el manifiesto');
  }
  return Buffer.from(result.pdf_base64, 'base64');
}

async function embedCanvasManifest(pdfBytes, manifestB64) {
  const pdfBase64 = normalizePdfInput(pdfBytes);
  decodeManifest(manifestB64);
  const { _callBackend } = require('./ipc-router');
  const result = await _callBackend('canvas_embed_pdf_manifest', {
    pdf_base64: pdfBase64,
    canvas_manifest_b64: manifestB64,
  });
  return extractEmbeddedPdf(result);
}

module.exports = {
  embedCanvasManifest,
  MAX_MANIFEST_B64_CHARS,
};
