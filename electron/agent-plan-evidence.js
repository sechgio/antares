'use strict';

const { shared, bridge, conversation, sessions } = require('./agent-shared');
const { completeObservation, incompleteOutputPlan } = require('./agent-output-evidence');

async function validatePlanEvidence(args, turn, sessionId) {
  const steps = Array.isArray(args && args.steps) ? args.steps : [];
  return (
    incompleteOutputPlan(steps, turn) ||
    (await require('./agent-handoff').planConflict(sessionId, steps)) ||
    validateEvidenceRefs(steps, turn, sessionId)
  );
}

async function validateEvidenceRefs(steps, turn, sessionId) {
  const missing = [];
  const resultsBySession = new Map();
  const toolResult = async (source, id) => {
    if (!resultsBySession.has(source)) {
      const entries = await require('./agent-projection').allEntries(await conversation(source));
      resultsBySession.set(
        source,
        new Set(
          entries.flatMap((entry) => {
            const message = entry.model?.[0];
            return entry.kind === 'pi.tool-result' &&
              message &&
              completeObservation(shared.toolSpecs.get(message.toolName), message)
              ? [message.toolCallId]
              : [];
          }),
        ),
      );
    }
    return resultsBySession.get(source).has(id);
  };
  for (const step of steps) {
    if (!step || !step.evidence_ref || typeof step.evidence_ref !== 'object') continue;
    const ref = step.evidence_ref;
    const source = typeof ref.session_id === 'string' ? ref.session_id.trim() : '';
    const id = typeof ref.ref === 'string' ? ref.ref.trim() : '';
    if (!source && step.status !== 'done') continue;
    if (source) {
      const child = (await sessions())[source];
      const assigned =
        child &&
        !child.deleted &&
        child.delegation?.parent_session_id === sessionId &&
        child.delegation.step_id &&
        child.delegation.step_id === step.id;
      if (assigned && ref.kind === 'tool_call' && (await toolResult(source, id))) continue;
      if (assigned && ref.kind === 'artifact') {
        const { artifacts } = await bridge('agent_internal_artifacts', { session_id: source });
        if (artifacts?.some((artifact) => artifact.id === id)) continue;
      }
    } else if (ref.kind !== 'tool_call' || (turn.toolCallIds.get(id) ?? (await toolResult(sessionId, id)))) continue;
    missing.push(`«${String(step.title || '').slice(0, 80)}» referencia ${id || 'vacío'}`);
  }
  if (!missing.length) return '';
  return (
    `La evidencia de ${missing.join(', ')} no corresponde a ninguna herramienta ejecutada o artefacto de esta conversación o de la delegación asignada. ` +
    'Usa el id de una llamada observada o un artefacto de la delegación y su session_id.'
  );
}

module.exports = { validatePlanEvidence };
