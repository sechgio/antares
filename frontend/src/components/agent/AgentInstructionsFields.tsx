import Button from '../ui/Button';
import Textarea from '../ui/Textarea';
import type { AgentProfile } from '../../api/agentApi';

import ResponseControls from './ResponseControls';

const TEMPLATE = `## Trabajo
Ayudo a [quién] a conseguir [objetivo y entrega].

## De qué parto
Consulto [fuentes autorizadas]. Si falta [dato imprescindible], lo pido antes de continuar.

## Cómo trabajo
Primero [pasos]. Compruebo [criterio de éxito] y entrego [formato].

## Qué recuerdo
Conservo [preferencias aprobadas] cuando la memoria está habilitada. Excluyo datos sensibles.

## Rutinas que puedo ofrecer
Propongo [tarea y frecuencia] y espero confirmación antes de programarla.

## Reglas
Respeto [límites]. Si algo falla, indico qué ocurrió y qué queda pendiente.`;

type Guidance = { instructions: string; houseRules: string; soul: string; user: string | undefined };

export function initialGuidance(profile: AgentProfile | null, instructions: string): Guidance {
  return { instructions, houseRules: profile?.house_rules ?? '', soul: profile?.soul ?? '',
    user: profile?.id === 'antares-personal' ? profile.user ?? '' : undefined };
}

export function guidanceSave({ instructions, houseRules, soul, user }: Guidance, profile: AgentProfile | null) {
  const changed = houseRules !== (profile?.house_rules ?? '');
  const fields = { instructions, ...(changed ? { house_rules: houseRules } : {}),
    ...(soul !== (profile?.soul ?? '') && { soul }), ...(user !== undefined && user !== (profile?.user ?? '') && { user }) };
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
  const original = value.instructions;
  const suffix = original === TEMPLATE ? TEMPLATE : '\n\n' + TEMPLATE;
  const remove = original.endsWith(suffix);
  const next = remove ? original.slice(0, -suffix.length) : original ? original + suffix : TEMPLATE;
  const instructions = (
    <>
      <Textarea
        value={value.instructions}
        onChange={(event) => onChange({ ...value, instructions: event.target.value })}
        maxLength={16000}
        rows={5}
        aria-label="Indicaciones del agente"
        className="w-full resize-none text-base leading-relaxed"
        placeholder="Quién es y qué hace (opcional)"
      />
      <Button type="button" size="sm" variant="ghost"
        disabled={!remove && (next.length > 16000 || original.includes('## Rutinas que puedo ofrecer'))}
        onClick={() => onChange({ ...value, instructions: next })}>
        {remove ? 'Quitar plantilla' : 'Añadir plantilla'}
      </Button>
    </>
  );
  const controls = <>
    {value.user !== undefined && <ResponseControls personal value={value.user} change={user => onChange({ ...value, user })} />}
    <ResponseControls value={value.soul} change={soul => onChange({ ...value, soul })} />
  </>;
  if (!showHouseRules) return <>{instructions}{controls}</>;
  return (
    <>
      <div className="space-y-1.5">
        <span className="block text-sm text-[var(--text-secondary)]">Indicaciones</span>
        {instructions}
      </div>
      {controls}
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
