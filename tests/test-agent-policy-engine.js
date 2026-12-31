'use strict';

const { assert, finish } = require('./helpers/harness');
const engine = require('../electron/agent-policy-engine');
const { NEVER_AUTO_APPROVE } = require('../electron/agent-tool-gating');
const { handleAgentCall } = require('../electron/agent-handlers');

const WINDOWS = process.platform === 'win32';
const ROOT = WINDOWS ? 'C:\\workspace' : '/workspace';
const FILE = WINDOWS ? 'C:\\workspace\\inbox\\a.xlsx' : '/workspace/inbox/a.xlsx';
const OUTSIDE = WINDOWS ? 'C:\\other\\b.xlsx' : '/other/b.xlsx';
const SIBLING = WINDOWS ? 'C:\\workspace-evil\\c.xlsx' : '/workspace-evil/c.xlsx';

function throws(fn) {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

try {
  assert(engine.validateScopedRules(null).length === 0, 'sin reglas devuelve lista vacía');
  const valid = engine.validateScopedRules([
    { scope: 'command', value: 'git status', decision: 'allow' },
    { scope: 'path', value: ROOT, decision: 'allow' },
    { scope: 'domain', value: 'Example.COM.', decision: 'deny' },
    { scope: 'app', value: 'Excel', decision: 'ask' },
    { scope: 'mcp', value: 'servidor/herramienta', decision: 'allow' },
  ]);
  assert(valid.length === 5, 'acepta las cinco clases de scope');
  assert(valid[2].value === 'example.com', 'el dominio se normaliza a minúsculas sin punto final');
  assert(valid[3].value === 'excel', 'la app se normaliza a minúsculas');
  assert(
    throws(() => engine.validateScopedRules({})),
    'un mapa no es una lista de reglas',
  );
  assert(
    throws(() => engine.validateScopedRules([{ scope: 'nope', value: 'x', decision: 'allow' }])),
    'scope desconocido',
  );
  assert(
    throws(() => engine.validateScopedRules([{ scope: 'path', value: 'x', decision: 'nope' }])),
    'decisión desconocida',
  );
  assert(
    throws(() => engine.validateScopedRules([{ scope: 'path', value: '', decision: 'deny' }])),
    'valor vacío',
  );
  assert(
    throws(() =>
      engine.validateScopedRules([
        { scope: 'command', value: 'git', decision: 'allow' },
        { scope: 'command', value: 'git', decision: 'deny' },
      ]),
    ),
    'duplicados se rechazan',
  );

  const rootValue = WINDOWS ? 'C:\\' : '/';
  assert(
    throws(() => engine.validateScopedRules([{ scope: 'path', value: rootValue, decision: 'allow' }])),
    'no se puede permitir el disco completo',
  );
  assert(
    !throws(() => engine.validateScopedRules([{ scope: 'path', value: rootValue, decision: 'deny' }])),
    'sí se puede bloquear el disco completo',
  );
  assert(
    throws(() => engine.validateScopedRules([{ scope: 'path', value: `${ROOT}*`, decision: 'allow' }])),
    'las rutas allow no admiten comodines',
  );
  assert(
    throws(() => engine.validateScopedRules([{ scope: 'command', value: 'git status > out', decision: 'allow' }])),
    'un comando allow no puede contener redirección',
  );
  assert(
    throws(() => engine.validateScopedRules([{ scope: 'command', value: '&&', decision: 'allow' }])),
    'un comando allow necesita un comando concreto',
  );
  assert(
    throws(() => engine.validateScopedRules([{ scope: 'domain', value: 'x', decision: 'allow' }])),
    'un dominio allow necesita un host válido',
  );

  assert(engine.autoApprovalSource({
    mode: 'full', rule: 'allow', neverAutoApprove: true, webAllowed: () => true, scoped: { decision: 'allow' },
  }) === null, 'ni la regla con alcance ni el dominio de confianza evitan la aprobación individual');
  const shellTargets = engine.extractTargets('shell_run', { command: 'git status' });
  assert(shellTargets.command === 'git status', 'extrae el comando de shell_run');
  const fsTargets = engine.extractTargets('fs_write', { path: FILE });
  assert(fsTargets.paths.includes(FILE), 'extrae la ruta de fs_write');
  const webTargets = engine.extractTargets('web_click', {}, { domain: 'example.com' });
  assert(webTargets.domain === 'example.com', 'el dominio sale del contexto de aprobación');
  const openTargets = engine.extractTargets('web_open', { url: 'https://sub.example.com/page' });
  assert(openTargets.domain === 'sub.example.com', 'web_open extrae el dominio de la url');
  const bareOpenTargets = engine.extractTargets('web_open', { url: 'evil.example/path' });
  assert(bareOpenTargets.domain === 'evil.example', 'web_open extrae el dominio aunque falte el esquema');
  const cuaTargets = engine.extractTargets('cua_click', {}, { computer: { app: 'excel' } });
  assert(cuaTargets.app === 'excel', 'la app sale del contexto computer');
  const mcpTargets = engine.extractTargets('mcp__github__create_issue', {});
  assert(mcpTargets.mcp_server === 'github' && mcpTargets.mcp_tool === 'create_issue', 'descompone herramientas MCP');
  const mcp2Targets = engine.extractTargets('mcp2__srv-0123456789ab__do-0123456789ab', {});
  assert(mcp2Targets.mcp_server === 'srv-0123456789ab', 'también el formato mcp2');

  assert(engine.commandMatches('git', 'git status', true), 'prefijo de tokens coincide');
  assert(engine.commandMatches('git status', 'git status', true), 'comando completo coincide');
  assert(!engine.commandMatches('git status', 'git statusx', true), 'los tokens son completos, no subcadenas');
  assert(!engine.commandMatches('git status', 'git diff', true), 'otro subcomando no coincide');
  assert(
    !engine.commandMatches('git', 'git status && rm file', true),
    'allow estricto: un segmento que no coincide rompe el match',
  );
  assert(
    engine.commandMatches('git', 'git status && git diff', true),
    'allow estricto: todos los segmentos git coinciden',
  );
  assert(engine.commandMatches('rm', 'git status && rm file', false), 'deny amplio: basta un segmento coincidente');
  assert(!engine.commandMatches('git', 'git status > out.txt', true), 'la redirección bloquea el match de allow');
  assert(!engine.commandMatches('git', 'echo $(whoami)', true), 'la ejecución dinámica bloquea el match de allow');
  assert(engine.commandMatches('echo', 'echo $(whoami)', false), 'la ejecución dinámica no bloquea el match de deny');
  for (const [rule, command] of [
    ['git', 'git status & Get-Location'],
    ['Get-Content', 'Get-Content { Get-Location }'],
    ['Get-Content', 'Get-Content }'],
    ['Get-Content', 'Get-Content @(Get-Location)'],
    ['Get-Content', 'Get-Content @{ Name = "local" }'],
    ['git', 'git status\ngit diff'],
    ['git', 'git status\rgit diff'],
    ['Get-Content', String.raw`Get-Content \\server\share\file.txt`],
    ['Get-Content', 'Get-Content "//server/share/file name.txt"'],
    ['Get-Content', 'Get-Content local.txt,//server/share/file.txt'],
    ['Get-Content', 'Get-Content -LiteralPath:"//server/share/file.txt"'],
    ['Get-Content', 'Get-Content “//server/share/file.txt”'],
  ]) {
    assert(!engine.commandMatches(rule, command, true), `allow no cubre ${JSON.stringify(command)}`);
  }
  for (const [prefix, command] of [
    ['git', 'git config --list'],
    ['git remote', 'git remote remove origin'],
    ['git branch', 'git branch -D topic'],
    ['git branch', 'git branch --del topic'],
    ['git tag', 'git tag --delete v1'],
    ['git', 'git push origin topic'],
    ['git', 'git “push” origin topic'],
    ['git reset', 'git reset --hard HEAD'],
    ['git clean', 'git clean -fd'],
    ['npm', 'npm publish ./package'],
    ['git.exe', 'git.exe -C repo "config" --list'],
    ['npm.cmd', 'npm.cmd --access public publish'],
  ]) {
    assert(!engine.commandMatches(prefix, command, true), `${prefix} no cubre ${command} por prefijo`);
    assert(engine.commandMatches(prefix, command, false), `deny de ${prefix} sigue cubriendo ${command}`);
    const [stored] = engine.validateScopedRules([{ scope: 'command', value: command, decision: 'allow' }]);
    assert(engine.commandMatches(stored.value, command, true), `la regla guardada sí coincide con ${command}`);
    assert(!engine.commandMatches(stored.value, `${command} extra`, true), `${command} no permite agregar argumentos`);
    assert(!engine.commandMatches(stored.value, `${command} && ${command}`, true), `${command} no permite encadenarlo`);
  }
  for (const command of ['git branch --list', 'git tag --list', 'git reset --soft HEAD']) {
    assert(engine.commandMatches('git', command, true), `se conserva el permiso por prefijo para ${command}`);
  }
  const uncCommand = 'Get-Content "//server/share/file.txt"';
  assert(!engine.commandMatches(uncCommand, uncCommand, true), 'ni una regla exacta permite rutas UNC');
  assert(engine.commandMatches('Get-Content', uncCommand, false), 'una regla deny sigue cubriendo rutas UNC');
  assert(
    !engine.commandMatches('git status', 'git status\nRemove-Item x', true),
    'un salto de línea separa comandos y no hereda allow',
  );
  assert(
    !engine.commandMatches('git', 'git status\r\nRemove-Item x', true),
    'CRLF tampoco permite ocultar un segundo comando',
  );
  assert(
    engine.commandMatches('remove-item', 'git status\nRemove-Item x', false),
    'deny amplio sigue detectando cualquier comando multilínea',
  );

  assert(engine.pathMatches(ROOT, FILE), 'la regla cubre archivos bajo la carpeta');
  assert(engine.pathMatches(ROOT, ROOT), 'la carpeta exacta coincide');
  assert(!engine.pathMatches(ROOT, OUTSIDE), 'una ruta fuera no coincide');
  assert(!engine.pathMatches(ROOT, SIBLING), 'un prefijo sin frontera de carpeta no coincide');

  assert(engine.domainMatches('example.com', 'example.com'), 'dominio exacto');
  assert(engine.domainMatches('example.com', 'sub.example.com'), 'subdominio cubierto');
  assert(!engine.domainMatches('example.com', 'notexample.com'), 'sin frontera de etiqueta no coincide');
  assert(!engine.domainMatches('example.com', 'example.com.evil.com'), 'un dominio que lo contiene no es subdominio');

  const targets = { command: 'git status', paths: [FILE], domain: 'example.com', app: 'excel' };
  const denyWins = engine.evaluateScoped(
    [
      { scope: 'command', value: 'git', decision: 'allow' },
      { scope: 'command', value: 'git status', decision: 'deny' },
    ],
    targets,
  );
  assert(denyWins.decision === 'deny' && denyWins.rule.value === 'git status', 'deny gana aunque haya allow');
  const askForces = engine.evaluateScoped(
    [
      { scope: 'command', value: 'git', decision: 'allow' },
      { scope: 'command', value: 'git status', decision: 'ask' },
    ],
    targets,
  );
  assert(askForces.decision === 'ask', 'ask fuerza revisión manual sobre allow');
  const askRemove = [{ scope: 'command', value: 'Remove-Item', decision: 'ask' }];
  assert(engine.evaluateScoped(askRemove, { command: 'Get-ChildItem; Remove-Item archivo' })?.decision === 'ask',
    'una regla de preguntar se aplica aunque solo un segmento del comando coincida');
  assert(!engine.evaluateScoped(askRemove, { command: 'Get-ChildItem' }),
    'la regla de preguntar no afecta a una consulta independiente');
  const askSensitive = engine.evaluateScoped(
    [
      { scope: 'command', value: 'git', decision: 'ask' },
      { scope: 'command', value: 'git push origin topic', decision: 'allow' },
    ],
    { command: 'git push origin topic' },
  );
  assert(askSensitive?.decision === 'ask', 'ask por prefijo fuerza revisión sobre un allow exacto sensible');
  const mostSpecific = engine.evaluateScoped(
    [
      { scope: 'command', value: 'git', decision: 'deny' },
      { scope: 'command', value: 'git status', decision: 'deny' },
    ],
    targets,
  );
  assert(mostSpecific.rule.value === 'git status', 'entre denies gana el más específico para explicar');
  assert(
    engine.evaluateScoped([{ scope: 'command', value: 'git', decision: 'allow' }], targets).decision === 'allow',
    'allow simple se evalúa',
  );
  assert(
    engine.evaluateScoped([{ scope: 'command', value: 'npm', decision: 'allow' }], targets) === null,
    'sin match no hay decisión',
  );
  assert(engine.evaluateScoped([], targets) === null, 'sin reglas no hay decisión');

  const mcpEval = engine.evaluateScoped([{ scope: 'mcp', value: 'github', decision: 'allow' }], {
    mcp_server: 'github',
    mcp_tool: 'create_issue',
  });
  assert(mcpEval.decision === 'allow', 'la regla de servidor cubre todas sus herramientas');
  const mcpExact = engine.evaluateScoped(
    [
      { scope: 'mcp', value: 'github/create_issue', decision: 'deny' },
      { scope: 'mcp', value: 'github', decision: 'allow' },
    ],
    { mcp_server: 'github', mcp_tool: 'create_issue' },
  );
  assert(mcpExact.decision === 'deny', 'la regla exacta de herramienta MCP gana');

  const byId = engine.extractTargets('mcp2__app-notion-a1b2c3d4e5f6__notion-search-f6e5d4c3b2a1', {}, {
    mcp_server: 'Mi Notion', mcp_tool: 'notion-search', mcp_server_id: 'app-notion',
  });
  assert(byId.mcp_server === 'mi notion' && byId.mcp_server_id === 'app-notion', 'conserva nombre e id del servidor');
  const idRule = engine.evaluateScoped([{ scope: 'mcp', value: 'app-notion/notion-search', decision: 'allow' }], byId);
  assert(idRule && idRule.decision === 'allow', 'una regla por id cubre la herramienta aunque el nombre tenga espacios');
  const otherTool = engine.evaluateScoped([{ scope: 'mcp', value: 'app-notion/notion-create', decision: 'allow' }], byId);
  assert(otherTool === null, 'la regla por id sigue siendo exacta por herramienta');

  const realTargets = engine.extractTargets(
    'mcp2__github-a1b2c3d4e5f6__create_issue-f6e5d4c3b2a1',
    {},
    { mcp_server: 'GitHub', mcp_tool: 'create_issue' },
  );
  assert(realTargets.mcp_server === 'github', 'la regla usa el nombre que el usuario ve en Conexiones');
  assert(realTargets.mcp_tool === 'create_issue', 'y la herramienta real, no el alias con hash');
  const mcp2Rule = engine.evaluateScoped(
    [{ scope: 'mcp', value: 'github/create_issue', decision: 'allow' }],
    realTargets,
  );
  assert(mcp2Rule.decision === 'allow', 'una regla github/create_issue matchea herramientas mcp2 reales');
  const mcp2Deny = engine.evaluateScoped(
    [{ scope: 'mcp', value: 'github/delete_repo', decision: 'deny' }],
    realTargets,
  );
  assert(!mcp2Deny || mcp2Deny.decision !== 'deny', 'otra herramienta no hereda el deny');
  const fallback = engine.extractTargets('mcp2__srv-0123456789ab__do-0123456789ab', {});
  assert(fallback.mcp_server === 'srv-0123456789ab', 'sin contexto cae al parseo del nombre');
} catch (err) {
  console.error(err);
  process.exit(1);
}

(async () => {
  try {
    const cases = new Map([
      ['fs_read', ['allow', 'allow', 'allow']],
      ['web_open', ['ask', 'allow', 'allow']],
      ['web_click', ['ask', 'ask', 'allow']],
      ['fs_write', ['ask', 'ask', 'allow']],
      ['shell_run', ['ask', 'ask', 'allow']],
      ['terminal_denied', ['block', 'block', 'block']],
      ...[...NEVER_AUTO_APPROVE].map((action) => [action, ['ask', 'ask', 'block']]),
    ]);
    for (const [index, mode] of ['ask', 'auto', 'full'].entries()) {
      const rows = await handleAgentCall('agent_policy_preview', { mode });
      assert(rows.length === cases.size, `${mode}: devuelve todas las acciones canónicas`);
      assert(new Set(rows.map(({ action }) => action)).size === cases.size, `${mode}: cada acción aparece una vez`);
      for (const { action, label, decision, alwaysAsk } of rows) {
        assert(label && decision === cases.get(action)?.[index], `${mode}: ${action} coincide con la puerta de aprobación`);
        assert(alwaysAsk === (mode !== 'full' && NEVER_AUTO_APPROVE.has(action)), `${mode}: ${action} indica si siempre pregunta`);
      }
    }
    const selected = await handleAgentCall('agent_policy_preview', {
      mode: 'full', sampleActions: ['slack_post', 'web_open'],
    });
    assert(selected.map(({ action }) => action).join() === 'slack_post,web_open', 'evalúa solo la selección en orden');
    await handleAgentCall('agent_policy_preview', { mode: 'full', sampleActions: ['unknown'] }).then(
      () => assert(false, 'no evalúa ejemplos desconocidos'),
      (error) => assert(error.message === 'Ejemplo de permiso desconocido', 'rechaza una acción fuera del catálogo'),
    );

    const writeInput = engine.securityReviewInput(
      'fs_write',
      { path: 'C:/tmp/nota.txt', content: 'secreto-grande' },
      undefined,
      'filesystem',
    );
    assert(
      writeInput.action === 'fs_write' && writeInput.paths.includes('C:/tmp/nota.txt'),
      'el input del revisor conserva acción y ruta',
    );
    assert(!('content' in writeInput), 'el input mínimo no incluye el contenido de escritura');

    let prompt = '';
    const caution = await engine.reviewSecurity(writeInput, async (promptText) => {
      prompt = promptText;
      return '{"verdict":"caution","reason":"escribe fuera de la carpeta de trabajo"}';
    });
    assert(caution && caution.verdict === 'caution', 'el proveedor simulado devuelve caution');
    assert(caution.reason === 'escribe fuera de la carpeta de trabajo', 'el revisor conserva la razón breve');
    assert(!prompt.includes('secreto-grande'), 'el prompt no transmite contenido ajeno al objetivo de la acción');
    assert(prompt.includes('input no confiable'), 'el prompt marca la acción como input no confiable');

    const block = await engine.reviewSecurity({ action: 'shell_run', command: 'rm -rf /' }, async () => ({
      verdict: 'block',
      reason: 'borra el sistema de archivos',
    }));
    assert(block && block.verdict === 'block', 'el veredicto block se acepta');
    assert(
      engine.parseSecurityReview('{"verdict":"allow","reason":"seguro"}') === null,
      'allow no es un veredicto válido del revisor',
    );
    assert(engine.parseSecurityReview('no json') === null, 'una salida sin JSON se descarta');
    const parsed = engine.parseSecurityReview('prefijo {"verdict":"ok","reason":"sin riesgo adicional"} sufijo');
    assert(parsed && parsed.verdict === 'ok', 'el parser extrae el JSON aunque el modelo añada texto');
    const longReason = engine.parseSecurityReview({ verdict: 'caution', reason: `  ${'x'.repeat(400)}  ` });
    assert(longReason.reason.length === 300, 'la razón queda acotada');

    const thrown = await engine.reviewSecurity({ action: 'shell_run' }, async () => {
      throw new Error('proveedor caído');
    });
    assert(thrown === null, 'un proveedor caído no cambia el flujo');
    const invalid = await engine.reviewSecurity({ action: 'shell_run' }, async () => '{"verdict":"nope","reason":"x"}');
    assert(invalid === null, 'un veredicto desconocido no cambia el flujo');
    const timedOut = await engine.reviewSecurity({ action: 'shell_run' }, () => new Promise(() => {}), {
      timeoutMs: 20,
    });
    assert(timedOut === null, 'un timeout del revisor no cambia el flujo');

    finish();
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();
