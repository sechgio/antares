const { DatabaseSync } = require('node:sqlite');
const fsp = require('node:fs/promises');
const path = require('node:path');

async function withCanvasAssetPublicationLock(lockPath, collect) {
  await fsp.mkdir(path.dirname(lockPath), { recursive: true });
  const db = new DatabaseSync(lockPath);
  try {
    db.exec('BEGIN IMMEDIATE');
    return await collect();
  } catch (err) {
    if (err.errcode !== 5 && err.errcode !== 6) throw err;
    return { removed: 0, kept: 0, skippedGrace: 0 };
  } finally {
    db.close();
  }
}

module.exports = { withCanvasAssetPublicationLock };
