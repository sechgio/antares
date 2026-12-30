import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { Brain, ChevronDown, Flag, Pin, Search, Trash2 } from 'lucide-react';
import { agentApi, type AgentMemoryItem, type AgentProfile } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import { useAnchoredPopover, type PopoverPosition } from '../../hooks/useAnchoredPopover';
import { useDialog } from '../../hooks/useDialog';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';
import { WithHoverTooltip } from '../ui/HoverTooltip';
import Input from '../ui/Input';
import Textarea from '../ui/Textarea';
import { METHOD_LABELS } from './methodLabels';
import { memoryCorrection, memoryText } from './memoryCorrection';
import MemoryChanges from './MemoryChanges';
import { MemoryPanel, MemoryResults } from './MemoryPanel';
import MemoryConsolidations from './MemoryConsolidations';
import MemoryRecipients from './MemoryRecipients';
import { LAYERS, searchKey, matchesMemory } from './memoryFilter';
import { inactiveReason, MemoryProvenance, MemoryHistory, TOPICS } from './MemoryHistory';

const KIND_LABELS: Record<AgentMemoryItem['kind'], string> = {
  preference: 'Preferencia',
  fact: 'Hecho',
  journal: 'Diario',
  procedure: 'Procedimiento',
  rule: 'Regla',
  workstream: 'Trabajo en curso',
  entity: 'Entidad',
};

const SELECT_CLASS = 'w-full shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)]';
const WORKSTREAM_OPTIONS = [
  { value: 'activo', label: 'Activo' }, { value: 'necesita_usuario', label: 'Necesita tu ayuda' },
  { value: 'pausado', label: 'Pausado' }, { value: 'hecho', label: 'Hecho' },
] as const;
const ENTITY_OPTIONS = [
  { value: 'persona', label: 'Persona' }, { value: 'obra', label: 'Obra' },
  { value: 'organizacion', label: 'Organización' }, { value: 'proyecto', label: 'Proyecto' },
  { value: 'cliente', label: 'Cliente' }, { value: 'lugar', label: 'Lugar' },
  { value: 'herramienta', label: 'Herramienta' }, { value: 'otro', label: 'Otro' },
  { value: 'ot', label: 'OT' }, { value: 'nis', label: 'NIS' },
] as const;

function isPendingConfirmation(item: AgentMemoryItem): boolean {
  return item.confidence === 'inferred' && item.status === 'active' &&
    (['fact', 'preference', 'rule'].includes(item.kind) ||
      (item.kind === 'procedure' && item.source.via === 'reflection'));
}

function needsUser(item: AgentMemoryItem): boolean {
  return item.kind === 'workstream' && item.status === 'active' && item.workstream_status === 'necesita_usuario';
}

function memorySharing(item: AgentMemoryItem, profiles: AgentProfile[]) {
  const targets = profiles.filter((profile) =>
    profile.id !== item.profile_id && (!profile.memory_scope || profile.memory_scope === 'shared-read'));
  const shared = item.shared_with_profiles ?? [];
  const canShare = !!item.profile_id && (item.kind === 'preference' || item.kind === 'fact') &&
    (shared.length > 0 || (item.status === 'active' && !isPendingConfirmation(item) && targets.length > 0));
  return { targets, shared, canShare };
}

function sortMemoryItems(items: AgentMemoryItem[]): AgentMemoryItem[] {
  return [...items].sort((a, b) =>
    Number(isPendingConfirmation(b)) - Number(isPendingConfirmation(a)) || Number(needsUser(b)) - Number(needsUser(a)));
}

function trackEdit(action: string, sessionId?: string) {
  return sessionId && (action === 'edit' || action === 'revert') ? { session_id: sessionId } : {};
}

const PANEL_HEIGHT = 560;

function useMemoryPopover() {
  const menu = useAnchoredPopover<HTMLButtonElement, HTMLDivElement>({
    align: 'start',
    estimatedWidth: 432,
    estimatedHeight: PANEL_HEIGHT,
    maxHeightCap: PANEL_HEIGHT,
    stopEscapePropagation: true,
  });
  const { isOpen, position, popupRef, triggerRef } = menu;
  const [exitPosition, setExitPosition] = useState<PopoverPosition | null>(null);
  useLayoutEffect(() => {
    const panel = popupRef.current;
    if (!panel || !position) return;
    if (isOpen) {
      const trigger = triggerRef.current?.getBoundingClientRect();
      if (trigger) {
        const x = trigger.left + trigger.width / 2 - position.left;
        panel.style.transformOrigin = `${x}px ${position.top < trigger.top ? 'bottom' : 'top'}`;
      }
      return;
    }
    const transitions = panel.getAnimations?.();
    if (!transitions?.length) return;
    setExitPosition(position);
    void Promise.allSettled(transitions.map(animation => animation.finished)).then(() => {
      setExitPosition(current => current === position ? null : current);
    });
  }, [isOpen, position, popupRef, triggerRef]);
  return { ...menu, position: position ?? exitPosition };
}

function RemoveMemory({ onClick }: { onClick: () => void }) {
  return <Button variant="ghost" size="none" className="ml-auto size-7 hover:!text-[var(--accent-red)]"
    title="Borrar definitivamente" aria-label="Borrar definitivamente" onClick={onClick}>
    <Trash2 size={14} aria-hidden="true" />
  </Button>;
}

export default function MemoryMenu({ profiles = [], sections, sessionId, onTrialQueued }: {
  sections?: Record<string, string>;
  profiles?: AgentProfile[]; sessionId?: string; onTrialQueued?: () => void;
}) {
  const { addToast } = useToast();
  const { confirm } = useDialog();
  const [view, setView] = useState(0);
  const activeTab = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<AgentMemoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [kindFilter, setKindFilter] = useState('');
  const [search, setSearch] = useState('');
  const query = searchKey(search.trim());
  const visibleItems = items.filter((item) => matchesMemory(item, query, kindFilter, profiles, sections));
  const clearFilters = () => {
    setSearch('');
    setKindFilter('');
    searchInput.current?.focus();
  };
  const [editing, setEditing] = useState<{
    id: string; text: string; date?: string;
    workstream?: Pick<Extract<AgentMemoryItem, { kind: 'workstream' }>, 'workstream_status' | 'next_step'> & { needs: string };
    entity?: Pick<Extract<AgentMemoryItem, { kind: 'entity' }>, 'entity_type'> & { aliasesText: string };
  } | null>(null);
  const [sharing, setSharing] = useState<{ id: string; profileIds: string[] } | null>(null);
  const [savingShare, setSavingShare] = useState(false);
  const [trial, setTrial] = useState<{ id: string; sample: string } | null>(null);
  const [startingTrial, setStartingTrial] = useState(false);
  const menu = useMemoryPopover();
  const visible = menu.isOpen && Boolean(menu.position);
  useFocusTrap(menu.popupRef, visible, activeTab);

  const load = async () => {
    setLoading(true);
    setLoadError('');
    try {
      setItems(sortMemoryItems((await agentApi.agentMemoryList()).items));
    } catch (err) {
      setLoadError(errorMessage(err, 'No se pudo leer la memoria del agente'));
    } finally {
      setLoading(false);
    }
  };

  const toggle = () => {
    if (!menu.isOpen && !menu.position) {
      setItems([]);
      setEditing(null);
      void load();
    }
    menu.toggle();
  };

  const apply = async (params: Parameters<typeof agentApi.agentMemoryUpdate>[0]) => {
    try {
      const { item } = await agentApi.agentMemoryUpdate({ ...params, ...trackEdit(params.action, sessionId) });
      setItems((prev) => sortMemoryItems(prev.map((i) => (i.id === item.id ? item : i))));
      setEditing(null);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo actualizar el recuerdo'), type: 'error' });
    }
  };

  const remove = async (item: AgentMemoryItem) => {
    const ok = await confirm({
      title: 'Borrar definitivamente',
      description: `Se eliminarán «${item.title}», sus versiones, sus notas y sus entradas de búsqueda. No podrás restaurarlo. Pueden quedar copias en chats, diarios, propuestas, auditorías o respaldos. Se conservan huellas sin texto para excluir versiones retiradas.`,
      confirmLabel: 'Borrar definitivamente',
      type: 'destructive',
    });
    if (!ok) return;
    try {
      await agentApi.agentMemoryDelete(item.id);
      setItems((prev) => prev.filter((i) => i.id !== item.id));
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo borrar el recuerdo'), type: 'error' });
    }
  };

  const saveSharing = async (item: AgentMemoryItem, profileIds: string[]) => {
    setSavingShare(true);
    try {
      const result = await agentApi.agentMemoryShare(item.id, item.version, profileIds);
      setItems((prev) => prev.map((entry) => entry.id === item.id ? result.item : entry));
      setSharing(null);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo compartir el recuerdo'), type: 'error' });
    } finally {
      setSavingShare(false);
    }
  };

  const queueTrial = async (item: AgentMemoryItem, sample: string) => {
    if (!sessionId || !sample.trim()) return;
    setStartingTrial(true);
    try {
      await agentApi.agentTasksSave({
        session_id: sessionId, kind: 'queue', procedure_id: item.id, procedure_version: item.version, content: sample.trim(),
      });
      setTrial(null);
      menu.close();
      onTrialQueued?.();
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo iniciar la prueba'), type: 'error' });
    } finally {
      setStartingTrial(false);
    }
  };

  return (
    <>
      <WithHoverTooltip label="Ver y editar recuerdos" placement="top">
        <Button
          ref={menu.triggerRef}
          variant="none"
          size="none"
          aria-label="Memoria del agente"
          aria-haspopup="dialog"
          aria-expanded={menu.isOpen}
          onClick={toggle}
          className="flex size-10 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] aria-expanded:bg-[var(--bg-input)] aria-expanded:text-[var(--text-primary)]"
        >
          <Brain size={18} aria-hidden="true" />
        </Button>
      </WithHoverTooltip>
      {(menu.isOpen || menu.position) && (
        <div
          ref={menu.popupRef}
          role="dialog"
          inert={!visible}
          aria-label="Memoria del agente"
          className="memory-panel custom-scrollbar fixed z-menu-raised flex flex-col overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-lg"
          style={{
            top: menu.position?.top ?? -9999,
            left: menu.position?.left ?? -9999,
            width: menu.position?.width ?? 432,
            height: PANEL_HEIGHT,
            maxHeight: menu.position?.maxHeight,
            visibility: menu.position ? 'visible' : 'hidden',
          }}
        >
          <MemoryPanel view={view} onView={setView} activeTab={activeTab} close={menu.close}
            error={loadError} retry={load}>
          {view === 2 ? <MemoryChanges items={items} close={menu.close}
            restore={(id, version) => apply({ id, action: 'revert', version })} /> :
          view === 1 ? <MemoryConsolidations profiles={profiles} refresh={load} /> : <>
          <div className="memory-panel-filters">
            <div className="relative">
              <Search size={15} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" />
              <Input ref={searchInput} type="search" aria-label="Buscar recuerdos" placeholder="Buscar recuerdos" value={search}
                onChange={(event) => setSearch(event.target.value)} />
            </div>
            <div className="relative">
              <select aria-label="Filtrar por tipo de memoria" value={kindFilter}
                onChange={(event) => setKindFilter(event.target.value)}>
                <option value="">Todos los tipos</option>
                <optgroup label="Capas">
                  {Object.entries(LAYERS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </optgroup>
                <option value="archived">Archivados</option>
                <option value="shared">Compartidos con Bots</option>
                {Object.entries(TOPICS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                <option value="persona">Personas</option>
                {Object.entries(KIND_LABELS).map(([value, label]) => <option key={value} value={value}>{value === 'journal' ? 'Entradas del diario' : label}</option>)}
              </select>
              <ChevronDown size={14} aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
            </div>
          </div>
          <MemoryResults loading={loading} query={query} filter={kindFilter} clear={clearFilters} count={visibleItems.length} />
          <ul className="memory-panel-list custom-scrollbar relative min-h-0 space-y-2 overflow-y-auto empty:hidden">
            {visibleItems.map((item, index) => {
              const pending = isPendingConfirmation(item);
              const previousPending = index > 0 && isPendingConfirmation(visibleItems[index - 1]);
              const text = memoryText(item);
              const { targets, shared, canShare } = memorySharing(item, profiles);
              return (
                <Fragment key={item.id}>
                {index === 0 && pending && (
                  <li key="pending-heading" className="px-1 pt-1 text-2xs font-semibold uppercase tracking-eyebrow text-[var(--accent-yellow)]">
                    Pendientes de confirmar
                  </li>
                )}
                {index > 0 && !pending && previousPending && (
                  <li key="rest-heading" className="px-1 pt-1 text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)]">
                    Confirmados y diario
                  </li>
                )}
                <li key={item.id} className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] p-3 text-sm leading-relaxed">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="rounded-md bg-[var(--bg-input)] px-1.5 py-0.5 text-[var(--text-secondary)]">{item.memory_type ? TOPICS[item.memory_type] : KIND_LABELS[item.kind]}</span>
                    {!!item.essential && <span className="rounded-sm bg-[var(--bg-input)] px-1 text-2xs uppercase tracking-eyebrow text-[var(--text-secondary)] font-semibold" title="Se inyecta en cada conversación aunque no mencione el tema">Fijado</span>}
                    <span className="ml-auto tabular-nums text-[var(--text-secondary)]">v{item.version}</span>
                  </div>
                  <p className="text-base font-semibold leading-snug">{item.title}</p>
                  {item.status !== 'active' && (
                    <p className="text-[var(--accent-yellow)]">
                      {inactiveReason(item)}
                    </p>
                  )}
                  {item.kind === 'journal' && item.date && (
                    <p className="tabular-nums text-2xs text-[var(--text-muted)]"><span>{item.date}</span> · {item.id}</p>
                  )}
                  {editing?.id === item.id ? (
                    <>
                      <Textarea
                        aria-label={`Corregir ${item.title}`}
                        className="w-full text-xs"
                        rows={3}
                        value={editing.text}
                        onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                      />
                      {item.kind === 'journal' && (
                        <Input
                          type="date"
                          className="w-full"
                          aria-label={`Fecha de ${item.title}`}
                          value={editing.date ?? ''}
                          onChange={(e) => setEditing({ ...editing, date: e.target.value })}
                        />
                      )}
                      {editing.workstream && (
                        <>
                          <select aria-label="Estado del trabajo" value={editing.workstream.workstream_status}
                            className={SELECT_CLASS} onChange={(event) => {
                              const option = WORKSTREAM_OPTIONS.find((status) => status.value === event.target.value);
                              if (option && editing.workstream) {
                                setEditing({ ...editing, workstream: { ...editing.workstream, workstream_status: option.value } });
                              }
                            }}>
                            {WORKSTREAM_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                          </select>
                          <Input aria-label="Siguiente paso" placeholder="Siguiente paso" className="w-full" maxLength={300}
                            value={editing.workstream.next_step} onChange={(e) => {
                              if (editing.workstream) setEditing({ ...editing, workstream: { ...editing.workstream, next_step: e.target.value } });
                            }} />
                          {editing.workstream.workstream_status === 'necesita_usuario' && (
                            <Input aria-label="Qué necesita de ti" placeholder="Qué necesita de ti para seguir" className="w-full" maxLength={300}
                              value={editing.workstream.needs} onChange={(e) => {
                                if (editing.workstream) setEditing({ ...editing, workstream: { ...editing.workstream, needs: e.target.value } });
                              }} />
                          )}
                        </>
                      )}
                      {editing.entity && (
                        <>
                          <select aria-label="Tipo de entidad" value={editing.entity.entity_type}
                            className={SELECT_CLASS} onChange={(event) => {
                              const option = ENTITY_OPTIONS.find((type) => type.value === event.target.value);
                              if (option && editing.entity) setEditing({ ...editing, entity: { ...editing.entity, entity_type: option.value } });
                            }}>
                            {ENTITY_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                          </select>
                          <Textarea aria-label="Alias, uno por línea" placeholder="Alias, uno por línea" className="w-full text-xs"
                            rows={2} value={editing.entity.aliasesText} onChange={(e) => {
                              if (editing.entity) setEditing({ ...editing, entity: { ...editing.entity, aliasesText: e.target.value } });
                            }} />
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <p className="whitespace-pre-wrap text-[var(--text-secondary)]">{text}</p>
                      {item.kind === 'workstream' && (needsUser(item) ? (
                        <p className="flex items-start gap-1 text-[var(--accent-yellow)]">
                          <Flag size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
                          <span>Necesita tu ayuda{item.needs && `: ${item.needs}`}</span>
                        </p>
                      ) : (
                        <p className="text-[var(--text-muted)]">
                          {WORKSTREAM_OPTIONS.find((status) => status.value === item.workstream_status)?.label}
                          {item.next_step && ` · Siguiente paso: ${item.next_step}`}
                        </p>
                      ))}
                      {item.kind === 'entity' && <p className="text-[var(--text-muted)]">
                        {ENTITY_OPTIONS.find((type) => type.value === item.entity_type)?.label}
                        {item.aliases.length > 0 && ` · Alias: ${item.aliases.join(', ')}`}
                      </p>}
                    </>
                  )}
                  {item.kind === 'procedure' && (
                    <ol className="list-decimal space-y-0.5 pl-4 text-[var(--text-secondary)]">
                      {(item.steps ?? []).map((step, index) => (
                        <li key={`${step.tool}-${index}`}>{METHOD_LABELS[step.tool] ?? step.tool}: {step.purpose}</li>
                      ))}
                    </ol>
                  )}
                  {pending && <p className="text-2xs text-[var(--accent-yellow)]">
                    {item.source.via === 'reflection'
                      ? (item.source.journal_ids?.length ?? 0) >= 2
                        ? `Lección de ${item.source.journal_ids?.length} tareas. Confírmala para que el agente la use.`
                        : 'Confirma esta lección para que el agente la use.'
                      : item.kind === 'rule' ? 'Confirma la regla para aplicarla en cada turno.' : 'Inferido: confírmalo, corrígelo o descártalo.'}
                  </p>}
                  <details className="memory-panel-origin">
                    <summary className="cursor-pointer py-1 text-xs text-[var(--text-secondary)]">Origen y uso</summary>
                    <MemoryProvenance close={menu.close} item={item} profiles={profiles} />
                  </details>
                  {shared.length > 0 && <p className="text-2xs text-[var(--text-secondary)]">
                    Compartido con {shared.map((id) => profiles.find((profile) => profile.id === id)?.name ?? 'perfil no disponible').join(', ')}
                  </p>}
                  {sharing?.id === item.id && (
                    <fieldset className="space-y-1" disabled={savingShare}>
                      <legend className="text-[var(--text-secondary)]">Perfiles que podrán usar este recuerdo</legend>
                      <MemoryRecipients targets={targets} sections={sections} selected={sharing.profileIds}
                        onChange={(profileIds) => setSharing({ id: item.id, profileIds })} />
                      <Button size="sm" variant="secondary" onClick={() => void saveSharing(item, sharing.profileIds)}>Guardar acceso</Button>
                      <Button size="sm" variant="ghost" onClick={() => setSharing(null)}>Cancelar</Button>
                    </fieldset>
                  )}
                  {trial?.id === item.id && (
                    <div className="space-y-1">
                      <Textarea aria-label="Caso de prueba" rows={2} value={trial.sample} maxLength={4000}
                        placeholder="Ejemplo con el que quieres probar el procedimiento"
                        onChange={(event) => setTrial({ id: item.id, sample: event.target.value })} />
                      <Button size="sm" variant="secondary" disabled={startingTrial || !trial.sample.trim()}
                        onClick={() => void queueTrial(item, trial.sample)}>Probar con lecturas</Button>
                      <Button size="sm" variant="ghost" disabled={startingTrial} onClick={() => setTrial(null)}>Cancelar</Button>
                    </div>
                  )}
                  <div className="memory-panel-actions flex flex-wrap items-center gap-1 border-t border-[var(--border-subtle)] pt-2">
                    {item.pending_conflict ? (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => setView(1)}>Revisar conflicto</Button>
                        <RemoveMemory onClick={() => void remove(item)} />
                      </>
                    ) : editing?.id === item.id ? (
                      <>
                        <Button size="sm" variant="secondary" disabled={!editing.text.trim() ||
                          (editing.workstream?.workstream_status === 'activo' && !editing.workstream.next_step.trim()) ||
                          (editing.workstream?.workstream_status === 'necesita_usuario' && !editing.workstream.needs.trim())}
                          onClick={() => void apply({
                            id: item.id,
                            action: 'edit',
                            ...memoryCorrection(item, editing.text),
                            ...(item.kind === 'journal' && editing.date ? { date: editing.date } : {}),
                            ...(editing.workstream && {
                              workstream_status: editing.workstream.workstream_status,
                              next_step: editing.workstream.next_step,
                              ...(editing.workstream.workstream_status === 'necesita_usuario' && { needs: editing.workstream.needs }),
                            }),
                            ...(editing.entity && {
                              entity_type: editing.entity.entity_type,
                              aliases: editing.entity.aliasesText.split('\n').map((alias) => alias.trim()).filter(Boolean),
                            }),
                          })}>
                          Guardar corrección
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancelar</Button>
                      </>
                    ) : (
                      <>
                        {pending && (
                          <>
                            <Button size="sm" variant="secondary" onClick={() => void apply({
                              id: item.id, action: 'confirm', ...(item.kind === 'rule' ? { version: item.version } : {}),
                            })}>Confirmar</Button>
                            <Button size="sm" variant="ghost" onClick={() => void apply({ id: item.id, action: 'discard' })}>Descartar</Button>
                          </>
                        )}
                        {canShare && sharing?.id !== item.id && (
                          <Button size="sm" variant="ghost" onClick={() => setSharing({
                            id: item.id, profileIds: targets.filter((profile) => shared.includes(profile.id)).map((profile) => profile.id),
                          })}>Compartir</Button>
                        )}
                        {sessionId && item.kind === 'procedure' && !pending && item.status === 'active' && trial?.id !== item.id && (
                          <Button size="sm" variant="ghost" onClick={() => setTrial({ id: item.id, sample: '' })}>
                            Probar procedimiento
                          </Button>
                        )}
                        {(item.kind === 'fact' || item.kind === 'preference') && (
                          <Button size="none" variant="ghost" className="size-7 aria-pressed:text-[var(--accent-text)]"
                            title={item.essential ? 'Desfijar' : 'Fijar'} aria-label={item.essential ? 'Desfijar' : 'Fijar'} aria-pressed={!!item.essential}
                            onClick={() => void apply({ id: item.id, action: item.essential ? 'unpin' : 'pin' })}>
                            <Pin size={14} aria-hidden="true" />
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => setEditing({
                          id: item.id, text,
                          ...(item.kind === 'journal' && { date: item.date }),
                          ...(item.kind === 'workstream' && {
                            workstream: { workstream_status: item.workstream_status, next_step: item.next_step, needs: item.needs ?? '' },
                          }),
                          ...(item.kind === 'entity' && { entity: { entity_type: item.entity_type, aliasesText: item.aliases.join('\n') } }),
                        })}>Corregir</Button>
                        <Button size="sm" variant="ghost" onClick={() => void apply({ id: item.id, action: item.status === 'active' ? 'disable' : 'enable' })}>
                          {item.status === 'active' ? 'Desactivar' : 'Activar'}
                        </Button>
                        <RemoveMemory onClick={() => void remove(item)} />
                        <MemoryHistory item={item} restore={version => void apply({ id: item.id, action: 'revert', version })} />
                      </>
                    )}
                  </div>
                </li>
                </Fragment>
              );
            })}
          </ul>
          </>}
          </MemoryPanel>
        </div>
      )}
    </>
  );
}
