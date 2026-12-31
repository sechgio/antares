const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/harness');

const root = path.resolve(__dirname, '..');
const config = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');
const attributes = fs.readFileSync(path.join(root, '.gitattributes'), 'utf8');
const digest = (text) => crypto.createHash('sha256').update(text).digest('hex');

async function main() {
  assert.match(attributes, /^cua-driver\/LICENSE\.txt text eol=lf$/m);
  const license = fs.readFileSync(path.join(root, 'cua-driver/LICENSE.txt'));
  assert.equal(digest(license), require('../cua-driver/manifest.json').build.licenseSha256);
  assert.match(config, /^afterPack: scripts\/prepare-cua-driver\.js$/m);
  const temp = makeTempDir('antares-cua-pack-');
  const scripts = path.join(temp, 'scripts');
  const source = path.join(temp, 'cua-driver');
  const packed = path.join(temp, 'resources', 'cua-driver');
  fs.mkdirSync(scripts);
  fs.mkdirSync(source);
  const script = path.join(scripts, 'prepare-cua-driver.js');
  fs.copyFileSync(path.join(root, 'scripts/prepare-cua-driver.js'), script);
  const manifest = {
    build: {
      licenseFile: 'LICENSE.txt',
      licenseSha256: digest('license'),
      assetUrl: 'https://example.invalid/driver.zip',
      asset: 'driver.zip',
      assetSha256: digest('zip'),
      assetByteSize: 3,
    },
    binaries: [{ path: 'cua-driver.exe', sha256: digest('exe'), byteSize: 3 }],
  };
  fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(source, 'LICENSE.txt'), 'license');
  const { prepare, default: afterPack } = require(script);
  const context = { appOutDir: temp, electronPlatformName: 'win32' };
  await assert.rejects(
    prepare(async () => new Response('bad')),
    /HASH DISTINTO/,
  );
  assert.equal(fs.existsSync(path.join(source, 'cua-driver.exe')), false);
  if (process.platform === 'win32') {
    const zip = path.join(temp, 'driver.zip');
    fs.writeFileSync(path.join(temp, 'cua-driver.exe'), 'exe');
    execFileSync('tar.exe', ['-a', '-cf', zip, '-C', temp, 'cua-driver.exe']);
    const bytes = fs.readFileSync(zip);
    manifest.build.assetSha256 = digest(bytes);
    manifest.build.assetByteSize = bytes.length;
    fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify(manifest));
    await prepare(async (url) => {
      assert.equal(url, manifest.build.assetUrl);
      return new Response(bytes);
    });
    assert.equal(fs.readFileSync(path.join(source, 'cua-driver.exe'), 'utf8'), 'exe');
  } else {
    fs.writeFileSync(path.join(source, 'cua-driver.exe'), 'exe');
  }
  await prepare(() => assert.fail('Unexpected download'));
  await assert.rejects(afterPack(context), /manifest.json/);
  fs.cpSync(source, packed, { recursive: true });
  await afterPack(context);
  for (const name of ['cua-driver.exe', 'LICENSE.txt', 'manifest.json']) {
    const file = path.join(packed, name);
    fs.unlinkSync(file);
    await assert.rejects(afterPack(context), { message: new RegExp(name) });
    fs.writeFileSync(file, 'bad');
    await assert.rejects(afterPack(context), { message: new RegExp(name) });
    fs.copyFileSync(path.join(source, name), file);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
