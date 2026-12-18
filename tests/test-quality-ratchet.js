const fs = require('fs');
const os = require('os');
const path = require('path');

const { assert, eq, finish } = require('./helpers/harness');

const ROOT = path.join(__dirname, '..');
const ratchet = require(path.join(ROOT, 'scripts', 'quality-ratchet.js'));

const tmpDirs = [];

function tmpProject(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-ratchet-'));
  tmpDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}

function cleanup() {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testArtifacts() {
  console.log('\nArtefactos:');
  const baselinePath = path.join(ROOT, '.quality-baseline.json');
  assert(fs.existsSync(baselinePath), '.quality-baseline.json existe');
  const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  assert(!!baseline.metrics, 'el baseline tiene métricas');
  eq(baseline.metrics.typeIgnore.direction, 'max', 'typeIgnore se trinqua como techo');
  assert(Number.isFinite(baseline.metrics.typeIgnore.value), 'typeIgnore tiene valor numérico');
  eq(baseline.metrics.dictAnyBackend.direction, 'max', 'dictAnyBackend se trinqua como techo');
  assert(Number.isFinite(baseline.metrics.dictAnyBackend.value), 'dictAnyBackend tiene valor numérico');
}

function testCounters() {
  console.log('\nContadores:');

  const dir = tmpProject({
    'backend/core/a.py': 'x = 1  # type: ignore\n' + 'y = 2  # type: ignore\n' + 'z = 3\n',
    'backend/core/c.py': 'def f(a: dict[str, Any]) -> dict[str,Any]:\n  b: dict[str, Any] = {}  # noqa\n',
    'backend/core/canvas/d.py': 'c: dict[str, Any]\n',
    'tests/test_b.py': 'w = 4  # type: ignore\nt: dict[str, Any] = {}\n',
    'frontend/src/a.ts': 'const a: any = 1;\nconst b = c as any;\nconst d: number = 2;\n',
    'frontend/src/b.tsx': 'function f<T = any>() {}\n',
  });

  const files = ratchet.collectSourceFiles(dir);
  eq(ratchet.countTypeIgnore(files), 2, 'sólo cuenta type: ignore de backend/, no de tests/');
  eq(ratchet.countAny(files), 3, 'cuenta anotaciones, casts y genéricos any');
  eq(
    ratchet.countDictAnyBackend(files),
    3,
    'cuenta ocurrencias dict[str,Any] sin allowlist en backend/, incl. canvas, no tests/',
  );

  const big = tmpProject({
    'backend/core/big.py': 'l\n'.repeat(600),
    'backend/core/small.py': 'l\n'.repeat(10),
    '.agents/skills/local/script.ts': 'l\n'.repeat(600),
  });
  eq(ratchet.countLargeFiles(ratchet.collectSourceFiles(big)), 1, 'cuenta archivos > 500 líneas sin incluir skills locales');

  const measured = ratchet.measure(dir);
  eq(measured.typeIgnore, 2, 'measure() reporta typeIgnore');
  eq(measured.anyInFrontend, 3, 'measure() reporta anyInFrontend');
  eq(measured.dictAnyBackend, 3, 'measure() reporta dictAnyBackend');
  eq(Object.keys(measured).length, 5, 'measure() sólo expone métricas fiables');

  const empty = tmpProject({ 'backend/core/a.py': 'x = 1\n' });
  eq(ratchet.countTypeIgnore(ratchet.collectSourceFiles(empty)), 0, 'sin ocurrencias cuenta 0');
  const missing = path.join(empty, 'backend', 'no-existe');
  const { throws } = require('node:assert/strict');
  throws(() => ratchet.collectSourceFiles(missing), { code: 'ENOENT' });
  throws(() => ratchet.countTypeIgnore([path.join(missing, 'a.py')]), { code: 'ENOENT' });
  throws(() => ratchet.parseBaseline('{'), /baseline/);
  throws(() => ratchet.parseBaseline('{"metrics":{}}'), /baseline/);
}

function testCompare() {
  console.log('\nComparación contra el techo:');
  const base = (value) => ({ metrics: { typeIgnore: { value, direction: 'max' } } });
  const metric = ratchet.METRICS.find((m) => m.id === 'typeIgnore');

  eq(ratchet.compare(metric, 27, null), 'nodata', 'sin baseline no se juzga');
  eq(ratchet.compare(metric, 27, { metrics: { typeIgnore: { value: null } } }), 'nodata', 'techo nulo no se juzga');
  eq(ratchet.compare(metric, 27, base(27)), 'ok', 'igual se mantiene');
  eq(ratchet.compare(metric, 25, base(27)), 'improved', 'bajar es una mejora');
  eq(ratchet.compare(metric, 30, base(27)), 'regression', 'subir bloquea');

  const rows = ratchet.evaluate({ typeIgnore: 30, anyInFrontend: 1, largeFiles: 1 }, {
    metrics: { typeIgnore: { value: 27 }, anyInFrontend: { value: 1 }, largeFiles: { value: 1 } },
  });
  eq(rows.filter((r) => r.status === 'regression').length, 1, 'evaluate() marca una sola regresión');
  eq(rows.filter((r) => r.status === 'ok').length, 2, 'las métricas estables quedan en ok');
  eq(
    ratchet.evaluate({ typeIgnore: 1 }, null).filter((r) => r.status === 'nodata').length,
    ratchet.METRICS.length,
    'sin baseline ninguna métrica se juzga',
  );
}

function testNextBaseline() {
  console.log('\nActualización de techos:');
  const previous = { updatedAt: '2026-01-01', metrics: { typeIgnore: { value: 27, direction: 'max' } } };

  const lower = ratchet.nextBaseline({ typeIgnore: 20 }, previous);
  eq(lower.baseline.metrics.typeIgnore.value, 20, 'bajar el techo se permite siempre');
  eq(lower.blocked.length, 0, 'bajar no genera bloqueos');

  const raise = ratchet.nextBaseline({ typeIgnore: 30 }, previous);
  eq(raise.baseline.metrics.typeIgnore.value, 27, 'subir el techo se rechaza sin --force');
  eq(raise.blocked.length, 1, 'subir queda registrado como bloqueado');
  eq(raise.blocked[0].from, 27, 'el bloqueo informa el techo anterior');

  const forced = ratchet.nextBaseline({ typeIgnore: 30 }, previous, { force: true });
  eq(forced.baseline.metrics.typeIgnore.value, 30, 'con --force sí se puede subir');
  eq(forced.blocked.length, 0, 'con --force no hay bloqueos');

  const fresh = ratchet.nextBaseline({ typeIgnore: 5 }, null);
  eq(fresh.baseline.metrics.typeIgnore.value, 5, 'sin baseline previo se crea con el valor actual');
  assert(/^\d{4}-\d{2}-\d{2}$/.test(fresh.baseline.updatedAt), 'el baseline guarda fecha ISO');
}

function testReport() {
  console.log('\nInforme:');
  const rows = ratchet.evaluate({ typeIgnore: 27, anyInFrontend: 30, largeFiles: 16 }, {
    metrics: {
      typeIgnore: { value: 27 },
      anyInFrontend: { value: 30 },
      largeFiles: { value: 16 },
    },
  });
  const report = ratchet.renderReport(rows);
  assert(report.includes('Trinquete de calidad'), 'el informe tiene título');
  assert(report.includes('type: ignore'), 'el informe nombra la métrica');
  assert(!report.includes('sin baseline'), 'con baseline no pide actualizar');

  const empty = ratchet.renderReport(rows, { baselineMissing: true });
  assert(empty.includes('quality-ratchet.js --update'), 'sin baseline explica cómo crearlo');
}

function testBaselineSource() {
  console.log('\nOrigen del techo:');
  const committed = { metrics: { typeIgnore: { value: 27, direction: 'max' } } };
  const raised = { metrics: { typeIgnore: { value: 40, direction: 'max' } } };
  const lowered = { metrics: { typeIgnore: { value: 20, direction: 'max' } } };

  const chosen = ratchet.chooseBaseline({ committed, local: raised });
  eq(chosen.source, 'HEAD', 'el techo commiteado manda sobre el del árbol de trabajo');
  eq(chosen.baseline, committed, 'se juzga contra el baseline de HEAD, no contra el local');
  eq(ratchet.chooseBaseline({ committed: null, local: raised }).source, 'worktree', 'sin baseline en HEAD sí vale el local');
  eq(ratchet.chooseBaseline({ committed: null, local: null }).baseline, null, 'sin ninguno no se juzga nada');

  const drift = ratchet.loosenedCeilings(committed, raised);
  eq(drift.length, 1, 'avisa cuando el árbol de trabajo sube un techo');
  eq(drift[0].head, 27, 'el aviso muestra el techo de HEAD');
  eq(drift[0].local, 40, 'el aviso muestra el techo local propuesto');
  eq(ratchet.loosenedCeilings(committed, lowered).length, 0, 'bajarlo localmente no es deriva');
  eq(ratchet.loosenedCeilings(committed, committed).length, 0, 'árbol idéntico a HEAD no es deriva');
  eq(ratchet.loosenedCeilings(null, raised).length, 0, 'sin baseline commiteado no hay deriva que señalar');
  eq(
    ratchet.loosenedCeilings({ metrics: { typeIgnore: { value: null } } }, raised).length,
    0,
    'un techo nulo en HEAD no se compara',
  );

  const fromGit = ratchet.readCommittedBaseline();
  assert(
    fromGit && Number.isFinite(fromGit.metrics.typeIgnore.value),
    'readCommittedBaseline() lee .quality-baseline.json desde HEAD',
  );

  const report = ratchet.renderReport(
    ratchet.evaluate({ typeIgnore: 27 }, committed),
    { baselineSource: 'HEAD' },
  );
  assert(report.includes('Techo leído de `HEAD`'), 'el informe declara de dónde salió el techo');
}

function run() {
  console.log('Quality ratchet\n');

  try {
    testArtifacts();
    testCounters();
    testCompare();
    testNextBaseline();
    testBaselineSource();
    testReport();
  } finally {
    cleanup();
  }

  finish();
}

run();
