import { useRef, useState, type ReactNode } from 'react';
import { Check, ChevronLeft, ChevronRight, LayoutTemplate, Pencil, X } from 'lucide-react';
import { agentApi, type AgentMemoryScope, type AgentModelRef, type AgentProfile, type AgentRole } from '../../api/agentApi';
import type { AiProviderSpec } from '../../api/aiProvidersApi';
import { errorMessage } from '../../utils/errors';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { SegmentedControl } from '../ui/SegmentedControl';
import AgentInstructionsFields, { guidanceSave, initialGuidance } from './AgentInstructionsFields';
import Toggle from '../ui/Toggle';
import { AGENT_AVATAR_COLORS, BOT_MASCOT_IDS, BotAvatar, botMascotFor } from './AgentAvatar';
import AgentRoutines, { AgentRoutineLimits } from './AgentRoutines';
import SemanticSearchSettings from './SemanticSearchSettings';
import { AgentProactiveFields, initialProactive } from './AgentProactive';
import BotTemplatePicker from './BotTemplatePicker';
import ModelPicker from './ModelPicker';
import { useProfileTools } from './useProfileTools';
import { ProfileFolders, ProfileSkills, ProfileSteps, useProfileOptions } from './ProfileOptions';
import { canDeleteProfile } from './profileDefaults';
import { METHOD_LABELS } from './methodLabels';
import type { AgentProfileProposal } from './AgentProfileProposalCard';
import { CARD, HINT, ModelFallbacks, Row, Section, TABS, TabBar, type Tab } from './AgentEditorParts';

const ROLE_HINT: Record<AgentRole, string> = {
  explorer: 'Solo lee e investiga.',
  reviewer: 'Solo lee y emite un veredicto.',
  worker: 'Ejecuta acciones; cada una pide tu aprobación.',
};

const MEMORY_HINT: Record<AgentMemoryScope, string> = {
  'shared-read': 'Lee la memoria general; guarda solo en la suya.',
  own: 'Usa solo su propia memoria.',
  none: 'Sin memoria.',
};

function editorDraft(profile: AgentProfile | null, proposal: AgentProfileProposal | undefined, mascot: string) {
  const fields = profile ?? proposal;
  return {
    name: fields?.name ?? '',
    description: fields?.description ?? '',
    instructions: fields?.instructions ?? '',
    advanced: Boolean(fields),
    primary: profile?.primary ?? false,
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
  const [model, setModel] = useState<AgentModelRef | null>(profile?.model ?? null);
  const [fallbackModels, setFallbackModels] = useState(profile?.fallback_models ?? []);
  const [internalModel, setInternalModel] = useState(profile?.internal_model ?? null);
  const [dailyTokens, setDailyTokens] = useState(profile?.daily_tokens ? String(profile.daily_tokens) : '');
  const [dailyUsd, setDailyUsd] = useState(profile?.daily_usd ? String(profile.daily_usd) : '');
  const [maxRoutines, setMaxRoutines] = useState(profile?.max_routines?.toString() ?? '');
  const [routineMinMinutes, setRoutineMinMinutes] = useState(profile?.routine_min_minutes?.toString() ?? '');
  const [dreaming, setDreaming] = useState(profile?.dreaming ?? false);
  const [shareChats, setShareChats] = useState(profile?.share_chats ?? false);
  const [primary, setPrimary] = useState(draft.primary);
  const [proactive, setProactive] = useState(() => initialProactive(profile));
  const [recencyHalfLife, setRecencyHalfLife] = useState(String(profile?.recency_half_life_days ?? 14));
  const [guidance, setGuidance] = useState(() => initialGuidance(profile, draft.instructions));
  const { fields: guidanceFields, message: savedMessage } = guidanceSave(guidance, profile);
  const [starter, setStarter] = useState(profile?.starter ?? '');
  const [routineTemplate, setRoutineTemplate] = useState(profile?.routine_template);
  const { allTools, selected, denied, groups, allowed, setAllowed, changeAllTools, summary } = useProfileTools(profile, proposal);
  const [saving, setSaving] = useState(false);
  const [browsingTemplates, setBrowsingTemplates] = useState(false);
  const [advanced, setAdvanced] = useState(draft.advanced);
  const [pickingLook, setPickingLook] = useState(false);
  const [tab, setTab] = useState<Tab>('general');
  const options = useProfileOptions(profile, proposal, Boolean(proposal) || tab === 'permissions');
  const savingRef = useRef(false);
  const dialogRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useFocusTrap(dialogRef, true, nameRef);
  function returnToEditor() {
    setBrowsingTemplates(false);
    requestAnimationFrame(() => nameRef.current?.focus());
  }

  const seed = profile?.id ?? (name || 'nuevo-agente');
  const shownMascot = botMascotFor(seed, mascot);
  const mascotIndex = BOT_MASCOT_IDS.indexOf(shownMascot);
  const nearMascot = (step: number) => BOT_MASCOT_IDS[(mascotIndex + step + BOT_MASCOT_IDS.length) % BOT_MASCOT_IDS.length];
  const stepMascot = (step: number) => setMascot(nearMascot(step));

  const save = async () => {
    if (savingRef.current || !name.trim()) return;
    const parsedHalfLife = Number(recencyHalfLife);
    if (dreaming && (!Number.isInteger(parsedHalfLife) || parsedHalfLife < 1 || parsedHalfLife > 365)) {
      setTab('memory');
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
        name, color, ...draft.appearance, description, role, memory_scope: memoryScope, ...guidanceFields, ...options.fields, starter,
        ...(routineTemplate ? { routine_template: routineTemplate } : {}),
        daily_tokens: dailyTokens.trim() ? Number(dailyTokens) : null,
        ...(dailyUsd || profile?.daily_usd !== undefined ? { daily_usd: dailyUsd ? Number(dailyUsd) : null } : {}),
        ...(maxRoutines || profile?.max_routines !== undefined
          ? { max_routines: maxRoutines ? Number(maxRoutines) : null }
          : {}),
        ...(routineMinMinutes || profile?.routine_min_minutes !== undefined
          ? { routine_min_minutes: routineMinMinutes ? Number(routineMinMinutes) : null }
          : {}),
        dreaming,
        share_chats: shareChats,
        primary,
        proactive,
        recency_half_life_days: recencyDays,
        model: model ?? null,
        fallback_models: fallbackModels,
        internal_model: internalModel,
        tools: allTools ? null : [...selected],
        tools_deny: allTools ? [...denied] : [],
      });
      addToast({ message: savedMessage, type: 'success' });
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

  const panel = (id: Tab, children: ReactNode) => (
    <div role="tabpanel" id={`agent-panel-${id}`} aria-labelledby={`agent-tab-${id}`} hidden={tab !== id} className="space-y-6">
      {children}
    </div>
  );

  const identity = (
    <>
      <div className="flex items-center gap-4">
        <button type="button" aria-label="Cambiar avatar" aria-expanded={pickingLook} onClick={() => setPickingLook((open) => !open)}
          className="group relative shrink-0 rounded-xl transition-transform duration-150 ease-[var(--ease-out)] active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]">
          <BotAvatar seed={seed} mascot={shownMascot} color={color} name={name || 'Agente'} size={profile ? 64 : 56} />
          <span className="absolute -bottom-1 -right-1 flex size-5 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-primary)] ring-2 ring-[var(--bg-surface)]">
            <Pencil size={10} aria-hidden="true" />
          </span>
        </button>
        <div className="min-w-0 flex-1 space-y-2">
          <Input ref={nameRef} required value={name} onChange={(e) => setName(e.target.value)} maxLength={60} aria-label="Nombre del agente"
            placeholder="Nombre" className="w-full" />
          {advanced && (
            <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200}
              aria-label="Descripción del agente" placeholder="Descripción (opcional)" className="w-full text-sm" />
          )}
        </div>
      </div>
      {pickingLook && (
        <div role="group" aria-label="Avatar del agente" className="animate-fade-in space-y-3 rounded-xl bg-[var(--bg-base)] p-4">
          <div className="flex items-center justify-center gap-3">
            <Button variant="ghost" size="none" className="p-1.5" aria-label="Mascota anterior" onClick={() => stepMascot(-1)}>
              <ChevronLeft size={16} aria-hidden="true" />
            </Button>
            <button type="button" tabIndex={-1} aria-label="Elegir mascota anterior" title="Elegir mascota anterior" className="opacity-50 transition-opacity hover:opacity-80" onClick={() => stepMascot(-1)}>
              <BotAvatar seed={seed} mascot={nearMascot(-1)} color={color} name="" size={40} />
            </button>
            <BotAvatar seed={seed} mascot={shownMascot} color={color} name={`Mascota ${shownMascot}`} size={80} />
            <button type="button" tabIndex={-1} aria-label="Elegir mascota siguiente" title="Elegir mascota siguiente" className="opacity-50 transition-opacity hover:opacity-80" onClick={() => stepMascot(1)}>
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
                  {color === item.from && <Check size={11} aria-hidden="true" className={item.from ? 'text-on-color' : 'text-[var(--text-primary)]'} />}
                </span>
              </label>
            ))}
          </fieldset>
        </div>
      )}
    </>
  );

  const editTabs = advanced && (
    <>
      {panel('general', (
        <>
          <div className="space-y-4">{identity}</div>
          <AgentInstructionsFields value={guidance} onChange={setGuidance} showHouseRules />
          {proposal && <div className={CARD}>
            <ProfileSkills options={options} enabled={allowed('skills_read')} preview />
            <Row label="Permisos propuestos" hint={summary}>
              <Button size="sm" variant="secondary" onClick={() => setTab('permissions')}>Revisar permisos</Button>
            </Row>
          </div>}
          <ProfileSteps options={options} />
          <label className="block space-y-1.5">
            <span className="block text-sm text-[var(--text-secondary)]">Mensaje inicial</span>
            <Input value={starter} onChange={(e) => setStarter(e.target.value)} maxLength={500}
              aria-label="Mensaje inicial del agente" placeholder="Se escribe al abrir una conversación" className="w-full" />
          </label>
        </>
      ))}
      {panel('model', (
        <>
          <Section title="Modelos">
            <div className={CARD}>
              <Row label="Modelo propio" hint="Se usa en chats nuevos y encargos delegados. Puedes cambiarlo en cada chat.">
                <Toggle
                  checked={Boolean(model)}
                  disabled={!model && providers.length === 0}
                  aria-label="Usar un modelo propio del agente"
                  onChange={(on) => setModel(on && providers[0]
                    ? { provider: providers[0].id, model: providers[0].default_model }
                    : null)}
                />
              </Row>
              {model && <div className="py-2.5"><ModelPicker providers={providers} value={model} onChange={setModel} /></div>}
              {(providers.length > 0 || fallbackModels.length > 0 || internalModel) && (
                <ModelFallbacks providers={providers} fallbackModels={fallbackModels} setFallbackModels={setFallbackModels}
                  selectFallback={selectFallback} internalModel={internalModel} setInternalModel={setInternalModel} />
              )}
            </div>
          </Section>
          <Section title="Presupuesto diario">
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1.5">
                <span className="block px-1 text-sm text-[var(--text-secondary)]">Tokens</span>
                <Input type="number" inputMode="numeric" min={1000} step={1000} value={dailyTokens}
                  onChange={(e) => setDailyTokens(e.target.value)} aria-label="Presupuesto diario de tokens"
                  placeholder="Sin límite" className="w-full" />
              </label>
              <label className="space-y-1.5">
                <span className="block px-1 text-sm text-[var(--text-secondary)]">USD</span>
                <Input type="number" inputMode="decimal" min={0} step="any" value={dailyUsd}
                  onChange={(e) => setDailyUsd(e.target.value)} aria-label="Presupuesto diario en USD"
                  placeholder="Sin límite" className="w-full" />
              </label>
            </div>
            <p className={`${HINT} px-1`}>Al alcanzarlo, se pausa hasta mañana.</p>
          </Section>
        </>
      ))}
      {panel('memory', (
        <>
        <div className={CARD}>
          <div className="space-y-1.5 py-3">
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
            <p className={HINT}>{MEMORY_HINT[memoryScope]}</p>
          </div>
          <Row label="Consolidar cada noche" hint="A las 3:00, con su presupuesto diario.">
            <Toggle checked={dreaming} disabled={memoryScope === 'none'} aria-label="Consolidar el diario cada noche"
              onChange={setDreaming} />
          </Row>
          {dreaming && (
            <Row label="Vida media de recencia">
              <Input type="number" inputMode="numeric" min={1} max={365} step={1} value={recencyHalfLife}
                onChange={(e) => setRecencyHalfLife(e.target.value)} aria-label="Vida media de recencia en días"
                className="w-20 text-right" />
              <span className="text-sm text-[var(--text-muted)]">días</span>
            </Row>
          )}
        </div>
        {tab === 'memory' && <SemanticSearchSettings />}
        <div className={CARD}>
          <Row label="Bot principal" hint="Tu contacto por defecto: reparte el trabajo entre tus otros Bots.">
            <Toggle checked={primary} disabled={draft.primary} aria-label="Bot principal" onChange={setPrimary} />
          </Row>
          <Row label="Compartir sus chats con otros Bots" hint="Otros Bots pueden leer su conversación más reciente, salvo la de incógnito.">
            <Toggle checked={shareChats} aria-label="Compartir sus chats con otros Bots" onChange={setShareChats} />
          </Row>
        </div>
        </>
      ))}
      {panel('permissions', (
        <>
          <Section title="Rol">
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
              <p className={`px-1 text-xs leading-relaxed ${role === 'worker' ? 'text-[var(--accent-yellow)]' : 'text-[var(--text-muted)]'}`}>
                {ROLE_HINT[role]}
              </p>
            </div>
          </Section>
          <ProfileFolders options={options} />
          <ProfileSkills options={options} enabled={allowed('skills_read')} />
          <Section title="Herramientas">
            <div className={CARD}>
              <Row label="Permitir las nuevas" hint="Las que se instalen después.">
                <Toggle checked={allTools} onChange={changeAllTools} aria-label="Permitir herramientas nuevas" />
              </Row>
              {groups.map((group) => (
                <div key={group.label} className="py-2.5">
                  <p className="mb-1 text-xs font-medium text-[var(--text-muted)]">{group.label}</p>
                  <ul className="space-y-0.5">
                    {group.items.map((tool) => (
                      <li key={tool.name} className="flex min-h-8 items-center gap-3 text-sm text-[var(--text-secondary)]" title={tool.name}>
                        <span className="min-w-0 flex-1 truncate">{METHOD_LABELS[tool.name] ?? tool.name}</span>
                        <Toggle size="sm" checked={allowed(tool.name)} aria-label={`Permitir ${tool.name}`}
                          onChange={(on) => setAllowed(tool.name, on)} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </Section>
        </>
      ))}
      {panel('routines', (
        <>
          <AgentProactiveFields settings={proactive} onChange={setProactive} />
          {profile && <AgentRoutines profileId={profile.id} maxRoutines={profile.max_routines} />}
          <AgentRoutineLimits maxRoutines={maxRoutines} setMaxRoutines={setMaxRoutines}
            routineMinMinutes={routineMinMinutes} setRoutineMinMinutes={setRoutineMinMinutes} />
        </>
      ))}
    </>
  );

  return (
    <div className="fixed inset-0 z-float flex animate-fade-in items-center justify-center p-4"
      style={{ backgroundColor: 'color-mix(in srgb, var(--bg-base) 88%, transparent)', backdropFilter: 'blur(6px)' }}>
    <form
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={profile ? `Editar agente ${profile.name}` : browsingTemplates ? 'Plantillas de agentes' : 'Crear agente'}
      aria-busy={saving}
      onSubmit={(e) => { e.preventDefault(); if (!browsingTemplates) void save(); }}
      onInvalidCapture={(e) => {
        const hiddenPanel = (e.target as HTMLElement).closest<HTMLElement>('[role="tabpanel"][hidden]');
        const owner = TABS.find((item) => hiddenPanel?.id === `agent-panel-${item.id}`);
        const form = e.currentTarget;
        if (!owner || e.target !== form.querySelector(':invalid')) return;
        setTab(owner.id);
        requestAnimationFrame(() => form.reportValidity());
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !savingRef.current) {
          e.stopPropagation();
          if (pickingLook) setPickingLook(false); else onClose();
        }
      }}
      className={`flex w-full animate-scale-in flex-col overflow-hidden border border-[var(--border-subtle)] ${
        browsingTemplates ? 'h-[700px] max-h-full max-w-[1150px] rounded-2xl bg-[var(--bg-base)]' :
        `max-h-full rounded-xl bg-[var(--bg-surface)] ${advanced ? 'h-[640px] max-w-[600px]' : 'max-w-[520px]'}`}`}
    >
      <header className="relative shrink-0 px-4 pb-3 pt-5 sm:px-6">
        <h2 className="pr-8 text-lg font-semibold leading-snug text-[var(--text-primary)]">{profile ? 'Configurar bot' : browsingTemplates ? 'Plantillas de agentes' : 'Nuevo agente'}</h2>
        <button
          type="button"
          className="absolute right-4 top-4 flex size-7 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]"
          aria-label="Cerrar editor de agente"
          disabled={saving}
          onClick={onClose}
        >
          <X size={14} />
        </button>
      </header>
      {browsingTemplates ? (
        <BotTemplatePicker onBack={returnToEditor} onImported={onSaved} onPick={(template) => {
          setName(template.name);
          setColor(template.color);
          setDescription(template.description);
          setRole(template.role);
          setGuidance((current) => ({ ...current, instructions: template.instructions }));
          setStarter(template.starter);
          setRoutineTemplate(template.routine_template);
          returnToEditor();
        }} />
      ) : (
      <>
      {advanced && <TabBar value={tab} onChange={setTab} />}
      <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pb-5 pt-5 sm:px-6">
      <fieldset disabled={saving} className="min-w-0 space-y-4">
        {editTabs || (
          <>
            {identity}
            <AgentInstructionsFields value={guidance} onChange={setGuidance} showHouseRules={false} />
            <Button variant="secondary" size="sm" onClick={() => setAdvanced(true)}>Configurar agente</Button>
          </>
        )}
      </fieldset>
      </div>
      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] px-4 py-3 sm:flex-nowrap sm:px-6 sm:py-4">
        {canDeleteProfile(profile) && <Button variant="ghost" size="sm" className="text-[var(--accent-red)]" disabled={saving} onClick={() => void remove()}>Borrar</Button>}
        {!profile && (
          <Button variant="ghost" size="sm" disabled={saving} onClick={() => setBrowsingTemplates(true)}>
            <LayoutTemplate size={14} aria-hidden="true" /> Plantillas
          </Button>
        )}
        <span className="flex-1" />
        <Button variant="ghost" size="sm" disabled={saving} onClick={onClose}>Cancelar</Button>
        <Button type="submit" size="sm" className="rounded-lg px-4 max-sm:ml-auto" disabled={!name.trim()} pending={saving} pendingLabel="Guardando…">
          {profile ? 'Guardar' : canStartChat ? 'Crear y chatear' : 'Crear agente'}
        </Button>
      </footer>
      </>
      )}
    </form>
    </div>
  );
}
