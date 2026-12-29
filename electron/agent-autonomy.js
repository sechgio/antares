'use strict';

const { resolvePermission } = require('./agent-tool-permissions');
const { shared } = require('./agent-shared');
const { saveAutonomyDocument, removeAutonomyDocument } = require('./agent-profiles');

const EXAMPLES = [
  ['drafts_list', 'listar borradores'],
  ['templates_catalog', 'consultar plantillas'],
  ['web_read', 'leer una página'],
  ['drafts_save', 'guardar un borrador'],
  ['artifact_print', 'imprimir un documento'],
  ['skill_create', 'crear una skill'],
  ['cua_click', 'hacer clic en una app'],
  ['drafts_save', 'guardar con canal bloqueado', 'deny'],
  ['artifact_print', 'imprimir con canal bloqueado', 'deny'],
];

function policyPreview(mode, specs, rules = {}, toolRules = []) {
  return EXAMPLES.flatMap(([name, example, override]) => {
    const spec = specs.get(name);
    if (!spec) return [];
    const permission = resolvePermission(spec, { permission_mode: mode, tool_rules: toolRules }, rules);
    const decision = override || previewDecision(permission);
    return [{ name, example, decision }];
  });
}

function previewDecision({ level, direct }) {
  if (level === 'blocked') return 'deny';
  if (level === 'needs_approval') return 'ask';
  return level === 'always_allow' && direct ? 'allow' : 'automatic';
}

function autonomyDocument(mode, rows, houseRules = '') {
  const examples = (decision) =>
    rows
      .filter((row) => row.decision === decision)
      .slice(0, 2)
      .map((row) => row.example)
      .join(', ');
  const actions = [
    ['allow', 'Actúa dentro del encargo'],
    ['automatic', 'Continúa si el motor aprueba'],
    ['ask', 'Pregunta'],
    ['deny', 'Para'],
  ];
  return (
    [
      '# AUTONOMY.md',
      `Modo ${mode}. Ejemplos sujetos a herramientas, grants y reglas vigentes.`,
      ...actions.flatMap(([decision, label]) => {
        const values = examples(decision);
        return values ? [`${label}: ${values}.`] : [];
      }),
      'Pregunta si falta permiso o un dato imprescindible. Respeta los bloqueos.',
      'Siempre pregunta por pagos, contraseñas y herramientas NEVER_AUTO_APPROVE (enviar correo o Slack, crear skills y actuar en apps). El usuario paga.',
      '## Reglas de la casa (dentro de estos límites)',
      houseRules,
    ]
      .filter(Boolean)
      .join('\n') + '\n'
  );
}

function refreshAutonomy(session, profile) {
  if (!session?.profile || session.deleted || (!profile && !session.profile.portable)) return '';
  const mode = session.permission_mode || 'auto';
  const rules = { ...shared.globalRules, ...session.approval_rules };
  const markdown = autonomyDocument(mode, policyPreview(mode, shared.toolSpecs, rules, session.tool_rules), profile?.house_rules);
  saveAutonomyDocument(shared.state.dir, session, markdown);
  return markdown;
}

function clearAutonomy(session) {
  removeAutonomyDocument(shared.state.dir, session);
}

module.exports = { policyPreview, autonomyDocument, refreshAutonomy, clearAutonomy };
