import { useId, type ReactNode, type RefObject } from 'react';
import { BookOpen, CircleAlert, History, Layers, SearchX, X } from 'lucide-react';
import Button from '../ui/Button';
import './memory-panel.css';

const views = ['Recuerdos', 'Consolidaciones', 'Cambios'];

export function MemoryPanel({
  view,
  onView,
  activeTab,
  close,
  error,
  retry,
  children,
}: {
  view: number;
  onView: (index: number) => void;
  activeTab: RefObject<HTMLButtonElement | null>;
  close: () => void;
  error: string;
  retry: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <>
      <div className="flex shrink-0 items-center justify-between pl-4 pr-2.5 pt-2.5">
        <span className="text-md font-semibold tracking-tight">Memoria del agente</span>
        <Button
          variant="ghost"
          size="none"
          aria-label="Cerrar memoria"
          className="memory-panel-close size-8 rounded-lg"
          onClick={close}
        >
          <X size={16} aria-hidden="true" />
        </Button>
      </div>
      <div role="tablist" aria-label="Vistas de memoria" className="memory-panel-tabs">
        {views.map((label, index) => (
          <button
            key={label}
            type="button"
            role="tab"
            aria-selected={view === index}
            id={id + index}
            aria-controls={id + '-panel'}
            ref={view === index ? activeTab : undefined}
            tabIndex={view === index ? 0 : -1}
            onClick={() => onView(index)}
            onKeyDown={(event) => {
              const next = {
                ArrowRight: (index + 1) % views.length,
                ArrowLeft: (index + views.length - 1) % views.length,
                Home: 0,
                End: views.length - 1,
              }[event.key];
              if (next === undefined) return;
              event.preventDefault();
              onView(next);
              document.getElementById(id + next)?.focus();
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div id={id + '-panel'} role="tabpanel" aria-labelledby={id + view} className="memory-panel-body">
        {error && view !== 1 ? (
          <MemoryStatus kind="error" title={error}>
            <Button size="sm" variant="secondary" onClick={retry}>
              Reintentar
            </Button>
          </MemoryStatus>
        ) : (
          children
        )}
      </div>
    </>
  );
}

const icons = { empty: BookOpen, filtered: SearchX, error: CircleAlert, changes: History, consolidations: Layers };

export function MemoryStatus({
  kind,
  title,
  children,
}: {
  kind: keyof typeof icons;
  title: string;
  children?: ReactNode;
}) {
  const Icon = icons[kind];
  return (
    <div className="memory-panel-status">
      <Icon size={24} strokeWidth={1.6} aria-hidden="true" />
      <p role={kind === 'error' ? 'alert' : 'status'} className="font-medium text-[var(--text-primary)]">
        {title}
      </p>
      {children}
    </div>
  );
}

export function MemoryResults({
  loading,
  count,
  query,
  filter,
  clear,
}: {
  loading: boolean;
  count: number;
  query: string;
  filter: string;
  clear: () => void;
}) {
  if (loading)
    return (
      <p className="m-auto text-sm text-[var(--text-secondary)]" role="status">
        Cargando memoria…
      </p>
    );
  if (count)
    return query || filter ? (
      <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
        <span role="status">{count === 1 ? '1 recuerdo' : `${count} recuerdos`}</span>
        <Button variant="ghost" size="none" className="px-2 py-1" onClick={clear}>
          Limpiar filtros
        </Button>
      </div>
    ) : null;
  if (query || filter)
    return (
      <MemoryStatus
        kind="filtered"
        title={query ? 'No hay recuerdos que coincidan.' : 'No hay recuerdos de este tipo.'}
      >
        <Button size="sm" variant="secondary" onClick={clear}>
          Limpiar filtros
        </Button>
      </MemoryStatus>
    );
  return (
    <MemoryStatus kind="empty" title="El agente aún no ha guardado recuerdos.">
      <p>Aquí podrás revisar y corregir lo que recuerde de tus conversaciones.</p>
    </MemoryStatus>
  );
}
