const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const contract = require('../shared/observability-contract.json');
const CONTRACT_FIELDS = new Set([...contract.required_fields, ...contract.optional_fields]);
const CACHE_FIELDS = [
  'style',
  'prompt',
  'cache_read',
  'cache_write',
  'output',
  'cache_read_percent',
  'session',
  'request_hash',
  'break',
  'history_index',
  'messages',
  'previous_messages',
  'system_blocks',
  'system_json_chars',
  'tools',
  'system_hash',
  'tools_hash',
  'history_hash',
];
const ELECTRON_CACHE_FIELDS = [
  'input',
  'cache_write_1h',
  'cache_retention',
  'scope',
  'expected_rebuild',
  'request_gap_ms',
  'first_token_ms',
];

function readSrc(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function extractJsSet(src, name) {
  const m = src.match(new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\)`));
  assert(m, `set ${name} no encontrado`);
  return new Set([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
}

function extractPySet(src, name) {
  const m = src.match(new RegExp(`${name} = (?:frozenset\\(\\{)?\\{?([\\s\\S]*?)\\}\\)?`));
  assert(m, `set ${name} no encontrado`);
  return new Set([...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]));
}

function extractTsUnion(src, name) {
  const m = src.match(new RegExp(`type ${name} =([\\s\\S]*?);`));
  assert(m, `union ${name} no encontrada`);
  return new Set([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
}

function assertSubset(set, superset, label) {
  for (const value of set) {
    assert(superset.has(value), `${label}: '${value}' no está en el contrato`);
  }
}

function assertSameSet(a, b, label) {
  assert.deepStrictEqual([...a].sort(), [...b].sort(), label);
}

function main() {
  const appLogSrc = readSrc('electron/app-log.js');
  const rendererSrc = readSrc('electron/renderer-observability.js');
  const spawnerSrc = readSrc('electron/backend-spawner.js');
  const observabilitySrc = readSrc('backend/core/observability.py');
  const telemetrySrc = readSrc('backend/handlers/telemetry.py');
  const frontendSrc = readSrc('frontend/src/utils/observability.ts');

  assertSubset(extractJsSet(appLogSrc, 'EVENT_FIELDS'), CONTRACT_FIELDS, 'EVENT_FIELDS app-log');
  assertSubset(extractPySet(observabilitySrc, '_EVENT_FIELDS'), CONTRACT_FIELDS, '_EVENT_FIELDS backend');
  assertSubset(extractJsSet(rendererSrc, 'ALLOWED_EVENT_FIELDS'), CONTRACT_FIELDS, 'ALLOWED_EVENT_FIELDS renderer');
  assertSubset(extractJsSet(rendererSrc, 'ALLOWED_LEVELS'), new Set(contract.levels), 'ALLOWED_LEVELS renderer');
  for (const field of CACHE_FIELDS) {
    assert(CONTRACT_FIELDS.has(field), `el contrato no declara '${field}'`);
    assert(extractJsSet(appLogSrc, 'EVENT_FIELDS').has(field), `EVENT_FIELDS no acepta '${field}'`);
    assert(extractPySet(observabilitySrc, '_EVENT_FIELDS').has(field), `_EVENT_FIELDS no acepta '${field}'`);
  }
  assertSubset(ELECTRON_CACHE_FIELDS, extractJsSet(appLogSrc, 'EVENT_FIELDS'), 'EVENT_FIELDS caché de Electron');
  assertSubset(extractJsSet(rendererSrc, 'ALLOWED_OUTCOMES'), new Set(contract.outcomes), 'ALLOWED_OUTCOMES renderer');

  const TOP_LEVEL = new Set(['platform', 'backend_version']);
  const RENDERER_ONLY = new Set(['view']);
  const DERIVED = new Set(['pid', 'backend_pid', 'stream', 'message']);
  const mirrorKeys = new Set(
    [...spawnerSrc.matchAll(/(\w+):\s*structured\?\.\w+/g)].map((m) => m[1]),
  );
  const expectedMirror = contract.optional_fields.filter(
    (f) => !TOP_LEVEL.has(f) && !RENDERER_ONLY.has(f) && !DERIVED.has(f) && !ELECTRON_CACHE_FIELDS.includes(f),
  );
  for (const field of expectedMirror) {
    assert(mirrorKeys.has(field), `el espejo stderr pierde el campo '${field}'`);
  }

  const jsRumNames = extractJsSet(appLogSrc, 'RUM_METRIC_NAMES');
  const jsRumRatings = extractJsSet(appLogSrc, 'RUM_RATINGS');
  const jsRumNav = extractJsSet(appLogSrc, 'RUM_NAV_TYPES');
  assertSameSet(jsRumNames, extractPySet(observabilitySrc, '_RUM_METRIC_NAMES'), 'RUM names obs.js vs observability.py');
  assertSameSet(jsRumRatings, extractPySet(observabilitySrc, '_RUM_RATINGS'), 'RUM ratings obs.js vs observability.py');
  assertSameSet(jsRumNav, extractPySet(observabilitySrc, '_RUM_NAV_TYPES'), 'RUM nav types obs.js vs observability.py');
  assertSubset(extractPySet(telemetrySrc, '_ALLOWED_METRIC_NAMES'), jsRumNames, 'RUM names entrada vs emitido');
  assertSubset(extractPySet(telemetrySrc, '_ALLOWED_RATINGS'), jsRumRatings, 'RUM ratings entrada vs emitido');
  assertSubset(extractPySet(telemetrySrc, '_ALLOWED_NAVIGATION_TYPES'), jsRumNav, 'RUM nav entrada vs emitido');

  assertSameSet(extractPySet(observabilitySrc, '_OUTCOMES'), new Set(contract.outcomes), 'outcomes backend vs contrato');
  assertSameSet(extractJsSet(rendererSrc, 'ALLOWED_OUTCOMES'), new Set(contract.outcomes), 'outcomes renderer vs contrato');

  assertSameSet(extractTsUnion(frontendSrc, 'FrontendErrorKind'), extractJsSet(rendererSrc, 'ALLOWED_KINDS'), 'error kinds FE vs canal');
  assertSameSet(extractTsUnion(frontendSrc, 'FrontendEventName'), extractJsSet(rendererSrc, 'ALLOWED_EVENT_NAMES'), 'event names FE vs canal');
  assertSubset(extractTsUnion(frontendSrc, 'FrontendEventLevel'), new Set(contract.levels), 'levels FE vs contrato');
  assertSubset(extractTsUnion(frontendSrc, 'FrontendEventOutcome'), new Set(contract.outcomes), 'outcomes FE vs contrato');

  console.log('observability contract parity: OK');
}

main();
