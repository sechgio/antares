const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { compute7zCompressArgs } = require('app-builder-lib/out/targets/archive');
const {
  configureDifferentialAwareArchiveOptions,
} = require('app-builder-lib/out/targets/differentialUpdateInfoBuilder');

const config = yaml.load(fs.readFileSync(path.join(__dirname, '..', 'electron-builder.yml'), 'utf8'));
assert.ok([undefined, true, 'compressed'].includes(config.nsis.differentialPackage));

const options = configureDifferentialAwareArchiveOptions({
  compression: config.compression,
  installTimeDecodable: true,
});
const args = compute7zCompressArgs('7z', options);
for (const flag of ['-md=64m', '-ms=off', '-mf=BCJ']) {
  assert.ok(args.includes(flag), `El instalador NSIS debe pasar ${flag} a 7-Zip`);
}

assert.equal(configureDifferentialAwareArchiveOptions({ compression: 'normal' }).dictSize, 1);
console.log('OK: compresión NSIS compatible con la extracción y las actualizaciones diferenciales');
