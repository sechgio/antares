const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { embedCanvasManifest, MAX_MANIFEST_B64_CHARS } = require('../electron/canvas-pdf-manifest');
const { INTERNAL_METHODS, PUBLIC_METHOD_NAMES } = require('../shared/ipc-method-catalog');
const { loadIpcRouter } = require('./helpers/ipc-router');

async function run() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-pdf-'));
  const manifest = Buffer.from(JSON.stringify({ schema: 'antares.canvas.pdf', version: 1, document: {} })).toString(
    'base64',
  );
  const sourceBytes = Buffer.alloc(49 * 1024 * 1024);
  const embedded = Buffer.from('resultado simulado');
  const writes = [];
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stdin = new EventEmitter();
  proc.stdin.write = (line) => {
    writes.push(line);
    const { id } = JSON.parse(line);
    fs.writeFileSync(path.join(tempDir, 'embedded.pdf'), embedded);
    setImmediate(() =>
      proc.stdout.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result: { ok: true } }) + '\n')),
    );
    return true;
  };
  loadIpcRouter({ backend: { getProcess: () => proc } });
  try {
    await assert.rejects(() => embedCanvasManifest(tempDir, sourceBytes, 'not base64!'), /base64|manifiesto/i);
    await assert.rejects(
      () => embedCanvasManifest(tempDir, sourceBytes, 'A'.repeat(MAX_MANIFEST_B64_CHARS + 1)),
      /supera el límite/,
    );
    assert.equal(writes.length, 0);
    assert.deepEqual(fs.readdirSync(tempDir), []);

    assert.deepEqual(await embedCanvasManifest(tempDir, sourceBytes, manifest), embedded);
    assert.equal(writes.length, 1);
    const request = JSON.parse(writes[0]);
    assert.equal(request.method, 'canvas_embed_pdf_manifest');
    assert.deepEqual(request.params, { job: path.basename(tempDir), canvas_manifest_b64: manifest });
    assert.equal(fs.statSync(path.join(tempDir, 'source.pdf')).size, sourceBytes.length);
    assert.ok(INTERNAL_METHODS.has(request.method));
    assert.ok(!PUBLIC_METHOD_NAMES.has(request.method));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
  console.log('canvas PDF manifest helper passed');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
