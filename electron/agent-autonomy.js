'use strict';

const { initialToolDecision, NEVER_AUTO_APPROVE } = require('./agent-tool-gating');
const { automaticApprovalSource } = require('./agent-tool-approval');
const { channelFor } = require('./agent-channels');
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

function policyPreview(mode, specs, rules = {}) {
  return EXAMPLES.flatMap(([name, example, override]) => {
    const spec = specs.get(name);
    if (!spec) return [];
    const rule = override ?? rules[spec.channel || channelFor(name, spec.module)];
    const initial = initialToolDecision({ name }, spec, mode, rule);
    const auto = !initial && automaticApprovalSource(name, { mode, rule }, null, NEVER_AUTO_APPROVE, () => false);
    return [{ name, example, decision: initial ?? (auto ? 'automatic' : 'ask') }];
  });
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
  const markdown = autonomyDocument(mode, policyPreview(mode, shared.toolSpecs, rules), profile?.house_rules);
  try {
    saveAutonomyDocument(shared.state.dir, session, markdown);
  } catch {
    // El documento de disco es una copia derivada. El turno usa la política recién generada.
  }
  return markdown;
}

function clearAutonomy(session) {
  try {
    removeAutonomyDocument(shared.state.dir, session);
  } catch {
    // El borrado del perfil o la conversación es independiente de la copia derivada.
  }
}

module.exports = { policyPreview, autonomyDocument, refreshAutonomy, clearAutonomy };
