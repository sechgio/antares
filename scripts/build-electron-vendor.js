const fs = require('node:fs');
const path = require('node:path');
const { ROOT: projectRoot } = require('./lib/loop-utils');
const { removeInsideProject } = require('./lib/fs-safe');

const electronDir = path.join(projectRoot, 'electron');
const outDir = path.join(projectRoot, 'dist', 'electron-vendor');
const BUNDLED_PACKAGES = [
  '@earendil-works/chord',
  '@earendil-works/chord-current',
  '@earendil-works/pi-ai',
  '@earendil-works/pi-ai-current',
  '@earendil-works/pi-durable',
  '@earendil-works/pi-durable-current',
];

function packageOf(specifier) {
  return BUNDLED_PACKAGES.find((name) => specifier === name || specifier.startsWith(`${name}/`));
}

function bundledSpecifiers(directory = electronDir) {
  const specifiers = new Set();
  for (const file of fs.readdirSync(directory).filter((name) => name.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(directory, file), 'utf8');
    for (const [, specifier] of source.matchAll(/['"]((?:@earendil-works\/)[^'"\s]*)['"]/g)) {
      if (!packageOf(specifier)) throw new Error(`${file} importa ${specifier}, que no está en BUNDLED_PACKAGES`);
      specifiers.add(specifier);
    }
  }
  return [...specifiers].sort();
}

function outputName(specifier) {
  const name = packageOf(specifier);
  return `${name}/${specifier.slice(name.length + 1) || 'index'}`;
}

async function buildElectronVendor(destination = outDir) {
  const { build } = require('esbuild');
  const specifiers = bundledSpecifiers();
  if (destination === outDir) removeInsideProject(outDir);
  const result = await build({
    absWorkingDir: projectRoot,
    entryPoints: Object.fromEntries(specifiers.map((specifier) => [outputName(specifier), specifier])),
    outdir: destination,
    chunkNames: '@earendil-works/chunks/[name]-[hash]',
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'node',
    mainFields: ['module', 'main'],
    target: 'node24',
    define: {
      'process.env.WS_NO_BUFFER_UTIL': '"1"',
      'process.env.WS_NO_UTF_8_VALIDATE': '"1"',
    },
    minifySyntax: true,
    minifyWhitespace: true,
    legalComments: 'eof',
    metafile: true,
    banner: {
      js: "import{createRequire as __antaresRequire}from'node:module';const require=__antaresRequire(import.meta.url);",
    },
  });
  for (const name of BUNDLED_PACKAGES) {
    const { version } = JSON.parse(
      fs.readFileSync(path.join(projectRoot, 'node_modules', name, 'package.json'), 'utf8'),
    );
    const exportsMap = {};
    for (const specifier of specifiers.filter((entry) => packageOf(entry) === name)) {
      const subpath = specifier.slice(name.length);
      exportsMap[`.${subpath}`] = `.${subpath || '/index'}.js`;
    }
    fs.writeFileSync(
      path.join(destination, name, 'package.json'),
      `${JSON.stringify({ name, version, type: 'module', exports: exportsMap })}\n`,
    );
  }
  return { specifiers, metafile: result.metafile };
}

if (require.main === module) {
  buildElectronVendor()
    .then(({ specifiers, metafile }) => {
      const bytes = Object.values(metafile.outputs).reduce((total, output) => total + output.bytes, 0);
      console.log(
        `[electron-vendor] ${specifiers.length} entradas, ${(bytes / 1024 / 1024).toFixed(1)} MB en ${outDir}`,
      );
    })
    .catch((error) => {
      console.error('[electron-vendor]', error.message);
      process.exit(1);
    });
}

module.exports = {
  BUNDLED_PACKAGES,
  buildElectronVendor,
  bundledSpecifiers,
  // @external(electron-builder) electron-builder ejecuta el export default como hook beforePack.
  default: async ({ electronPlatformName }) => {
    if (electronPlatformName === 'win32') await require('./prepare-cua-driver').prepare();
    await buildElectronVendor();
  },
};
