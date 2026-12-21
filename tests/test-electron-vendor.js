const fs = require('node:fs');
const { isBuiltin } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { assert, finish } = require('./helpers/harness');
const { BUNDLED_PACKAGES, buildElectronVendor, bundledSpecifiers } = require('../scripts/build-electron-vendor');

const ROOT = path.resolve(__dirname, '..');
const rootPackage = require('../package.json');

function resolvePackage(from, name) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    if (dir === ROOT || dir === path.dirname(dir)) return null;
  }
}

function closure(names) {
  const seen = new Map();
  const pending = names.map((name) => [ROOT, name]);
  while (pending.length) {
    const [from, name] = pending.pop();
    const dir = resolvePackage(from, name);
    if (!dir || seen.has(dir)) continue;
    seen.set(dir, name);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    for (const dependency of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })) {
      pending.push([dir, dependency]);
    }
  }
  return new Set(seen.values());
}

function excludedNames() {
  const config = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
  const afterInclude = config.slice(config.lastIndexOf('- "node_modules/**/*"'));
  return new Set(
    [...afterInclude.matchAll(/- "!node_modules\/((?:@[^/"]+\/)?[^/"*]+|@[^/"]+)\/\*\*\/\*"/g)].map(([, name]) => name),
  );
}

function isExcluded(excluded, name) {
  return excluded.has(name) || (name.startsWith('@') && excluded.has(name.split('/')[0]));
}

async function main() {
  const bundled = closure(BUNDLED_PACKAGES);
  const required = closure(Object.keys(rootPackage.dependencies).filter((name) => !BUNDLED_PACKAGES.includes(name)));
  const excluded = excludedNames();

  const shipped = [...bundled].filter((name) => !required.has(name) && !isExcluded(excluded, name));
  assert(
    shipped.length === 0,
    `electron-builder.yml must exclude packages that only the bundle uses: ${shipped.sort().join(', ')}`,
  );
  const missing = [...required].filter((name) => isExcluded(excluded, name));
  assert(missing.length === 0, `electron-builder.yml must not exclude runtime packages: ${missing.sort().join(', ')}`);
  const stale = [...excluded].filter(
    (name) => ![...bundled].some((entry) => entry === name || entry.startsWith(`${name}/`)),
  );
  assert(
    stale.length === 0,
    `electron-builder.yml excludes packages that are no longer installed: ${stale.sort().join(', ')}`,
  );
  assert(
    !isExcluded(new Set(['openai']), 'ajv') && isExcluded(new Set(['@aws-sdk']), '@aws-sdk/core'),
    'exclusion matching covers names and scopes',
  );

  const config = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
  assert(
    /^beforePack: scripts\/build-electron-vendor\.js$/m.test(config),
    'every electron-builder run must rebuild the vendor bundle',
  );
  assert(
    /- from: dist\/electron-vendor\n\s+to: node_modules/.test(config.replace(/\r\n/g, '\n')),
    'the bundle must be packed as node_modules',
  );

  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-vendor-'));
  try {
    const { metafile } = await buildElectronVendor(path.join(out, 'node_modules'));
    const inputs = Object.keys(metafile.inputs).join('\n');
    for (const sdk of ['openai', '@anthropic-ai/sdk', '@google/genai']) {
      assert(inputs.includes(`node_modules/${sdk}/`), `the bundle includes ${sdk}`);
    }
    for (const unused of ['@aws-sdk/', '@smithy/', 'esbuild/']) {
      assert(!inputs.includes(`node_modules/${unused}`), `the bundle leaves out ${unused}`);
    }
    const external = Object.values(metafile.outputs)
      .flatMap((output) => output.imports)
      .filter((entry) => entry.external && !isBuiltin(entry.path))
      .map((entry) => entry.path);
    assert(external.length === 0, `the bundle only depends on Node builtins: ${external.join(', ')}`);

    const probe = path.join(out, 'probe.mjs');
    fs.writeFileSync(
      probe,
      `
      const modules = await Promise.all(${JSON.stringify(bundledSpecifiers())}.map(async (name) => [name, await import(name)]));
      const { createModels } = await import('@earendil-works/pi-ai');
      const { defineDoc } = await import('@earendil-works/pi-durable');
      const { openAICompletionsApi } = await import('@earendil-works/pi-ai/api/openai-completions.lazy');
      const { anthropicMessagesApi } = await import('@earendil-works/pi-ai/api/anthropic-messages.lazy');
      const { googleGenerativeAIApi } = await import('@earendil-works/pi-ai/api/google-generative-ai.lazy');
      const reached = {};
      for (const [api, name, baseUrl] of [
        [openAICompletionsApi(), 'openai-completions', 'http://127.0.0.1:9/v1'],
        [anthropicMessagesApi(), 'anthropic-messages', 'http://127.0.0.1:9'],
        [googleGenerativeAIApi(), 'google-generative-ai', 'http://127.0.0.1:9/v1beta'],
      ]) {
        const model = { id: 'x', name: 'x', api: name, provider: 'p', baseUrl, reasoning: false, input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 10 };
        for await (const event of api.stream(model, { messages: [{ role: 'user', content: 'hola', timestamp: 1 }] }, { apiKey: 'k', maxRetries: 0 })) {
          if (event.type !== 'error') continue;
          if (name in reached) throw new Error('Multiple stream errors for ' + name);
          reached[name] = String(event.error?.errorMessage);
        }
      }
      console.log(JSON.stringify({
        empty: modules.filter(([, module]) => Object.keys(module).length === 0).map(([name]) => name),
        kinds: [typeof createModels, typeof defineDoc],
        reached,
      }));
    `,
    );
    const result = JSON.parse(execFileSync(process.execPath, [probe], { encoding: 'utf8', cwd: out }));
    assert(result.empty.length === 0, `every bundled entry exports something: ${result.empty.join(', ')}`);
    assert(
      result.kinds.every((kind) => kind === 'function'),
      'the bundled entries run outside the repository',
    );
    assert(
      /connection error/i.test(result.reached['openai-completions']) &&
        /connection error/i.test(result.reached['anthropic-messages']) &&
        /fetch failed/i.test(result.reached['google-generative-ai']),
      `all three lazy SDKs load from the bundle and reach the network: ${JSON.stringify(result.reached)}`,
    );
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
  finish();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
