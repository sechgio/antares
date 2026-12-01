import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, LayoutTemplate, Pencil, X } from 'lucide-react';
import { agentApi, type AgentMemoryScope, type AgentModelRef, type AgentProfile, type AgentRole, type AgentToolSpec } from '../../api/agentApi';
import type { AiProviderSpec } from '../../api/aiProvidersApi';
import { errorMessage } from '../../utils/errors';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { SegmentedControl } from '../ui/SegmentedControl';
import Textarea from '../ui/Textarea';
import Toggle from '../ui/Toggle';
import { AGENT_AVATAR_COLORS, BOT_MASCOT_IDS, BotAvatar, botMascotFor } from './AgentAvatar';
import AgentRoutines from './AgentRoutines';
import BotTemplatePicker from './BotTemplatePicker';
import ModelPicker from './ModelPicker';
import { METHOD_LABELS } from './methodLabels';
import type { AgentProfileProposal } from './AgentProfileProposalCard';

const FIELD = 'grid grid-cols-[96px_1fr] items-start gap-3 px-3 py-2.5';
const LABEL = 'pt-1.5 text-[13px] text-[var(--text-secondary)]';
const NO_MODEL = { provider: '', model: '' };

const ROLE_HINT: Record<AgentRole, string> = {
  explorer: 'Solo lee datos; investiga y reúne evidencia.',
  reviewer: 'Solo lee datos; revisa, contrasta y emite un veredicto.',
  worker: 'Puede ejecutar efectos; cada acción pedirá tu aprobación en la conversación que delega.',
};

const MEMORY_HINT: Record<AgentMemoryScope, string> = {
  'shared-read': 'Lee la memoria general y la suya; lo que aprende queda solo para este agente.',
  own: 'Solo lee y guarda su propia memoria; no ve la memoria general.',
  none: 'No recibe recuerdos ni puede guardarlos.',
};

function editorDraft(profile: AgentProfile | null, proposal: AgentProfileProposal | undefined, mascot: string) {
  const fields = profile ?? proposal;
  return {
    name: fields?.name ?? '',
    description: fields?.description ?? '',
    instructions: fields?.instructions ?? '',
    identity: profile ? { id: profile.id } : proposal ? { proposal_id: proposal.id } : {},
    appearance: mascot || profile?.mascot ? { mascot } : {},
  };
}

export default function AgentEditor({ profile, proposal, canStartChat = true, providers = [], onClose, onSaved, onDeleted }: {
  profile: AgentProfile | null;
  proposal?: AgentProfileProposal;
  canStartChat?: boolean;
  providers?: AiProviderSpec[];
  onClose: () => void;
  onSaved: (profile: AgentProfile) => void;
  onDeleted: (id: string) => void;
}) {
  const { addToast } = useToast();
  const { confirm } = useDialog();
  const [mascot, setMascot] = useState(profile?.mascot ?? '');
  const draft = editorDraft(profile, proposal, mascot);
  const [name, setName] = useState(draft.name);
  const [color, setColor] = useState(profile?.color ?? '');
  const [description, setDescription] = useState(draft.description);
  const [role, setRole] = useState<AgentRole>(profile?.role ?? 'explorer');
  const [memoryScope, setMemoryScope] = useState<AgentMemoryScope>(profile?.memory_scope ?? 'shared-read');
  const [model, setModel] = useState<{ provider: string; model: string } | null>(profile?.model ?? null);
  const [fallbackModels, setFallbackModels] = useState(profile?.fallback_models ?? []);
  const [internalModel, setInternalModel] = useState(profile?.internal_model ?? null);
  const [dailyTokens, setDailyTokens] = useState(profile?.daily_tokens ? String(profile.daily_tokens) : '');
  const [dailyUsd, setDailyUsd] = useState(profile?.daily_usd ? String(profile.daily_usd) : '');
  const [maxRoutines, setMaxRoutines] = useState(profile?.max_routines?.toString() ?? '');
  const [routineMinMinutes, setRoutineMinMinutes] = useState(profile?.routine_min_minutes?.toString() ?? '');
  const [dreaming, setDreaming] = useState(profile?.dreaming ?? false);
  const [recencyHalfLife, setRecencyHalfLife] = useState(String(profile?.recency_half_life_days ?? 14));
  const [instructions, setInstructions] = useState(draft.instructions);
  const [starter, setStarter] = useState(profile?.starter ?? '');
  const [allTools, setAllTools] = useState(profile ? profile.tools === null : true);
  const [selected, setSelected] = useState<Set<string>>(new Set(profile?.tools ?? []));
  const [denied, setDenied] = useState<Set<string>>(new Set(profile?.tools_deny ?? []));
  const [tools, setTools] = useState<AgentToolSpec[]>([]);
  const [saving, setSaving] = useState(false);
  const [browsingTemplates, setBrowsingTemplates] = useState(false);
  const [pickingLook, setPickingLook] = useState(false);
  const savingRef = useRef(false);
  const seed = profile?.id ?? (name || 'nuevo-agente');
  const shownMascot = botMascotFor(seed, mascot);
  const mascotIndex = BOT_MASCOT_IDS.indexOf(shownMascot);
  const nearMascot = (step: number) => BOT_MASCOT_IDS[(mascotIndex + step + BOT_MASCOT_IDS.length) % BOT_MASCOT_IDS.length];
  const stepMascot = (step: number) => setMascot(nearMascot(step));

  useEffect(() => {
    let cancelled = false;
    agentApi.agentToolsList().then((res) => { if (!cancelled) setTools(res.tools); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const groups = useMemo(() => [
    { label: 'Lectura directa', items: tools.filter((t) => !t.gated && t.kind !== 'mcp') },
    { label: 'Con aprobación', items: tools.filter((t) => t.gated && t.kind !== 'mcp') },
    { label: 'MCP', items: tools.filter((t) => t.kind === 'mcp') },
  ].filter((group) => group.items.length > 0), [tools]);

  const save = async () => {
    if (savingRef.current || !name.trim()) return;
    const parsedHalfLife = Number(recencyHalfLife);
    if (dreaming && (!Number.isInteger(parsedHalfLife) || parsedHalfLife < 1 || parsedHalfLife > 365)) {
      addToast({ message: 'La vida media de recencia debe ser un entero entre 1 y 365 días', type: 'error' });
      return;
    }
    const recencyDays = Number.isInteger(parsedHalfLife) && parsedHalfLife >= 1 && parsedHalfLife <= 365
      ? parsedHalfLife
      : (profile?.recency_half_life_days ?? 14);
    savingRef.current = true;
    setSaving(true);
    try {
      const res = await agentApi.agentProfileSave({
        ...draft.identity,
        name, color, ...draft.appearance, description, role, memory_scope: memoryScope, instructions, starter,
        daily_tokens: dailyTokens.trim() ? Number(dailyTokens) : null,
        ...(dailyUsd || profile?.daily_usd !== undefined ? { daily_usd: dailyUsd ? Number(dailyUsd) : null } : {}),
        ...(maxRoutines || profile?.max_routines !== undefined
          ? { max_routines: maxRoutines ? Number(maxRoutines) : null }
          : {}),
        ...(routineMinMinutes || profile?.routine_min_minutes !== undefined
          ? { routine_min_minutes: routineMinMinutes ? Number(routineMinMinutes) : null }
          : {}),
        dreaming,
        recency_half_life_days: recencyDays,
        model: model ?? null,
        fallback_models: fallbackModels,
        internal_model: internalModel,
        tools: allTools ? null : [...selected],
        tools_deny: allTools ? [...denied] : [],
      });
      addToast({ message: profile ? 'Agente actualizado. Los cambios se aplicarán a conversaciones nuevas.' : 'Agente creado', type: 'success' });
      onSaved(res.profile);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo guardar el agente'), type: 'error' });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!profile) return;
    const ok = await confirm({
      title: 'Borrar agente',
      description: `Se borrará «${profile.name}». Sus conversaciones se conservan.`,
      confirmLabel: 'Borrar',
      type: 'destructive',
    });
    if (!ok) return;
    try {
      await agentApi.agentProfileDelete(profile.id);
      onDeleted(profile.id);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo borrar el agente'), type: 'error' });
    }
  };

  const selectFallback = (next: AgentModelRef, index: number) => {
    if (fallbackModels.some((ref, i) => i !== index && ref.provider === next.provider && ref.model === next.model)) {
      addToast({ message: 'Ese modelo ya está en la lista de respaldo', type: 'error' });
      return;
    }
    const updated = [...fallbackModels];
    updated[index] = next;
    setFallbackModels(updated);
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-4"
      style={{ backgroundColor: 'color-mix(in srgb, var(--bg-base) 72%, transparent)', backdropFilter: 'blur(4px)' }}>
    <form
      role="dialog"
      aria-modal="true"
      aria-label={profile ? `Editar agente ${profile.name}` : browsingTemplates ? 'Plantillas de agentes' : 'Crear agente'}
      aria-busy={saving}
      onSubmit={(e) => { e.preventDefault(); if (!browsingTemplates) void save(); }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !savingRef.current) {
          e.stopPropagation();
          if (pickingLook) setPickingLook(false); else onClose();
        }
      }}
      className="flex max-h-full w-full max-w-[520px] flex-col overflow-hidden rounded-2xl bg-[var(--bg-surface)] shadow-[0_16px_40px_rgba(0,0,0,0.18),0_0_1px_rgba(0,0,0,0.32)]"
    >
      <header className="relative shrink-0 px-6 pb-1 pt-5">
        <h2 className="pr-8 text-[17px] font-semibold leading-6 text-[var(--text-primary)]">{profile ? 'Editar agente' : browsingTemplates ? 'Plantillas de agentes' : 'Nuevo agente'}</h2>
        <button
          type="button"
          className="absolute right-4 top-4 flex size-7 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]"
          aria-label="Cerrar editor de agente"
          disabled={saving}
          onClick={onClose}
        >
          <X size={13} />
        </button>
      </header>
      {browsingTemplates ? (
        <BotTemplatePicker onBack={() => setBrowsingTemplates(false)} onPick={(template) => {
          setName(template.name);
          setColor(template.color);
          setDescription(template.description);
          setRole(template.role);
          setInstructions(template.instructions);
          setStarter(template.starter);
          setBrowsingTemplates(false);
        }} />
      ) : (
      <>
      <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-6 pb-2 pt-4">
      <fieldset disabled={saving} className="min-w-0 space-y-4">
        <div className="flex items-center gap-4">
          <button type="button" aria-label="Cambiar avatar" aria-expanded={pickingLook} onClick={() => setPickingLook((open) => !open)}
            className="relative shrink-0 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]">
            <BotAvatar seed={seed} mascot={shownMascot} color={color} name={name || 'Agente'} size={56} />
            <span className="absolute -bottom-1 -right-1 flex size-5 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-primary)] ring-2 ring-[var(--bg-surface)]">
              <Pencil size={10} aria-hidden="true" />
            </span>
          </button>
          <Input autoFocus required value={name} onChange={(e) => setName(e.target.value)} maxLength={60} aria-label="Nombre del agente"
            placeholder="Nombre" className="min-w-0 flex-1" />
        </div>
        {pickingLook && (
          <div role="group" aria-label="Avatar del agente" className="space-y-3 rounded-2xl bg-[var(--bg-base)] p-4">
            <div className="flex items-center justify-center gap-3">
              <Button variant="ghost" size="none" className="p-1.5" aria-label="Mascota anterior" onClick={() => stepMascot(-1)}>
                <ChevronLeft size={16} aria-hidden="true" />
              </Button>
              <button type="button" tabIndex={-1} aria-hidden="true" className="opacity-50 transition-opacity hover:opacity-80" onClick={() => stepMascot(-1)}>
                <BotAvatar seed={seed} mascot={nearMascot(-1)} color={color} name="" size={40} />
              </button>
              <BotAvatar seed={seed} mascot={shownMascot} color={color} name={`Mascota ${shownMascot}`} size={88} />
              <button type="button" tabIndex={-1} aria-hidden="true" className="opacity-50 transition-opacity hover:opacity-80" onClick={() => stepMascot(1)}>
                <BotAvatar seed={seed} mascot={nearMascot(1)} color={color} name="" size={40} />
              </button>
              <Button variant="ghost" size="none" className="p-1.5" aria-label="Mascota siguiente" onClick={() => stepMascot(1)}>
                <ChevronRight size={16} aria-hidden="true" />
              </Button>
            </div>
            <fieldset className="flex justify-center gap-1">
              <legend className="sr-only">Color</legend>
              {[{ from: '', name: 'Automático' }, ...AGENT_AVATAR_COLORS].map((item) => (
                <label key={item.from} title={item.name} className="flex size-6 cursor-pointer items-center justify-center">
                  <input type="radio" name="agent-color" aria-label={`Color ${item.name}`} value={item.from}
                    checked={color === item.from} onChange={() => setColor(item.from)} className="peer sr-only" />
                  <span style={{ backgroundColor: item.from || 'var(--bg-input)' }}
                    className="flex size-5 items-center justify-center rounded-full ring-offset-1 ring-offset-[var(--bg-base)] peer-checked:ring-2 peer-checked:ring-[var(--text-primary)] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--accent-primary)]">
                    {color === item.from && <Check size={11} aria-hidden="true" className={item.from ? 'text-white' : 'text-[var(--text-primary)]'} />}
                  </span>
                </label>
              ))}
            </fieldset>
          </div>
        )}
        <Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} maxLength={4000} rows={5}
          aria-label="Indicaciones del agente" className="w-full resize-none text-[13px] leading-5"
          placeholder="Quién es y qué hace (opcional)" />
        {profile && <details open className="group">
          <summary className="flex cursor-pointer list-none items-center justify-between rounded-lg py-1 text-[13px] text-[var(--text-secondary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]">
            Opciones avanzadas <ChevronDown size={14} className="transition-transform group-open:rotate-180" />
          </summary>
          <div className="mt-3 divide-y divide-[var(--border-subtle)] rounded-2xl bg-[var(--bg-base)]">
          <label className={FIELD}>
            <span className={LABEL}>Descripción</span>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200}
              aria-label="Descripción del agente" placeholder="Para qué sirve" className="w-full" />
          </label>
          <div className={FIELD}>
            <span className={LABEL}>Rol</span>
            <div className="space-y-1.5">
              <SegmentedControl<AgentRole>
                aria-label="Rol del agente"
                value={role}
                onChange={setRole}
                options={[
                  { value: 'explorer', label: 'Explorador' },
                  { value: 'reviewer', label: 'Revisor' },
                  { value: 'worker', label: 'Worker' },
                ]}
              />
              <span className={`block text-[11px] leading-relaxed ${role === 'worker' ? 'text-[var(--accent-yellow)]' : 'text-[var(--text-muted)]'}`}>
                {ROLE_HINT[role]}
              </span>
            </div>
          </div>
          <div className={FIELD}>
            <span className={LABEL}>Modelo</span>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[13px] text-[var(--text-primary)]">Modelo propio al delegar</span>
                <Toggle
                  checked={Boolean(model)}
                  disabled={!model && providers.length === 0}
                  aria-label="Usar un modelo propio del agente"
                  onChange={(on) => setModel(on && providers[0]
                    ? { provider: providers[0].id, model: providers[0].default_model }
                    : null)}
                />
              </div>
              {model && <ModelPicker providers={providers} value={model} onChange={setModel} />}
              <span className="block text-[11px] leading-relaxed text-[var(--text-muted)]">
                Se usa cuando este agente recibe un encargo delegado en segundo plano; sin él hereda el modelo de la
                conversación que delega.
              </span>
              {(providers.length > 0 || fallbackModels.length > 0 || internalModel) && (
                <>
                  <div className="space-y-1 pt-2">
                    <span className="text-[13px] text-[var(--text-primary)]">Modelos de respaldo</span>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      Se prueban en este orden si el proveedor falla y el turno aún puede cambiar de modelo.
                    </p>
                    {fallbackModels.map((ref, index) => (
                      <div className="flex items-center gap-2" key={index}>
                        <span className="text-xs text-[var(--text-muted)]">{index + 1}.</span>
                        <ModelPicker providers={providers} value={ref} label={`Modelo de respaldo ${index + 1}`}
                          onChange={(next) => selectFallback(next, index)} />
                        <Button variant="ghost" size="none" className="p-1.5" aria-label={`Quitar respaldo ${index + 1}`}
                          onClick={() => setFallbackModels((items) => items.filter((_, i) => i !== index))}>
                          <X size={13} aria-hidden="true" />
                        </Button>
                      </div>
                    ))}
                    {providers.length > 0 && fallbackModels.length < 3 && (
                      <ModelPicker providers={providers} value={NO_MODEL} placeholder="Agregar respaldo"
                        label="Agregar respaldo" onChange={(next) => selectFallback(next, fallbackModels.length)} />
                    )}
                  </div>
                  <div className="space-y-1 pt-2">
                    <span className="text-[13px] text-[var(--text-primary)]">Modelo interno</span>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      Para capturar recuerdos, consolidar el diario y resumir conversaciones largas.
                    </p>
                    <div className="flex items-center gap-2">
                      <ModelPicker providers={providers} value={internalModel ?? NO_MODEL}
                        placeholder="Predeterminado" label="Elegir modelo interno" onChange={setInternalModel} />
                      {internalModel && (
                        <Button variant="ghost" size="none" className="p-1.5" aria-label="Quitar modelo interno" onClick={() => setInternalModel(null)}>
                          <X size={13} aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
          <div className={FIELD}>
            <span className={LABEL}>Memoria</span>
            <div className="space-y-1.5">
              <SegmentedControl<AgentMemoryScope>
                aria-label="Memoria del agente"
                value={memoryScope}
                onChange={setMemoryScope}
                options={[
                  { value: 'shared-read', label: 'Compartida' },
                  { value: 'own', label: 'Propia' },
                  { value: 'none', label: 'Ninguna' },
                ]}
              />
              <span className="block text-[11px] leading-relaxed text-[var(--text-muted)]">{MEMORY_HINT[memoryScope]}</span>
              <div className="flex items-center justify-between gap-3 pt-1">
                <span className="text-[13px] text-[var(--text-primary)]">Consolidar el diario cada noche</span>
                <Toggle checked={dreaming} disabled={memoryScope === 'none'} aria-label="Consolidar el diario cada noche"
                  onChange={setDreaming} />
              </div>
              {dreaming && (
                <label className="block pt-1">
                  <span className="mb-1 block text-[11px] text-[var(--text-muted)]">Vida media de recencia (días)</span>
                  <Input type="number" inputMode="numeric" min={1} max={365} step={1} value={recencyHalfLife}
                    onChange={(e) => setRecencyHalfLife(e.target.value)} aria-label="Vida media de recencia en días"
                    className="w-full" />
                </label>
              )}
              <span className="block text-[11px] leading-relaxed text-[var(--text-muted)]">
                A las 3:00 consolida el diario en tres fases: agrupa menciones, puntúa recurrencia y recencia
                (vida media configurable, 14 días por defecto) y usa el modelo solo para verdades duraderas,
                fusiones y contradicciones. Gasta tokens de su presupuesto diario.
              </span>
            </div>
          </div>
          <label className={FIELD}>
            <span className={LABEL}>Tokens por día</span>
            <div className="space-y-1.5">
              <Input type="number" inputMode="numeric" min={1000} step={1000} value={dailyTokens}
                onChange={(e) => setDailyTokens(e.target.value)} aria-label="Presupuesto diario de tokens"
                placeholder="Sin límite" className="w-full" />
              <span className="block text-[11px] leading-relaxed text-[var(--text-muted)]">
                Tokens de entrada y salida de todas sus conversaciones. Al agotarlos se detiene en un punto reanudable hasta el día siguiente.
              </span>
            </div>
          </label>
          <label className={FIELD}>
            <span className={LABEL}>USD por día</span>
            <div className="space-y-1.5">
              <Input type="number" inputMode="decimal" min={0} step="any" value={dailyUsd}
                onChange={(e) => setDailyUsd(e.target.value)} aria-label="Presupuesto diario en USD"
                placeholder="Sin límite" className="w-full" />
              <span className="block text-[11px] leading-relaxed text-[var(--text-muted)]">
                Al alcanzar este importe estimado, el Bot se detiene hasta el día siguiente. El uso sin tarifa no suma al límite.
              </span>
            </div>
          </label>
          <label className={FIELD}>
            <span className={LABEL}>Máx. de rutinas</span>
            <div className="space-y-1.5">
              <Input type="number" inputMode="numeric" min={1} max={10} step={1} value={maxRoutines}
                onChange={(e) => setMaxRoutines(e.target.value)} aria-label="Máximo de rutinas"
                placeholder="3" className="w-full" />
              <span className="block text-[11px] leading-relaxed text-[var(--text-muted)]">
                De 1 a 10 rutinas activas. El valor predeterminado es 3.
              </span>
            </div>
          </label>
          <label className={FIELD}>
            <span className={LABEL}>Intervalo mínimo</span>
            <div className="space-y-1.5">
              <Input type="number" inputMode="numeric" min={5} max={1440} step={1} value={routineMinMinutes}
                onChange={(e) => setRoutineMinMinutes(e.target.value)} aria-label="Intervalo mínimo de rutinas en minutos"
                placeholder="30" className="w-full" />
              <span className="block text-[11px] leading-relaxed text-[var(--text-muted)]">
                De 5 a 1440 minutos para las rutinas que programa el agente. El valor predeterminado es 30.
              </span>
            </div>
          </label>
          <label className={FIELD}>
            <span className={LABEL}>Mensaje inicial</span>
            <Input value={starter} onChange={(e) => setStarter(e.target.value)} maxLength={500}
              aria-label="Mensaje inicial del agente" placeholder="Opcional: se escribe al abrir el agente" className="w-full" />
          </label>
        </div>
        <div className="mt-3 rounded-2xl bg-[var(--bg-base)] px-3 py-2.5">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[13px] text-[var(--text-primary)]">Todas las herramientas</span>
            <Toggle checked={allTools} onChange={setAllTools} aria-label="Usar todas las herramientas" />
          </div>
          {allTools && (
            <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
              Bloquea las que el agente nunca debe usar, también las que se añadan después.
            </p>
          )}
          <div className="mt-2 space-y-2">
            {groups.map((group) => (
              <div key={group.label}>
                <p className="text-[11px] font-medium text-[var(--text-muted)]">{group.label}</p>
                <ul className="mt-1 max-h-40 space-y-1 overflow-auto">
                  {group.items.map((tool) => (
                    <li key={tool.name} className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]" title={tool.name}>
                      <span className="min-w-0 flex-1 truncate">{METHOD_LABELS[tool.name] ?? tool.name}</span>
                      <Toggle
                        checked={allTools ? denied.has(tool.name) : selected.has(tool.name)}
                        aria-label={`${allTools ? 'Bloquear' : 'Permitir'} ${tool.name}`}
                        onChange={(on) => (allTools ? setDenied : setSelected)((prev) => {
                          const next = new Set(prev);
                          if (on) next.add(tool.name); else next.delete(tool.name);
                          return next;
                        })}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
        {profile && <AgentRoutines profileId={profile.id} maxRoutines={profile.max_routines}
          routineMinMinutes={profile.routine_min_minutes} />}
        <p className="mt-3 text-[11px] leading-relaxed text-[var(--text-muted)]">
          Tu pedido actual tiene prioridad sobre estas indicaciones; estas prevalecen sobre las preferencias de memoria.
        </p>
        <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
          Estas indicaciones se copian al crear una conversación. Las conversaciones existentes conservan las indicaciones con las que se crearon.
        </p>
        <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
          El agente no se ejecuta solo: lo abres cuando lo necesitas y sus acciones siguen el modo de permisos de la conversación.
        </p>
        </details>}
      </fieldset>
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-[var(--border-subtle)] px-6 py-4">
        {profile && <Button variant="ghost" size="sm" className="text-[var(--accent-red)]" disabled={saving} onClick={() => void remove()}>Borrar</Button>}
        {!profile && (
          <Button variant="ghost" size="sm" disabled={saving} onClick={() => setBrowsingTemplates(true)}>
            <LayoutTemplate size={14} aria-hidden="true" /> Plantillas
          </Button>
        )}
        <span className="flex-1" />
        <Button variant="ghost" size="sm" disabled={saving} onClick={onClose}>Cancelar</Button>
        <Button type="submit" size="sm" className="rounded-lg px-4" disabled={saving || !name.trim()}>
          {saving ? 'Guardando…' : profile ? 'Guardar' : canStartChat ? 'Crear y chatear' : 'Crear agente'}
        </Button>
      </footer>
      </>
      )}
    </form>
    </div>
  );
}
