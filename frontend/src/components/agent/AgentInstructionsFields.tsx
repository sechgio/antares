import Textarea from '../ui/Textarea';
import type { AgentProfile } from '../../api/agentApi';

type Guidance = { instructions: string; houseRules: string };

export function guidanceSave({ instructions, houseRules }: Guidance, profile: AgentProfile | null) {
  const changed = houseRules !== (profile?.house_rules ?? '');
  const fields = { instructions, ...(changed ? { house_rules: houseRules } : {}) };
  if (!profile) return { fields, message: 'Agente creado' };
  const message = changed
    ? 'Reglas de la casa actualizadas. Los demás cambios se aplicarán a conversaciones nuevas.'
    : 'Agente actualizado. Los cambios se aplicarán a conversaciones nuevas.';
  return { fields, message };
}

export default function AgentInstructionsFields({
  value,
  onChange,
  showHouseRules,
}: {
  value: Guidance;
  onChange: (value: Guidance) => void;
  showHouseRules: boolean;
}) {
  return (
    <>
      <Textarea
        value={value.instructions}
        onChange={(event) => onChange({ ...value, instructions: event.target.value })}
        maxLength={4000}
        rows={5}
        aria-label="Indicaciones del agente"
        className="w-full resize-none text-base leading-relaxed"
        placeholder="Quién es y qué hace (opcional)"
      />
      {showHouseRules && (
        <div className="space-y-1.5">
          <label htmlFor="agent-house-rules" className="text-base text-[var(--text-secondary)]">
            Reglas de la casa
          </label>
          <Textarea
            id="agent-house-rules"
            value={value.houseRules}
            onChange={(event) => onChange({ ...value, houseRules: event.target.value })}
            maxLength={2000}
            rows={3}
            aria-describedby="agent-house-rules-hint"
            className="w-full"
          />
          <p id="agent-house-rules-hint" className="text-xs leading-relaxed text-[var(--text-muted)]">
            Se aplican desde el próximo turno. Los permisos de la conversación tienen prioridad.
          </p>
        </div>
      )}
    </>
  );
}
