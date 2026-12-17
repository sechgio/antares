const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const { evictModule } = require('./helpers/harness');

const fsp = fs.promises;
const os = require('os');
const path = require('path');

async function verifyReferenceScan({ assetsDir, gcOrphanCanvasAssets, docsDir, spillDir, pendingFile }) {
  const ids = ['reference', 'replacement', 'recovery', 'orphan']
    .map(value => crypto.createHash('sha256').update(value).digest('hex'));
  const [initial, replacement, recovery, orphan] = ids.map(id => path.join(assetsDir(), id));
  const document = path.join(docsDir, 'gc-reference-scan.json');
  const recoveryFile = path.join(spillDir, 'document__gc-reference.json.' + 'a'.repeat(32) + '.tmp');
  const contents = file => JSON.stringify({ layers: [{ value: 'canvas-asset:' + path.basename(file) }] });
  const original = fsp.readFile;
  const recorded = [];
  let unavailable = document;
  let addedDuringRead;
  const options = { nowMs: Date.now() + 60_000, graceMs: 0 };
  await Promise.all([
    ...[initial, replacement, recovery, orphan].map(file => fsp.writeFile(file, path.basename(file))),
    fsp.writeFile(document, contents(initial)),
    fsp.writeFile(recoveryFile, contents(recovery).replace('canvas-asset:', '\\u0063anvas-asset:')),
  ]);
  const modifiedAt = new Date(Date.now() - 10_000);
  await fsp.utimes(document, modifiedAt, modifiedAt);
  fsp.readFile = async (file, ...args) => {
    if (file === unavailable) throw Object.assign(new Error('Locked by test'), { code: 'EBUSY' });
    if (file === document && addedDuringRead) {
      await fsp.writeFile(addedDuringRead, contents(orphan));
      addedDuringRead = null;
    }
    if (file === document || file === recoveryFile) recorded.push(file);
    return original.call(fsp, file, ...args);
  };
  try {
    await gcOrphanCanvasAssets(options);
    assert.ok(fs.existsSync(initial), 'unreadable document keeps its image');
    assert.ok(fs.existsSync(orphan), 'without a complete scan, collection does not start');
    unavailable = pendingFile;
    await gcOrphanCanvasAssets(options);
    assert.ok(fs.existsSync(orphan), 'unreadable pending registry defers collection');

    unavailable = null;
    await fsp.writeFile(pendingFile, '[]');
    await gcOrphanCanvasAssets(options);
    assert.ok(fs.existsSync(initial), 'document reference is retained');
    assert.ok(fs.existsSync(recovery), 'interrupted recovery reference is retained');
    assert.ok(!fs.existsSync(orphan), 'collection resumes after unlock');
    recorded.length = 0;
    await gcOrphanCanvasAssets(options);
    assert.deepStrictEqual(recorded, [], 'stable document and recovery bytes are reused');

    const old = await fsp.stat(document);
    const staging = document + '.replacement';
    await fsp.writeFile(replacement, 'replacement');
    await fsp.writeFile(staging, contents(replacement));
    await fsp.utimes(staging, old.atime, old.mtime);
    await fsp.rename(staging, document);
    const replaced = await fsp.stat(document);
    assert.strictEqual(replaced.size, old.size);
    assert.strictEqual(replaced.mtimeMs, old.mtimeMs);
    await gcOrphanCanvasAssets({ nowMs: Date.now() + 60_000, graceMs: 0 });
    assert.deepStrictEqual(recorded, [document], 'same-size replacement invalidates the cache');
    assert.ok(!fs.existsSync(initial), 'superseded reference can be collected');
    assert.ok(fs.existsSync(replacement), 'new reference survives');
    assert.ok(fs.existsSync(recovery));

    await fsp.writeFile(orphan, 'late reference');
    await fsp.writeFile(document, contents(replacement) + '\n');
    addedDuringRead = path.join(docsDir, 'gc-reference-added-during-scan.json');
    await gcOrphanCanvasAssets(options);
    assert.strictEqual(addedDuringRead, null, 'a document arrived after directory enumeration');
    assert.ok(fs.existsSync(orphan), 'collection defers when the directory changed');
    await gcOrphanCanvasAssets(options);
    assert.ok(fs.existsSync(orphan), 'the next scan sees the new reference');
  } finally {
    fsp.readFile = original;
  }
}

async function main() {
  console.log('Testing canvas asset GC...\n');

  const fakeHome = await fsp.mkdtemp(path.join(os.tmpdir(), 'antares-asset-gc-'));
  const prev = process.env.LOCALAPPDATA;
  const prevXdg = process.env.XDG_DATA_HOME;
  process.env.LOCALAPPDATA = fakeHome;
  process.env.XDG_DATA_HOME = fakeHome;

  try {
    evictModule('electron/canvas-assets.js');
    const {
      putCanvasAsset,
      getCanvasAsset,
      getCanvasAssetInfo,
      assetsDir,
      gcOrphanCanvasAssets,
      GC_GRACE_MS,
      toAssetRef,
    } = require('../electron/canvas-assets.js');

    const keptBytes = Buffer.from('kept-asset-bytes-aaaaaaaa');
    const orphanBytes = Buffer.from('orphan-asset-bytes-bbbbbbbb');
    const kept = await putCanvasAsset(keptBytes);
    const orphan = await putCanvasAsset(orphanBytes);

    const docsDir = path.join(fakeHome, 'Antares', 'canvas', 'documents');
    await fsp.mkdir(docsDir, { recursive: true });
    await fsp.writeFile(path.join(docsDir, 'doc1.json'), JSON.stringify({ layers: [{ value: kept.ref }] }), 'utf8');

    const lockDatabase = new DatabaseSync(path.join(docsDir, '..', '.asset-gc.sqlite'));
    const concurrentId = 'f'.repeat(64);
    const concurrentAsset = path.join(assetsDir(), concurrentId);
    await fsp.writeFile(concurrentAsset, 'bytes being published');
    const collection = { nowMs: (await fsp.stat(concurrentAsset)).mtimeMs, graceMs: 0 };
    try {
      lockDatabase.exec('BEGIN IMMEDIATE');
      await gcOrphanCanvasAssets(collection);
      assert.ok(fs.existsSync(concurrentAsset), 'GC defers to an active Canvas publisher');
    } finally {
      lockDatabase.close();
    }
    await gcOrphanCanvasAssets(collection);
    assert.ok(!fs.existsSync(concurrentAsset), 'GC resumes after the publisher releases its lock');
    assert.ok(fs.existsSync(path.join(docsDir, '..', '.collected-assets', concurrentId)), 'retirement is recorded');

    const reuse = await putCanvasAsset(Buffer.from('shared by an open edit and a saved document'));
    const reusePath = path.join(assetsDir(), reuse.asset_id);
    const usingReuse = path.join(docsDir, 'reuse.json');
    await fsp.writeFile(usingReuse, JSON.stringify({ layers: [{ value: reuse.ref }] }));
    await gcOrphanCanvasAssets({ graceMs: 0 });
    await fsp.unlink(usingReuse);
    await gcOrphanCanvasAssets({ graceMs: 0 });
    assert.ok(fs.existsSync(reusePath), 'an existing reference does not consume the reuse marker');

    const pendingAsset = await putCanvasAsset(Buffer.from('pending-asset-eeeeeeee'));
    const pendingAssetPath = path.join(assetsDir(), pendingAsset.asset_id);
    const pendingOld = (Date.now() - GC_GRACE_MS - 60_000) / 1000;
    fs.utimesSync(pendingAssetPath, pendingOld, pendingOld);
    const protectedRes = await gcOrphanCanvasAssets({ nowMs: Date.now(), graceMs: GC_GRACE_MS });
    assert.ok(fs.existsSync(pendingAssetPath), 'pending asset kept past mtime grace');
    assert.ok(protectedRes.removed === 0, `nothing removed while pending: ${JSON.stringify(protectedRes)}`);

    const pendingFile = path.join(fakeHome, 'Antares', 'canvas', 'spill', 'pending-assets.json');
    await fsp.writeFile(
      pendingFile,
      JSON.stringify([
        { id: pendingAsset.asset_id, at: Date.now() - 8 * 24 * 60 * 60 * 1000 },
        { id: orphan.asset_id, at: Date.now() },
      ]),
      'utf8',
    );
    const expiredRes = await gcOrphanCanvasAssets({ nowMs: Date.now(), graceMs: GC_GRACE_MS });
    assert.ok(expiredRes.removed >= 1, 'expired pending marker no longer protects');
    assert.strictEqual(fs.existsSync(pendingAssetPath), false, 'expired pending asset collected');

    const orphanPath = path.join(assetsDir(), orphan.asset_id);
    const old = (Date.now() - GC_GRACE_MS - 60_000) / 1000;
    fs.utimesSync(orphanPath, old, old);
    await fsp.writeFile(
      pendingFile,
      JSON.stringify([{ id: orphan.asset_id, at: Date.now() - 8 * 24 * 60 * 60 * 1000 }]),
      'utf8',
    );

    const nowMs = Date.now();
    const res = await gcOrphanCanvasAssets({ nowMs, graceMs: GC_GRACE_MS });
    assert.ok(res.removed >= 1, `expected orphan removed, got ${JSON.stringify(res)}`);
    assert.strictEqual(fs.existsSync(orphanPath), false, 'orphan file deleted');
    assert.ok(fs.existsSync(path.join(assetsDir(), kept.asset_id)), 'referenced asset kept');
    assert.ok(toAssetRef(kept.asset_id).startsWith('canvas-asset:'));

    const spillDir = path.join(fakeHome, 'Antares', 'canvas', 'spill');
    await fsp.mkdir(spillDir, { recursive: true });
    const spillAsset = await putCanvasAsset(Buffer.from('spill-asset-dddddddd'));
    const spillAssetPath = path.join(assetsDir(), spillAsset.asset_id);
    await fsp.writeFile(
      path.join(spillDir, 'pending.json'),
      JSON.stringify({ layers: [{ value: spillAsset.ref }] }),
      'utf8',
    );
    const spillOld = (Date.now() - GC_GRACE_MS - 60_000) / 1000;
    fs.utimesSync(spillAssetPath, spillOld, spillOld);
    const spillRes = await gcOrphanCanvasAssets({ nowMs: Date.now(), graceMs: GC_GRACE_MS });
    assert.ok(spillRes.kept >= 2, 'assets referenced by spill are kept');
    assert.ok(fs.existsSync(spillAssetPath), 'spill-referenced asset kept');

    const staleTempPath = path.join(assetsDir(), `.${'a'.repeat(64)}.write.tmp`);
    await fsp.writeFile(staleTempPath, 'partial', 'utf8');
    fs.utimesSync(staleTempPath, spillOld, spillOld);
    const tempRes = await gcOrphanCanvasAssets({ nowMs: Date.now(), graceMs: GC_GRACE_MS });
    assert.ok(tempRes.removed >= 1, `stale asset temp files are removed: ${JSON.stringify(tempRes)}`);
    assert.strictEqual(fs.existsSync(staleTempPath), false, 'stale temp deleted');

    const corrupt = await putCanvasAsset(Buffer.from('corrupt-me-eeeeeeee'));
    await fsp.writeFile(path.join(assetsDir(), corrupt.asset_id), 'corrupt', 'utf8');
    await assert.rejects(() => getCanvasAsset(corrupt.ref), /checksum/i);
    const repaired = await putCanvasAsset(Buffer.from('corrupt-me-eeeeeeee'));
    assert.deepStrictEqual(
      Buffer.from(await getCanvasAsset(repaired.ref)),
      Buffer.from('corrupt-me-eeeeeeee'),
      'put repairs a corrupted content-addressed asset',
    );

    const young = await putCanvasAsset(Buffer.from('young-orphan-cccccccc'));
    const youngPath = path.join(assetsDir(), young.asset_id);
    await gcOrphanCanvasAssets({ nowMs: Date.now(), graceMs: GC_GRACE_MS });
    assert.ok(fs.existsSync(youngPath), 'young unreferenced asset kept by pending marker');
    await fsp.writeFile(
      pendingFile,
      JSON.stringify([{ id: young.asset_id, at: Date.now() - 8 * 24 * 60 * 60 * 1000 }]),
      'utf8',
    );
    const grace = await gcOrphanCanvasAssets({ nowMs: Date.now(), graceMs: GC_GRACE_MS });
    assert.ok(fs.existsSync(youngPath), 'young unreferenced asset kept by grace');
    assert.ok(grace.skippedGrace >= 1, 'skippedGrace counted');

    const reusableBytes = Buffer.from('reusable-image-bytes');
    const reusable = await putCanvasAsset(reusableBytes);
    const reusablePath = path.join(assetsDir(), reusable.asset_id);
    fs.utimesSync(reusablePath, old, old);
    await fsp.writeFile(
      pendingFile,
      JSON.stringify([{ id: reusable.asset_id, at: Date.now() - 8 * 24 * 60 * 60 * 1000 }]),
    );
    const realReadFile = fsp.readFile;
    const realCreateHash = crypto.createHash;
    let assetReads = 0;
    let checksumCalls = 0;
    fsp.readFile = async (file, ...args) => {
      if (file === reusablePath) assetReads += 1;
      return realReadFile.call(fsp, file, ...args);
    };
    crypto.createHash = (algorithm, ...args) => {
      if (algorithm === 'sha256') checksumCalls += 1;
      return realCreateHash.call(crypto, algorithm, ...args);
    };
    try {
      for (let i = 0; i < 3; i += 1) {
        assert.deepStrictEqual(await getCanvasAssetInfo(reusable.ref), {
          ref: reusable.ref,
          asset_id: reusable.asset_id,
          bytes: reusableBytes.length,
        });
      }
      assert.strictEqual(assetReads, 1, 'unchanged asset info reads and verifies the bytes only once');
      assert.strictEqual(checksumCalls, 1, 'asset info reuses the bounded stat-keyed checksum cache');
    } finally {
      fsp.readFile = realReadFile;
      crypto.createHash = realCreateHash;
    }
    await gcOrphanCanvasAssets({ graceMs: GC_GRACE_MS });
    assert.ok(fs.existsSync(reusablePath), 'reusing an old asset renews its pending marker before document save');
    await fsp.writeFile(reusablePath, Buffer.alloc(reusableBytes.length, 0));
    fs.utimesSync(reusablePath, old + 1, old + 1);
    await assert.rejects(() => getCanvasAssetInfo(reusable.ref), /checksum/i);
    await putCanvasAsset(reusableBytes);
    assert.deepStrictEqual(await getCanvasAsset(reusable.ref), reusableBytes, 'same-sized corruption can be repaired');
    await fsp.rm(reusablePath);
    await assert.rejects(() => getCanvasAssetInfo(reusable.ref), /ENOENT/);
    await putCanvasAsset(reusableBytes);
    assert.strictEqual((await getCanvasAssetInfo(reusable.ref)).ref, reusable.ref, 'a deleted asset can be restored');

    const racing = await putCanvasAsset(Buffer.from('GC-before-reference-validation'));
    const racingPath = path.join(assetsDir(), racing.asset_id);
    fs.utimesSync(racingPath, old, old);
    await fsp.writeFile(pendingFile, '[]');
    let releaseGc;
    let signalGc;
    const gcPaused = new Promise((resolve) => {
      signalGc = resolve;
    });
    const gcGate = new Promise((resolve) => {
      releaseGc = resolve;
    });
    let pauseNextRead = true;
    const realStat = fsp.stat;
    let validationStarted = false;
    fsp.stat = async (file, ...args) => {
      if (file === racingPath) validationStarted = true;
      return realStat.call(fsp, file, ...args);
    };
    fsp.readFile = async (file, ...args) => {
      if (file === pendingFile && pauseNextRead) {
        pauseNextRead = false;
        signalGc();
        await gcGate;
      }
      return realReadFile.call(fsp, file, ...args);
    };
    try {
      const collecting = gcOrphanCanvasAssets({ graceMs: GC_GRACE_MS });
      await gcPaused;
      const checked = getCanvasAssetInfo(racing.ref).then(
        () => null,
        (error) => error,
      );
      await Promise.resolve();
      assert.strictEqual(validationStarted, false, 'reference validation waits until GC releases the write lock');
      releaseGc();
      await collecting;
      const missing = await checked;
      assert.ok(missing && /ENOENT/.test(missing.message), 'validation after GC must reject a deleted cached ref');
      await putCanvasAsset(Buffer.from('GC-before-reference-validation'));
      await Promise.all([getCanvasAssetInfo(racing.ref), gcOrphanCanvasAssets({ graceMs: GC_GRACE_MS })]);
      assert.ok(fs.existsSync(racingPath), 'validation before GC protects the reused asset');
    } finally {
      releaseGc();
      fsp.readFile = realReadFile;
      fsp.stat = realStat;
    }

    const concurrentIds = (
      await Promise.all(
        Array.from({ length: 6 }, (_, i) => putCanvasAsset(Buffer.from(`concurrent-put-${i}-${'z'.repeat(16)}`))),
      )
    ).map((asset) => asset.asset_id);
    const pendingIds = new Set(JSON.parse(await fsp.readFile(pendingFile, 'utf8')).map((entry) => entry.id));
    for (const id of concurrentIds) {
      assert.ok(pendingIds.has(id), 'cada asset concurrente quedó en pending-assets.json');
    }

    await verifyReferenceScan({ assetsDir, gcOrphanCanvasAssets, docsDir, spillDir, pendingFile });
    console.log('  ✓ GC removes stale orphans, keeps refs + grace');
    const registryOrphan = await putCanvasAsset(Buffer.from('unpublished before registry corruption'));
    const registryOrphanPath = path.join(assetsDir(), registryOrphan.asset_id);
    await fsp.writeFile(pendingFile, '[invalid JSON]');
    const recovered = await putCanvasAsset(Buffer.from('published after registry recovery'));
    const recoveredEntries = JSON.parse(await fsp.readFile(pendingFile, 'utf8'));
    assert.ok(recoveredEntries.some(entry => entry.id === recovered.asset_id), 'the new asset is registered');
    const backup = (await fsp.readdir(spillDir)).find(name => name.startsWith('pending-assets.json.invalid-'));
    assert.ok(backup, 'the corrupt registry is preserved');
    assert.strictEqual(await fsp.readFile(path.join(spillDir, backup), 'utf8'), '[invalid JSON]');
    await gcOrphanCanvasAssets({ nowMs: Date.now() + 60_000, graceMs: 0 });
    assert.ok(fs.existsSync(registryOrphanPath), 'unknown pending references survive the recovery window');
    await gcOrphanCanvasAssets({ nowMs: Date.now() + 8 * 24 * 60 * 60 * 1000, graceMs: 0 });
    assert.ok(!fs.existsSync(registryOrphanPath), 'collection resumes after the recovery window');

    console.log('\nAll canvas-asset-gc tests passed.');
  } finally {
    if (prev === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = prev;
    if (prevXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prevXdg;
    await fsp.rm(fakeHome, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
