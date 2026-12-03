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
  const instructions = (
    <Textarea
      value={value.instructions}
      onChange={(event) => onChange({ ...value, instructions: event.target.value })}
      maxLength={4000}
      rows={5}
      aria-label="Indicaciones del agente"
      className="w-full resize-none text-base leading-relaxed"
      placeholder="Quién es y qué hace (opcional)"
    />
  );
  if (!showHouseRules) return instructions;
  return (
    <>
      <div className="space-y-1.5">
        <span className="block text-sm text-[var(--text-secondary)]">Indicaciones</span>
        {instructions}
      </div>
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor="agent-house-rules" className="text-sm text-[var(--text-secondary)]">Reglas de la casa</label>
          <span id="agent-house-rules-hint" className="text-xs text-[var(--text-muted)]">Se aplican desde el próximo turno</span>
        </div>
        <Textarea
          id="agent-house-rules"
          value={value.houseRules}
          onChange={(event) => onChange({ ...value, houseRules: event.target.value })}
          maxLength={2000}
          rows={3}
          aria-describedby="agent-house-rules-hint"
          className="w-full resize-none"
        />
      </div>
    </>
  );
}
