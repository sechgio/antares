import type { ReactNode } from 'react';
import { RefreshCw, Search } from 'lucide-react';

export const CATALOG_WIDTH = 'mx-auto w-full max-w-[1360px] px-4 pb-8 pt-4 lg:px-6';
// Columnas según el ancho real del panel (no del viewport): llena el espacio lateral en vez de alargar el scroll.
export const CATALOG_GRID = 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-x-8 gap-y-0.5';
export const CATALOG_ROW =
  '-mx-2 flex min-w-0 items-center gap-3.5 rounded-xl px-2 py-1.5 text-left transition-colors duration-150 hover:bg-[color:color-mix(in_srgb,var(--text-primary)_3%,transparent)]';
export const CATALOG_PILL =
  'flex h-8 w-[104px] shrink-0 items-center justify-center rounded-full text-sm font-medium transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] group-active:scale-[0.97]';
export const PILL_SOLID =
  'bg-[var(--bg-input)] text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] group-hover:bg-[var(--bg-elevated)]';
export const PILL_QUIET =
  'border border-[var(--border-subtle)] text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]';

export function SearchField({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <label className="flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 transition-[border-color] duration-150 focus-within:border-[var(--border-active)]">
      <Search size={15} className="shrink-0 text-[var(--text-muted)]" aria-hidden />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={label}
        aria-label={label}
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent text-base text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
      />
    </label>
  );
}

export function RefreshButton({ busy, label, onClick }: { busy: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-label={label}
      title="Actualizar"
      className="flex size-10 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition-[color,background-color,transform] duration-150 hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] active:scale-[0.96] disabled:opacity-50"
    >
      <RefreshCw size={15} className={busy ? 'animate-spin' : undefined} />
    </button>
  );
}

export function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition-[background-color,color,transform] duration-150 active:scale-[0.97] ${
        active
          ? 'bg-[var(--text-primary)] text-[var(--bg-base)]'
          : 'bg-[var(--bg-input)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
      }`}
    >
      {children}
    </button>
  );
}

export function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <h2 className="mb-1.5 flex h-6 items-center gap-2 text-base font-semibold text-[var(--text-primary)]">
      {children}
    </h2>
  );
}

// La cabecera reserva la altura de la acción de la derecha: el subtítulo nunca comparte fila con ella,
// así que la acción puede llegar tarde (p. ej. el resumen de conectados) sin recolocar el texto.
export function CatalogHeader({ title, subtitle, action }: { title: string; subtitle: string; action?: ReactNode }) {
  return (
    <header>
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h1 className="min-w-0 truncate text-xl font-semibold leading-normal tracking-tight text-[var(--text-primary)]">
          {title}
        </h1>
        {action}
      </div>
      <p className="mt-0.5 text-base text-[var(--text-secondary)]">{subtitle}</p>
    </header>
  );
}

// Cabecera, búsqueda y filtros quedan fijos arriba; solo la lista se desplaza bajo ellos.
export function CatalogToolbar({ children }: { children: ReactNode }) {
  return (
    <div className="sticky top-0 z-10 -mx-4 -mt-4 bg-[var(--bg-base)] px-4 pb-2 pt-4 lg:-mx-6 lg:px-6">{children}</div>
  );
}

// Una sola fila con desplazamiento horizontal: los filtros que llegan con los datos no cambian su altura.
// El borde final se desvanece para anunciar que hay más; el relleno deja nítido el último filtro al llegar al final.
export function ChipRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="no-scrollbar mt-2.5 flex h-8 gap-1.5 overflow-x-auto pr-8 [mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)]">
      {children}
    </div>
  );
}

// Mismas medidas que una fila real (y que el título de sección, si lo hay) para que el contenido no salte al llegar.
export function RowSkeletons({
  label,
  count = 8,
  heading = false,
}: {
  label: string;
  count?: number;
  heading?: boolean;
}) {
  return (
    <div aria-label={label} className="loading-reveal mt-4">
      {heading && (
        <div className="mb-1.5 flex h-6 items-center">
          <div className="h-3.5 w-24 animate-pulse rounded bg-[var(--bg-input)]" />
        </div>
      )}
      <div className={CATALOG_GRID}>
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="flex items-center gap-3.5 py-1.5">
            <div className="size-10 shrink-0 animate-pulse rounded-xl bg-[var(--bg-input)]" />
            <div className="h-3.5 w-28 animate-pulse rounded bg-[var(--bg-input)]" />
            <div className="ml-auto h-8 w-[104px] animate-pulse rounded-full bg-[var(--bg-input)]" />
          </div>
        ))}
      </div>
    </div>
  );
}
