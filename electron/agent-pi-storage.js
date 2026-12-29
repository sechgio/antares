'use strict';

const fs = require('node:fs');
const { backup, DatabaseSync } = require('node:sqlite');
const path = require('node:path');

const LEGACY_SCHEMA = 1;
const CURRENT_SCHEMA = 3;
const UPGRADE_LEGACY_STORAGE = false;

function readSchema(file) {
  if (file === ':memory:' || !fs.existsSync(file)) return 0;
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all();
    if (tables.length === 0) return 0;
    if (!tables.some(({ name }) => name === 'durable_schema')) {
      throw new Error('La base existente del agente no tiene metadatos de Pi Durable');
    }
    const schema = database.prepare('SELECT version FROM durable_schema WHERE singleton = 1').get()?.version;
    if (schema !== LEGACY_SCHEMA && schema !== CURRENT_SCHEMA) {
      throw new Error(`Formato de Pi Durable no admitido: ${schema ?? 'desconocido'}`);
    }
    return schema;
  } finally {
    database.close();
  }
}

async function preserveLegacyDatabase(file) {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    const directory = fs.mkdtempSync(path.join(path.dirname(file), 'pi-durable-1.0.4-'));
    const destination = path.join(directory, path.basename(file));
    await backup(database, `${destination}.partial`);
    fs.renameSync(`${destination}.partial`, destination);
  } finally {
    database.close();
  }
}

function selectPiStorage(file, upgrade = UPGRADE_LEGACY_STORAGE) {
  const schema = readSchema(file);
  if (schema === CURRENT_SCHEMA || upgrade) {
    return {
      current: true,
      async open() {
        if (schema === LEGACY_SCHEMA) await preserveLegacyDatabase(file);
        const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable-current/storage/sqlite/node');
        return openNodeSqliteStorage(file);
      },
    };
  }
  return {
    current: false,
    async open() {
      const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
      return openNodeSqliteStorage(file);
    },
  };
}

module.exports = { selectPiStorage };
