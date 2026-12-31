import { useEffect, useState } from 'react';
import { Check, CircleCheck, Clock3, ListFilter, Undo2 } from 'lucide-react';
import { agentApi, type Consolidation, type ConsolidationAction, type AgentProfile } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import { MemoryStatus } from './MemoryPanel';

export const labels: Record<string, string> = {
  promoted: 'Promovido',
  merged: 'Fusionado',
  superseded: 'Reemplazado',
  archived: 'Archivado',
  discarded: 'Descartado',
  suspended: 'Suspendido',
  deduplicated: 'Duplicado',
  lesson: 'Lección',
  consolidated: 'Diario consolidado',
  merge: 'Posible duplicado',
  archive: 'Propuesta de archivo',
  conflict: 'Conflicto',
};
const states: Record<ConsolidationAction['state'], string> = {
  pending: 'Pendiente',
  applied: 'Aplicado',
  readonly: 'Solo lectura',
  undone: 'Revertido',
  accepted: 'Aceptado',
  dismissed: 'Descartado',
  stale: 'El recuerdo cambió',
};
type Decision = Parameters<typeof agentApi.agentMemoryDecide>[1];

export function MemoryTime({ at }: { at: number }) {
  const date = new Date(at);
  return (
    <time className="text-xs tabular-nums text-[var(--text-secondary)]" dateTime={date.toISOString()}>
      {date.toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' })}
    </time>
  );
}

export function ActionState({ state }: Pick<ConsolidationAction, 'state'>) {
  const Icon = state === 'pending' ? Clock3 : state === 'applied' || state === 'accepted' ? CircleCheck : null;
  return (
    <span className="memory-action-state" data-state={state}>
      {Icon && <Icon size={13} aria-hidden="true" />}
      {states[state]}
    </span>
  );
}

function summary(counts: Consolidation['counts']) {
  const values: [number, string][] = [
    [counts.promoted ?? 0, 'promovido'],
    [counts.updated ?? 0, 'fusionado'],
    [counts.superseded ?? 0, 'reemplazado'],
    [counts.obsoleted ?? 0, 'suspendido'],
    [(counts.insufficient ?? 0) + (counts.rejected ?? 0), 'descartado'],
  ];
  if (counts.archived) values.push([counts.archived, 'archivado']);
  return values
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n} ${label}${n === 1 ? '' : 's'}`)
    .join(' · ');
}

export function ActionValues({ action }: { action: ConsolidationAction }) {
  const proposed = ['merge', 'archive', 'conflict', 'lesson'].includes(action.action);
  if (!action.previous && !action.content) return null;
  return (
    <dl className="memory-comparison">
      {action.previous && (
        <div>
          <dt>{action.state === 'pending' ? 'Guardado' : 'Anterior'}</dt>
          <dd>{action.previous}</dd>
        </div>
      )}
      {action.content && (
        <div>
          <dt>{proposed ? 'Propuesta' : action.previous ? 'Nuevo' : 'Contenido'}</dt>
          <dd>{action.content}</dd>
        </div>
      )}
    </dl>
  );
}

function Change({
  action,
  busy,
  decide,
}: {
  action: ConsolidationAction;
  busy: boolean;
  decide: (id: string, decision: Decision) => Promise<void>;
}) {
  const conflict = action.action === 'conflict';
  const accept =
    action.action === 'lesson'
      ? 'Confirmar lección'
      : conflict
        ? 'Usar nuevo'
        : action.action === 'merge'
          ? 'Fusionar'
          : 'Archivar';
  const submit = (decision: Decision) => {
    if (action.id) void decide(action.id, decision);
  };
  return (
    <li className="space-y-2 rounded-xl border border-[var(--border-subtle)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
        <span>{labels[action.action] ?? 'Cambio'}</span>
        <ActionState state={action.state} />
      </div>
      <p className="text-base font-semibold leading-snug text-[var(--text-primary)]">{action.title}</p>
      <ActionValues action={action} />
      {action.reason && (
        <p>{action.reason === 'insufficient_evidence' ? 'Falta evidencia suficiente.' : action.reason}</p>
      )}
      {action.evidence.map((source, index) => (
        <blockquote key={index} className="border-l-2 border-[var(--border-medium)] pl-2.5 text-xs">
          {source.date && <time className="block font-medium tabular-nums">{source.date}</time>}
          {source.snippet}
        </blockquote>
      ))}
      {action.state === 'pending' && conflict && <p className="font-medium">¿Qué dato quieres conservar?</p>}
      <div className="flex flex-wrap items-center gap-1 empty:hidden">
        {action.state === 'pending' && (
          <>
            <Button disabled={busy} size="sm" onClick={() => submit('accept')}>
              <Check size={14} aria-hidden="true" />
              {accept}
            </Button>
            <Button disabled={busy} size="sm" variant="ghost" onClick={() => submit('dismiss')}>
              {conflict ? 'Conservar anterior' : 'Descartar'}
            </Button>
          </>
        )}
        {action.state === 'applied' && (
          <Button disabled={busy} size="sm" variant="secondary" onClick={() => submit('undo')}>
            <Undo2 size={14} aria-hidden="true" />
            Revertir
          </Button>
        )}
      </div>
    </li>
  );
}

export default function MemoryConsolidations({
  profiles,
  refresh,
}: {
  profiles: AgentProfile[];
  refresh: () => Promise<void>;
}) {
  const [events, setEvents] = useState<Consolidation[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [onlyPending, setOnlyPending] = useState(false);
  const pending = events?.flatMap((event) => event.actions).filter((action) => action.state === 'pending').length ?? 0;
  const filtered = onlyPending && pending > 0;
  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setError('');
    void agentApi
      .agentMemoryConsolidations()
      .then((result) => {
        if (cancelled) return;
        setEvents(result.events);
        if (!result.events.some((event) => event.actions.some((action) => action.state === 'pending')))
          setOnlyPending(false);
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, 'No se pudo leer el historial'));
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reload]);

  async function decide(id: string, decision: Decision) {
    setBusy(true);
    try {
      await agentApi.agentMemoryDecide(id, decision);
      void refresh();
      setReload((n) => n + 1);
    } catch (err) {
      setError(errorMessage(err, 'No se pudo aplicar la decisión'));
      setBusy(false);
    }
  }

  return (
    <>
      {pending > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-1 text-sm">
          <span role="status">{pending === 1 ? '1 decisión pendiente' : `${pending} decisiones pendientes`}</span>
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={filtered}
            className="aria-pressed:bg-[var(--bg-input)] aria-pressed:text-[var(--text-primary)]"
            onClick={() => setOnlyPending(!filtered)}
          >
            <ListFilter size={14} aria-hidden="true" />
            Solo pendientes
          </Button>
        </div>
      )}
      <div
        key={String(filtered)}
        className="custom-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto pr-1 text-sm leading-relaxed text-[var(--text-secondary)] [overflow-wrap:anywhere]"
      >
        {error && (
          <div role="alert">
            {error}
            <Button size="sm" variant="ghost" onClick={() => setReload((n) => n + 1)}>
              Volver a cargar
            </Button>
          </div>
        )}
        {!events && !error && <p role="status">Cargando consolidaciones…</p>}
        {events?.length === 0 && (
          <MemoryStatus kind="consolidations" title="Aún no hay consolidaciones.">
            <p>Aquí podrás revisar qué recuerdos se combinaron y resolver conflictos.</p>
          </MemoryStatus>
        )}
        {events?.map(({ id, at, profile_id, counts, actions }) => {
          const rows = filtered ? actions.filter((action) => action.state === 'pending') : actions;
          if (!rows.length && filtered) return null;
          const totals = filtered ? '' : summary(counts);
          return (
            <section key={id} className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                <h3 className="font-semibold text-[var(--text-primary)]">
                  {profiles.find((profile) => profile.id === profile_id)?.name ?? profile_id}
                </h3>
                <MemoryTime at={at} />
              </div>
              {totals && <p className="text-xs tabular-nums">{totals}</p>}
              {!rows.length && !totals && <p className="text-xs">Sin cambios en esta revisión.</p>}
              <ul className="space-y-2">
                {rows.map((action, index) => (
                  <Change key={action.id ?? index} action={action} busy={busy} decide={decide} />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
