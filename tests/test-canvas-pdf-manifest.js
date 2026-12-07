const assert = require('node:assert/strict');
const Module = require('node:module');

const originalLoad = Module._load;
let captured = null;
Module._load = function (request, parent, isMain) {
  if (request === './ipc-router' || request.endsWith('/ipc-router')) {
    return {
      _callBackend: async (method, params) => {
        captured = { method, params };
        const pdf = Buffer.from(params.pdf_base64, 'base64');
        return { pdf_base64: Buffer.concat([pdf, Buffer.from('::embedded')]).toString('base64') };
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const { embedCanvasManifest, MAX_MANIFEST_B64_CHARS } = require('../electron/canvas-pdf-manifest');

async function run() {
  const sourceBytes = Buffer.from('%PDF-1.4 fake-source');
  const manifest = Buffer.from(JSON.stringify({ schema: 'antares.canvas.pdf', version: 1 }));
  const output = await embedCanvasManifest(sourceBytes, manifest.toString('base64'));

  assert.ok(captured, 'debe delegar el adjunto al backend');
  assert.equal(captured.method, 'canvas_embed_pdf_manifest');
  assert.equal(captured.params.canvas_manifest_b64, manifest.toString('base64'));
  assert.equal(Buffer.from(captured.params.pdf_base64, 'base64').toString(), sourceBytes.toString());
  assert.ok(output.subarray(0, 5).toString() === '%PDF-', 'embedded result must remain a PDF');
  assert.ok(output.toString().endsWith('::embedded'), 'devuelve los bytes del backend');

  await assert.rejects(
    () => embedCanvasManifest(sourceBytes, 'not base64!'),
    /base64|manifiesto/i,
  );
  assert.equal(captured.method, 'canvas_embed_pdf_manifest', 'la validación previa no consulta al backend de nuevo');
  const callsBefore = captured.params.pdf_base64;
  await assert.rejects(
    () => embedCanvasManifest(sourceBytes, 'A'.repeat(MAX_MANIFEST_B64_CHARS + 1)),
    /supera el límite/,
  );
  assert.equal(captured.params.pdf_base64, callsBefore);
  console.log('canvas PDF manifest helper passed');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
