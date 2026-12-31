import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, History, Layers, Pencil, Search, X } from 'lucide-react';
import { agentApi, type AgentMemoryItem, type Consolidation } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { ActionState, ActionValues, labels, MemoryTime } from './MemoryConsolidations';
import { searchKey } from './memoryFilter';
import { MemoryStatus } from './MemoryPanel';
import { memoryAuthor, MemoryOrigin } from './MemoryOrigin';

type Version = AgentMemoryItem['versions'][number];
type Change = { key: string; at: number; author: string; title: string; details: ReactNode; icon: typeof Pencil };
const fieldLabels = [
  'Título',
  'Contenido',
  'Cuándo usarlo',
  'Fecha',
  'Estado',
  'Siguiente paso',
  'Necesidades',
  'Alias',
  'Pasos',
];

function fields(v: Version) {
  return [
    v.title,
    v.content,
    v.when,
    v.date,
    v.workstream_status,
    v.next_step,
    v.needs,
    v.aliases?.join(', '),
    v.steps?.map((step) => step.tool + ' · ' + step.purpose).join('\n'),
  ];
}

function Difference({ label, before, after }: { label: string; before?: string; after?: string }) {
  if (!before && !after) return null;
  return (
    <div className="memory-difference">
      <p className="text-xs font-medium text-[var(--text-secondary)]">{label}</p>
      {before && <del>− {before}</del>}
      {after && <ins>+ {after}</ins>}
    </div>
  );
}

function auditChanges(events: Consolidation[]): Change[] {
  return events.flatMap((event) =>
    event.actions.flatMap((action, i) => {
      const key = event.id + '-' + i;
      const rows: Change[] = [
        {
          key,
          at: event.at,
          author: event.by_user ? 'Tú' : 'Consolidación',
          icon: Layers,
          title: (labels[action.action] ?? 'Cambio') + ' · ' + action.title,
          details: (
            <>
              <ActionState state={action.state} />
              <ActionValues action={action} />
            </>
          ),
        },
      ];
      if (action.decided_at && action.state !== 'readonly')
        rows.push({
          key: key + '-decision',
          at: action.decided_at,
          author: 'Tú',
          title: action.title,
          icon: Check,
          details: (
            <p>
              {action.state === 'undone'
                ? 'Revertiste el cambio'
                : action.state === 'accepted'
                  ? 'Aceptaste la propuesta'
                  : 'Descartaste la propuesta'}
            </p>
          ),
        });
      return rows;
    }),
  );
}

export default function MemoryChanges({
  items,
  restore,
  close,
}: {
  items: AgentMemoryItem[];
  restore?: (id: string, version: number) => Promise<void>;
  close: () => void;
}) {
  const [audit, setAudit] = useState<Consolidation[]>();
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void agentApi.agentMemoryConsolidations().then(
      (result) => {
        if (active) setAudit(result.events);
      },
      (cause) => {
        if (active) fail(errorMessage(cause, 'No se pudo leer la auditoría.'));
      },
    );
    return () => {
      active = false;
    };
  }, []);
  const changes = auditChanges(audit ?? []);
  for (const item of items) {
    item.versions.forEach((version, index) => {
      const previous = item.versions[index - 1];
      const before = previous && previous.version === version.version - 1 ? fields(previous) : [];
      const source = version.source;
      const sessions = source.session_id ? [source.session_id] : (version.origin_sessions ?? []);
      changes.push({
        key: item.id + '-' + version.version,
        at: version.created_at,
        author: memoryAuthor(source),
        icon: Pencil,
        title: (version.title ?? item.title) + ' · v' + version.version,
        details: (
          <>
            {fields(version).map((value, i) =>
              value !== before[i] && (i > 0 || previous !== undefined) ? (
                <Difference key={i} label={fieldLabels[i]} before={before[i]} after={value} />
              ) : null,
            )}
            {sessions.map((id) => (
              <p className="text-xs text-[var(--text-secondary)]" key={id}>
                <MemoryOrigin session={id} message={source.message_id} close={close} />
              </p>
            ))}
            {source.edited_in && (
              <p className="text-xs text-[var(--text-secondary)]">
                Edición · <MemoryOrigin session={source.edited_in} close={close} />
              </p>
            )}
            {restore && version.version !== item.version && !item.pending_conflict && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await restore(item.id, version.version);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <History size={14} aria-hidden="true" />
                Restaurar esta versión
              </Button>
            )}
          </>
        ),
      });
    });
  }
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {!audit && !error && <p role="status">Cargando auditoría…</p>}
      {!changes.length && audit && (
        <MemoryStatus kind="changes" title="Aún no hay cambios.">
          <p>Aquí verás el historial de ediciones y las versiones anteriores.</p>
        </MemoryStatus>
      )}
      {changes.length > 0 && <ChangeHistory changes={changes.reverse().sort((a, b) => b.at - a.at)} />}
    </>
  );
}

function ChangeHistory({ changes }: { changes: Change[] }) {
  const [search, setSearch] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const query = searchKey(search.trim());
  const matches = query
    ? changes.filter((change) => searchKey(change.title + ' ' + change.author).includes(query))
    : changes;
  return (
    <>
      <div className="memory-change-search relative shrink-0 text-[var(--text-secondary)]">
        <Search
          size={15}
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
        />
        <Input
          ref={input}
          type="search"
          aria-label="Buscar cambios"
          placeholder="Buscar por título o autor"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {search && (
          <Button
            size="none"
            variant="ghost"
            aria-label="Limpiar búsqueda"
            className="absolute right-1 top-1 size-7"
            onClick={() => {
              setSearch('');
              input.current?.focus();
            }}
          >
            <X size={14} aria-hidden="true" />
          </Button>
        )}
      </div>
      {matches.length === 0 ? (
        <MemoryStatus kind="filtered" title="No hay cambios que coincidan." />
      ) : (
        <ol
          aria-label="Historial de cambios"
          className="memory-timeline custom-scrollbar min-h-0 overflow-y-auto text-sm leading-relaxed [overflow-wrap:anywhere]"
        >
          {matches.map(({ key, title, at, author, details, icon: Icon }) => (
            <li key={key}>
              <span className="memory-timeline-icon">
                <Icon aria-hidden="true" size={13} />
              </span>
              <h3 className="text-base font-semibold leading-snug">{title}</h3>
              <div className="flex flex-wrap justify-between gap-x-2 text-xs text-[var(--text-secondary)]">
                <span>{author}</span>
                <MemoryTime at={at} />
              </div>
              {details}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
