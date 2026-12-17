import { Fragment, useState } from 'react';
import { createPortal } from 'react-dom';
import { Brain, Flag } from 'lucide-react';
import { agentApi, type AgentMemoryItem, type AgentProfile } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import { useAnchoredPopover } from '../../hooks/useAnchoredPopover';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';
import { WithHoverTooltip } from '../ui/HoverTooltip';
import Input from '../ui/Input';
import Textarea from '../ui/Textarea';
import { METHOD_LABELS } from './methodLabels';
import { memoryCorrection, memoryText } from './memoryCorrection';
import MemoryRecipients from './MemoryRecipients';
import { searchKey, matchesMemory } from './memoryFilter';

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
  { value: 'ot', label: 'OT' }, { value: 'nis', label: 'NIS' },
] as const;

function isPendingConfirmation(item: AgentMemoryItem): boolean {
  return item.confidence === 'inferred' && item.status === 'active' &&
    (item.kind === 'fact' || item.kind === 'preference' || item.kind === 'rule');
}

function needsUser(item: AgentMemoryItem): boolean {
  return item.kind === 'workstream' && item.status === 'active' && item.workstream_status === 'necesita_usuario';
}

function inactiveReason(item: AgentMemoryItem): string {
  if (item.status === 'disabled') return 'Desactivado';
  if (item.status === 'superseded') return `Reemplazado: ${item.reason ?? 'hay una versión más reciente'}`;
  return `Suspendido: ${item.reason ?? 'revísalo antes de reutilizarlo'}`;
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

function sourceText(item: AgentMemoryItem): string {
  if (item.source.message_id && item.source.session_id) {
    return `Mensaje ${item.source.message_id} · chat ${item.source.session_id}`;
  }
  if (item.source.kind === 'user') {
    return item.source.reverted_to ? `Restaurado a la versión ${item.source.reverted_to}` : 'Corregido por ti en Memoria';
  }
  const receipts = item.source.op_ids?.length ?? 0;
  return receipts ? `Aprendido de ${receipts} comprobante${receipts === 1 ? '' : 's'}` : 'Origen del mensaje no verificable';
}

function MemoryProvenance({ item, profiles }: { item: AgentMemoryItem; profiles: AgentProfile[] }) {
  const owner = profiles.find((profile) => profile.id === item.profile_id)?.name;
  const scope = owner ? `Bot ${owner}` : item.profile_id ? 'Bot no disponible' : 'Memoria general';
  const expired = item.status === 'active' && !!item.expires_at && item.expires_at <= Date.now();
  const confidence = expired ? 'Caducado' : item.confidence === 'confirmed' ? 'Confirmado' :
    item.confidence === 'inferred' ? 'Inferido' : '';
  const used = item.last_used_at ? new Date(item.last_used_at).toLocaleString('es') : '';
  return (
    <>
      <p className="text-2xs text-[var(--text-muted)]">{sourceText(item)}</p>
      <p className="text-2xs text-[var(--text-muted)]">
        {scope}{confidence && ` · ${confidence}`}
      </p>
      {used && (
        <p className="text-2xs text-[var(--text-muted)]">
          Seleccionado para el modelo {used}
          {item.last_used_version ? ` · v${item.last_used_version}` : ''}
          {item.last_used_session_id ? ` · chat ${item.last_used_session_id}` : ''}
        </p>
      )}
    </>
  );
}

export default function MemoryMenu({ profiles = [], sections, sessionId, onTrialQueued }: {
  sections?: Record<string, string>;
  profiles?: AgentProfile[]; sessionId?: string; onTrialQueued?: () => void;
}) {
  const { addToast } = useToast();
  const { confirm } = useDialog();
  const [items, setItems] = useState<AgentMemoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [kindFilter, setKindFilter] = useState('');
  const [search, setSearch] = useState('');
  const query = searchKey(search.trim());
  const visibleItems = items.filter((item) => matchesMemory(item, query, kindFilter, profiles, sections));
  const [editing, setEditing] = useState<{
    id: string; text: string; date?: string;
    workstream?: Pick<Extract<AgentMemoryItem, { kind: 'workstream' }>, 'workstream_status' | 'next_step'> & { needs: string };
    entity?: Pick<Extract<AgentMemoryItem, { kind: 'entity' }>, 'entity_type'> & { aliasesText: string };
  } | null>(null);
  const [sharing, setSharing] = useState<{ id: string; profileIds: string[] } | null>(null);
  const [savingShare, setSavingShare] = useState(false);
  const [trial, setTrial] = useState<{ id: string; sample: string } | null>(null);
  const [startingTrial, setStartingTrial] = useState(false);
  const menu = useAnchoredPopover<HTMLButtonElement, HTMLDivElement>({
    align: 'end',
    estimatedWidth: 340,
    estimatedHeight: 360,
    maxHeightCap: 480,
    stopEscapePropagation: true,
  });

  const load = async () => {
    setLoading(true);
    try {
      setItems(sortMemoryItems((await agentApi.agentMemoryList()).items));
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo leer la memoria del agente'), type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const toggle = () => {
    if (!menu.isOpen) void load();
    menu.toggle();
  };

  const apply = async (params: Parameters<typeof agentApi.agentMemoryUpdate>[0]) => {
    try {
      const { item } = await agentApi.agentMemoryUpdate(params);
      setItems((prev) => sortMemoryItems(prev.map((i) => (i.id === item.id ? item : i))));
      setEditing(null);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo actualizar el recuerdo'), type: 'error' });
    }
  };

  const remove = async (item: AgentMemoryItem) => {
    const ok = await confirm({
      title: 'Borrar recuerdo',
      description: `Se borrará «${item.title}» con todas sus versiones. El historial de los chats se conserva.`,
      confirmLabel: 'Borrar',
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
      <WithHoverTooltip label="Memoria del agente">
        <Button
          ref={menu.triggerRef}
          variant="none"
          size="none"
          aria-label="Memoria del agente"
          aria-haspopup="dialog"
          aria-expanded={menu.isOpen}
          onClick={toggle}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]"
        >
          <Brain size={14} />
        </Button>
      </WithHoverTooltip>
      {menu.isOpen && createPortal(
        <div
          ref={menu.popupRef}
          role="dialog"
          aria-label="Memoria del agente"
          className="fixed z-menu-raised flex flex-col gap-2 rounded-2xl border border-[var(--border-medium)] bg-[var(--bg-elevated)] p-3 shadow-lg"
          style={{
            top: menu.position?.top ?? -9999,
            left: menu.position?.left ?? -9999,
            width: 340,
            maxHeight: menu.position?.maxHeight ?? 480,
            visibility: menu.position ? 'visible' : 'hidden',
          }}
        >
          <p className="shrink-0 text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)]">Memoria del agente</p>
          <p className="shrink-0 text-xs leading-relaxed text-[var(--text-secondary)]">
            La memoria es local. Cada perfil conserva sus propios recuerdos; los recuerdos globales anteriores siguen disponibles.
            {' '}Tu pedido actual tiene prioridad; después, las indicaciones del agente y, por último, las preferencias de memoria.
          </p>
          <Input type="search" aria-label="Buscar recuerdos" placeholder="Buscar recuerdos" value={search}
            className="w-full shrink-0 text-xs" onChange={(event) => setSearch(event.target.value)} />
          <select aria-label="Filtrar por tipo de memoria" value={kindFilter} className={SELECT_CLASS}
            onChange={(event) => setKindFilter(event.target.value)}>
            <option value="">Todos los tipos</option>
            <option value="shared">Compartidos con Bots</option>
            {Object.entries(KIND_LABELS).map(([value, label]) => <option key={value} value={value}>{value === 'journal' ? 'Entradas del diario' : label}</option>)}
          </select>
          <ul className="custom-scrollbar min-h-0 space-y-2 overflow-y-auto">
            {visibleItems.map((item, index) => {
              const pending = isPendingConfirmation(item);
              const previousPending = index > 0 && isPendingConfirmation(visibleItems[index - 1]);
              const text = memoryText(item);
              const older = item.versions.filter((v) => v.version < item.version);
              const previous = older[older.length - 1];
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
                <li key={item.id} className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 py-2 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[var(--text-muted)]">{KIND_LABELS[item.kind]}</span>
                    {!!item.essential && <span className="rounded-sm bg-[var(--bg-input)] px-1 text-2xs uppercase tracking-eyebrow text-[var(--text-secondary)] font-semibold" title="Se inyecta en cada conversación aunque no mencione el tema">Fijado</span>}
                    <span className="min-w-0 flex-1 truncate font-medium text-[var(--text-primary)]">{item.title}</span>
                    <span className="tabular-nums text-[var(--text-muted)]">v{item.version}</span>
                  </div>
                  {item.status !== 'active' && (
                    <p className="text-[var(--accent-yellow)]">
                      {inactiveReason(item)}
                    </p>
                  )}
                  {item.kind === 'journal' && item.date && (
                    <p className="tabular-nums text-2xs text-[var(--text-muted)]">{item.date}</p>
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
                    {item.kind === 'rule' ? 'Confirma la regla para aplicarla en cada turno.' : 'Inferido: confírmalo, corrígelo o descártalo.'}
                  </p>}
                  <MemoryProvenance item={item} profiles={profiles} />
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
                  <div className="flex flex-wrap gap-1">
                    {editing?.id === item.id ? (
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
                        {sessionId && item.kind === 'procedure' && item.status === 'active' && trial?.id !== item.id && (
                          <Button size="sm" variant="ghost" onClick={() => setTrial({ id: item.id, sample: '' })}>
                            Probar procedimiento
                          </Button>
                        )}
                        {(item.kind === 'fact' || item.kind === 'preference') && (
                          <Button size="sm" variant="ghost" aria-pressed={!!item.essential}
                            onClick={() => void apply({ id: item.id, action: item.essential ? 'unpin' : 'pin' })}>
                            {item.essential ? 'Desfijar' : 'Fijar'}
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
                        {previous && (
                          <Button size="sm" variant="ghost" onClick={() => void apply({ id: item.id, action: 'revert', version: previous.version })}>
                            Volver a v{previous.version}
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => void remove(item)}>Borrar</Button>
                      </>
                    )}
                  </div>
                </li>
                </Fragment>
              );
            })}
          </ul>
          {visibleItems.length === 0 && (
            <p className="text-xs leading-relaxed text-[var(--text-muted)]">
              {loading
                ? 'Cargando memoria…'
                : query ? 'No hay recuerdos que coincidan.'
                : kindFilter ? 'No hay recuerdos de este tipo.' : 'El agente aún no ha guardado recuerdos.'}
            </p>
          )}
          <p className="shrink-0 text-2xs leading-relaxed text-[var(--text-muted)]">
            Los recuerdos orientan al agente; no conceden permisos y cada acción sigue el modo de permisos de la conversación.
          </p>
        </div>,
        document.body,
      )}
    </>
  );
}
