#!/usr/bin/env node

const {
  BASE_BRANCH,
  ROOT,
  trySh,
  shDetailed,
  parseLoopArgs,
  printLoopBanner,
  step,
  skip,
  die,
  requireGhAuth,
  currentBranch,
  workingTreeDirty,
  findOpenPrNumber,
  mergePr,
  commitAll,
  pushBranch,
  sleepMs,
} = require('./lib/loop-utils');

const MAX_ITER_DEFAULT = 5;
const SKIP_TAG = '[skip-ci-fix]';
const COMMIT_MSG = `fix(pr): auto-fix CI errors ${SKIP_TAG}`;

function parseArgs(argv) {
  const parsed = parseLoopArgs(argv);
  return {
    isShip: parsed.isShip,
    doMerge: parsed.doMerge,
    prNumber: parsed.value('--pr'),
    maxIter: parsed.value('--max') ? Number(parsed.value('--max')) : MAX_ITER_DEFAULT,
  };
}

function getPrInfo(prNumber) {
  const json = trySh(
    `gh pr view ${prNumber} --json headRefName,state,reviewDecision,mergeable,headRepository 2>&1`
  );
  if (!json || json.includes('error') || json.includes('not found')) {
    throw new Error(`No se pudo obtener info del PR #${prNumber}: ${json || '(sin respuesta)'}`);
  }
  try {
    return JSON.parse(json);
  } catch {
    throw new Error(`Respuesta invalida de gh pr view: ${json.slice(0, 200)}`);
  }
}

function getPrChecks(prNumber) {
  const { output, status } = shDetailed(`gh pr checks ${prNumber} --json name,state,bucket`);
  if (![0, 1, 8].includes(status)) throw new Error('No se pudieron consultar los checks del PR.');
  return parseChecks(output, status);
}

function parseChecks(output, status) {
  const checks = JSON.parse(output);
  if (!Array.isArray(checks) || (status !== 0 && (checks.length === 0 || allChecksPass(checks)))) {
    throw new Error('Respuesta inválida al consultar los checks del PR.');
  }
  return checks;
}

function allChecksPass(checks) {
  if (!checks || checks.length === 0) return false;
  return checks.every((c) => c.bucket === 'pass' || c.bucket === 'skipping');
}

function anyCheckFails(checks) {
  return checks.some((c) => c.bucket === 'fail' || c.bucket === 'cancel');
}

function captureFailedRunLogs(prNumber) {
  const runsJson = trySh(
    `gh run list --branch "$(gh pr view ${prNumber} --json headRefName --jq .headRefName)" --status failure --limit 5 --json databaseId,name,status,conclusion 2>&1`
  );
  if (!runsJson || runsJson.includes('error')) return '(no se pudieron obtener runs fallidos)';
  let runs = [];
  try {
    runs = JSON.parse(runsJson);
  } catch {
    return '(respuesta invalida al listar runs)';
  }

  const logs = [];
  for (const run of runs.slice(0, 3)) {
    const runId = run.databaseId;
    const log = trySh(`gh run view ${runId} --log-failed 2>&1`, { timeout: 60000 });
    if (log) {
      logs.push(`--- Run ${run.name} (#${runId}) ---\n${log.slice(-2000)}`);
    }
  }
  return logs.join('\n\n') || '(no se capturaron logs)';
}

function applyPythonLintFix() {
  const fix = trySh('bun run lint:fix 2>&1');
  const fmt = trySh('uv run --project . --locked --extra dev ruff format backend tests scripts 2>&1');
  if (!workingTreeDirty()) return null;
  return `ruff --fix + format:${(fix || '').slice(0, 200)}\n${(fmt || '').slice(0, 200)}`;
}

function invokeDroidFixer(logs, prNumber) {
  const prompt = [
    'Goal: Corrige los errores de CI del PR #' + prNumber + ' de Antares.',
    '',
    'REGLAS OBLIGATORIAS:',
    '1. NO elimines codigo existente. Si necesitas silenciar un lint, usa # noqa, no borres.',
    '2. Minimo cambio posible. Un commit pequeño y enfocado.',
    '3. Modifica solo lo que el error indica.',
    '4. Si un test falla por un bug, arregla el codigo que el test cubre, no el test.',
    '',
    `Contexto del repo: ${ROOT}`,
    '  - backend/ (Python, ruff lint, mypy typecheck)',
    '  - frontend/ (TypeScript+React, tsc typecheck, vitest)',
    '  - tests/ (pytest + node integration tests)',
    '',
    'Errores de CI capturados:',
    '```',
    logs.slice(0, 4000),
    '```',
    '',
    'Despues de corregir, reporta:',
    '  - Archivos modificados (paths)',
    '  - Que errores quedaron sin resolver (si alguno)',
    '  - Si consideras que un error es un false-positive',
  ].join('\n');

  console.log('    Prompt de fix residual (heuristicas no bastaron):');
  console.log(prompt.slice(0, 500));
  return prompt;
}

function commitAndPush(branch) {
  if (!workingTreeDirty()) {
    console.log('    Sin cambios para commitear despues de heuristicas.');
    return false;
  }
  commitAll(COMMIT_MSG);
  pushBranch(branch);
  console.log(`    Commit [skip-ci-fix] pusheado a ${branch}.`);
  return true;
}

function canAutoMerge(prInfo, checks) {
  const reasons = [];

  if (prInfo.state !== 'OPEN') {
    reasons.push(`estado=${prInfo.state} (no es OPEN)`);
  }
  if (prInfo.reviewDecision !== 'APPROVED') {
    reasons.push(`reviewDecision=${prInfo.reviewDecision || 'ninguna'} (requiere APPROVED)`);
  }
  if (prInfo.mergeable !== 'MERGEABLE') {
    reasons.push(`mergeable=${prInfo.mergeable || 'UNKNOWN'} (hay conflictos)`);
  }
  if (!allChecksPass(checks)) {
    reasons.push('checks no todos en PASS/SKIP');
  }

  return { ok: reasons.length === 0, reasons };
}

function commentOnPr(prNumber, body) {
  trySh(`gh pr comment ${prNumber} --body "${body.replace(/"/g, '\\"')}" 2>&1`);
}

function runLoop(options) {
  let prNumber = options.prNumber ? Number(options.prNumber) : null;
  if (!prNumber) {
    const branch = currentBranch();
    if (branch === BASE_BRANCH) {
      throw new Error(
        `Estas en ${BASE_BRANCH}. Pasa --pr <num> o cambiate a una feature branch.`
      );
    }
    prNumber = findOpenPrNumber(branch);
    if (!prNumber) {
      throw new Error(
        `No se encontro un PR abierto para la branch actual "${branch}". Pasa --pr <num>.`
      );
    }
  }
  console.log(`    PR objetivo: #${prNumber}`);

  const prInfo = getPrInfo(prNumber);
  if (prInfo.state && prInfo.state !== 'OPEN') {
    throw new Error(`El PR #${prNumber} no esta OPEN (estado: ${prInfo.state}).`);
  }
  const branch = prInfo.headRefName;
  console.log(`    Branch: ${branch}`);

  let iter = 0;
  let resolved = false;

  while (iter < options.maxIter) {
    iter++;
    console.log(`\n  ── Iteracion ${iter}/${options.maxIter} ──`);

    const checks = getPrChecks(prNumber);
    if (allChecksPass(checks)) {
      console.log('    ✓ Todos los checks pasan.');
      resolved = true;
      break;
    }
    if (!anyCheckFails(checks) && checks.length > 0 && checks.some((c) => c.bucket === 'pending')) {
      console.log('    Checks pendientes. Esperando 30s...');
      if (options.isShip) {
        sleepMs(30000);
        continue;
      }
      break;
    }

    const logs = captureFailedRunLogs(prNumber);
    if (!options.isShip) {
      console.log('    (Dry-run) Errores detectados:\n' + logs.slice(0, 500));
      resolved = false;
      break;
    }

    console.log('    Aplicando heuristicas deterministas...');
    if (workingTreeDirty()) {
      throw new Error(
        'El worktree tiene cambios anteriores a las heuristicas: pr-fix solo commitea lo que sus fixers generan. ' +
          'Commitea o guarda en stash los cambios ajenos antes de usar --ship.'
      );
    }
    const pythonFix = applyPythonLintFix();
    if (pythonFix) console.log(`      python: ${pythonFix.slice(0, 80)}`);

    const stillDirty = workingTreeDirty();
    if (stillDirty) {
      const pushed = commitAndPush(branch);
      if (!pushed) {
        console.log('    Heuristicas no generaron cambios. Se requiere droid.');
      }
    } else {
      console.log('    Heuristicas no generaron cambios.');
    }

    const checksAfter = getPrChecks(prNumber);
    if (anyCheckFails(checksAfter)) {
      console.log('    Errores residuales. Invocando droid fixer...');
      invokeDroidFixer(logs, prNumber);
      break;
    }

    resolved = true;
    break;
  }

  if (iter >= options.maxIter && !resolved) {
    console.log(`\n  ⚠ Maximo de iteraciones (${options.maxIter}) alcanzado.`);
    if (options.isShip) {
      commentOnPr(
        prNumber,
        `Auto-fix no pudo resolver todos los errores en ${options.maxIter} intentos. ` +
          'Revisión manual necesaria. Logs disponibles en las runs de CI.'
      );
    }
  }

  if (resolved && options.doMerge) {
    console.log('\n  ── Auto-merge con guardia ──');
    const finalInfo = getPrInfo(prNumber);
    const finalChecks = getPrChecks(prNumber);
    const guard = canAutoMerge(finalInfo, finalChecks);
    if (guard.ok) {
      step(`Merge PR #${prNumber}`, () => mergePr(prNumber));
    } else {
      console.log('    ❌ Auto-merge bloqueado:');
      for (const r of guard.reasons) {
        console.log(`      - ${r}`);
      }
      console.log('    El PR queda listo para accion manual.');
    }
  } else if (!resolved && options.doMerge) {
    skip('Auto-merge', 'CI no resuelto despues del loop');
  } else if (resolved && !options.doMerge) {
    skip('Auto-merge', 'usa --merge para incluir');
  }

  return resolved;
}

function main() {
  const options = parseArgs(process.argv);
  printLoopBanner('Antares PR Fix Loop (auto-correction + auto-merge guard)', options.isShip, 'aplica fixes reales');

  try {
    step('Entorno (gh auth, fetch)', () => {
      requireGhAuth();
      trySh('git fetch origin 2>&1');
    });

    const resolved = step('Fix loop', () => runLoop(options));

    console.log('\n════════════════════════════════════════════');
    if (resolved) {
      console.log('  ✅ Loop resuelto: CI verde.');
    } else if (options.isShip) {
      console.log('  ⚠ Loop termino sin resolver todo. Ver logs arriba.');
    } else {
      console.log('  ✅ Dry-run completado. Usa --ship para aplicar fixes.');
    }
    console.log('════════════════════════════════════════════\n');
  } catch (err) {
    die(err.message || 'PR fix loop fallo.', err.code || 1);
  }
}

main();
