#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DRIVER_DIR = path.join(ROOT, 'cua-driver');
const MANIFEST = path.join(DRIVER_DIR, 'manifest.json');

function loadManifest() {
  if (!fs.existsSync(MANIFEST)) {
    throw new Error(`No existe ${MANIFEST}`);
  }
  return JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
}

function sha256(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

function verifyFile(file, expectedHash, expectedSize) {
  const name = path.basename(file);
  if (!fs.existsSync(file)) throw new Error(`FALTA ${name}`);
  if (sha256(file) !== expectedHash) throw new Error(`HASH DISTINTO ${name}`);
  if (expectedSize !== undefined && fs.statSync(file).size !== expectedSize) {
    throw new Error(`TAMAÑO DISTINTO ${name}`);
  }
}

function verify(directory = DRIVER_DIR) {
  const { build, binaries } = loadManifest();
  if (directory !== DRIVER_DIR) verifyFile(path.join(directory, 'manifest.json'), sha256(MANIFEST));
  verifyFile(path.join(directory, build.licenseFile), build.licenseSha256);
  for (const bin of binaries) {
    verifyFile(path.join(directory, bin.path), bin.sha256, bin.byteSize);
  }
  console.log('cua-driver verificado contra cua-driver/manifest.json.');
}

function install(zipPath) {
  const manifest = loadManifest();
  verifyFile(zipPath, manifest.build.assetSha256, manifest.build.assetByteSize);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-cua-'));
  try {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
          '[System.IO.Compression.ZipFile]::ExtractToDirectory($env:CUA_ARCHIVE, $env:CUA_STAGE)',
      ],
      { stdio: 'inherit', env: { ...process.env, CUA_ARCHIVE: path.resolve(zipPath), CUA_STAGE: staging } },
    );
    for (const bin of manifest.binaries) {
      const src = path.join(staging, bin.path);
      verifyFile(src, bin.sha256, bin.byteSize);
      fs.copyFileSync(src, path.join(DRIVER_DIR, bin.path));
      console.log(`Instalado ${bin.path} verificado por SHA-256.`);
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  verify();
}

async function prepare(download = fetch) {
  const { build, binaries } = loadManifest();
  if (binaries.every((bin) => fs.existsSync(path.join(DRIVER_DIR, bin.path)))) {
    verify();
    return;
  }
  const response = await download(build.assetUrl, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`No se pudo descargar cua-driver (HTTP ${response.status})`);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-cua-download-'));
  try {
    const zip = path.join(temp, build.asset);
    fs.writeFileSync(zip, new Uint8Array(await response.arrayBuffer()));
    install(zip);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

module.exports = {
  prepare,
  default: async ({ appOutDir, electronPlatformName }) => {
    if (electronPlatformName === 'win32') verify(path.join(appOutDir, 'resources', 'cua-driver'));
  },
};

if (require.main === module) {
  const mode = process.argv[2] || 'verify';
  try {
    if (mode === 'verify') verify();
    else if (mode === 'install' && process.argv[3]) install(process.argv[3]);
    else {
      console.error('Uso: node scripts/prepare-cua-driver.js verify | install <zip>');
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
