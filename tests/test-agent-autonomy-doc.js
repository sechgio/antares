'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');
const { shared } = require('../electron/agent-shared');
const toolRegistry = require('../electron/agent-tool-registry');
const { policyPreview, autonomyDocument } = require('../electron/agent-autonomy');
const { basePromptEstimate } = require('../electron/agent-prompt-budget');
const { withAutonomyDocument } = require('../electron/agent-prompts');
const { serializeTranscript } = require('../electron/agent-compaction');
const { agentPrompt } = require('../shared/budgets.json');

test('AUTONOMY.md coincide con los permisos base del catálogo y cabe en agentPrompt', async () => {
  const root = path.resolve(__dirname, '..');
  const catalog = JSON.parse(
    execFileSync(
      'uv',
      ['run', '--project', '.', '--locked', '--extra', 'dev', 'python', 'scripts/dump_agent_tool_specs.py'],
      { cwd: root, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' }, windowsHide: true },
    ),
  );
  shared.deps = { bridge: async () => catalog, chord: { BACKGROUND_CONTEXT: {} } };
  shared.state = { harness: { snapshot: async () => ({}) } };
  const specs = await toolRegistry.allToolSpecs();
  const byName = new Map(specs.map((spec) => [spec.name, spec]));
  const expected = {
    ask: ['allow', 'allow', 'ask', 'ask', 'ask', 'ask', 'ask', 'deny', 'deny'],
    auto: ['allow', 'allow', 'allow', 'ask', 'ask', 'ask', 'ask', 'deny', 'deny'],
    full: ['allow', 'allow', 'allow', 'deny', 'automatic', 'deny', 'deny', 'deny', 'deny'],
  };
  for (const [mode, decisions] of Object.entries(expected)) {
    const rows = policyPreview(mode, byName);
    assert.deepEqual(
      rows.map((row) => row.decision),
      decisions,
      mode,
    );
    const markdown = autonomyDocument(mode, rows);
    assert.match(markdown, /^# AUTONOMY\.md\nModo /);
    if (mode === 'full') assert.match(markdown, /No solicites aprobaciones. Explica cada bloqueo/);
    else assert.match(markdown, /Siempre pregunta por pagos, contraseñas y herramientas NEVER_AUTO_APPROVE/);
    assert.match(markdown, /El usuario paga/);
    for (const line of markdown.split('\n').filter((text) => /^(Actúa|Continúa)/.test(text))) {
      assert.ok(!rows.some((row) => ['ask', 'deny'].includes(row.decision) && line.includes(row.example)));
    }
  }
  const printing = byName.get('artifact_print');
  const denied = policyPreview('full', byName, { [printing.channel || 'printing']: 'deny' });
  assert.ok(denied.filter((row) => row.name === 'artifact_print').every((row) => row.decision === 'deny'));
  const estimate = await basePromptEstimate(specs, {
    defaultToolNames: toolRegistry.defaultToolNames,
    reminderTexts: require('../electron/agent-loop').reminderTexts,
  });
  assert.ok(estimate.tokens <= agentPrompt.maxTokens, `${estimate.tokens} > ${agentPrompt.maxTokens}`);
});

test('el documento se añade solo a la petición del proveedor y se excluye del texto para memoria', () => {
  const system = { role: 'system', content: '', sections: { instructions: 'SOUL.md · IDENTITY.md · USER.md' } };
  const user = { role: 'user', content: 'Revisa el informe.' };
  const messages = [system, user];
  const markdown = autonomyDocument('ask', [], 'Pide el visto bueno a Ana.');
  assert.equal(withAutonomyDocument(messages, markdown)[0].sections.autonomy, markdown);
  assert.ok(!JSON.stringify(messages).includes('AUTONOMY.md'));
  assert.equal(serializeTranscript(withAutonomyDocument(messages, markdown)), '[Usuario]: Revisa el informe.');
});
