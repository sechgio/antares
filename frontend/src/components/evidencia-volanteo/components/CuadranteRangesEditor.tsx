import { Plus, Trash2, MapPin } from 'lucide-react';
import { DEFAULT_CUADRANTE_LABEL } from '../constants';
import type { CuadranteRange } from '../types';
import Button from '@/components/ui/Button';

interface Props {
  ranges: CuadranteRange[];
  totalPages: number;
  cuadranteLabel: string;
  showCuadranteLabel: boolean;
  onCuadranteLabelChange: (value: string) => void;
  onShowCuadranteLabelChange: (value: boolean) => void;
  onChange: (ranges: CuadranteRange[]) => void;
  onAdd: () => void;
}

function updateRange(
  ranges: CuadranteRange[],
  id: string,
  patch: Partial<CuadranteRange>,
): CuadranteRange[] {
  return ranges.map((r) => (r.id === id ? { ...r, ...patch } : r));
}

export default function CuadranteRangesEditor({
  ranges,
  totalPages,
  cuadranteLabel,
  showCuadranteLabel,
  onCuadranteLabelChange,
  onShowCuadranteLabelChange,
  onChange,
  onAdd,
}: Props) {
  const maxPage = Math.max(1, totalPages);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[var(--text-muted)]">
          <MapPin size={14} />
          <span className="text-2xs font-semibold uppercase tracking-eyebrow">
            Cuadrantes por hojas
          </span>
        </div>
        <Button variant="none" size="none"
          onClick={onAdd}
          className="flex items-center gap-1 text-2xs font-medium text-[var(--accent-text)] hover:opacity-80 transition-opacity"
        >
          <Plus size={12} />
          Agregar
        </Button>
      </div>

      <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 flex flex-col gap-2.5">
        <label className="flex items-center gap-2 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={showCuadranteLabel}
            onChange={(e) => onShowCuadranteLabelChange(e.target.checked)}
            className="rounded-sm border-[var(--border-subtle)] text-[var(--accent-text)] focus:ring-[var(--accent-primary)]"
          />
          <span className="text-xs font-medium text-[var(--text-secondary)]">
            Mostrar etiqueta en el documento
          </span>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-2xs font-medium text-[var(--text-muted)]">Texto de la etiqueta</span>
          <input
            type="text"
            value={cuadranteLabel}
            onChange={(e) => onCuadranteLabelChange(e.target.value)}
            disabled={!showCuadranteLabel}
            placeholder={DEFAULT_CUADRANTE_LABEL}
            className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent-primary)] focus:border-[var(--accent-primary)] transition-shadow disabled:opacity-50 disabled:cursor-not-allowed"
          />
        </label>
      </div>

      <div className="flex flex-col gap-3">
        {ranges.map((range, index) => (
          <div
            key={range.id}
            className="group rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 flex flex-col gap-3 transition-colors hover:border-[color:color-mix(in_srgb,var(--text-muted)_30%,transparent)]"
          >
            <div className="flex items-center justify-between">
              <span className="text-2xs font-semibold text-[var(--text-secondary)] uppercase tracking-eyebrow">
                Rango {index + 1}
              </span>
              {ranges.length > 1 && (
                <Button variant="none" size="none"
                  onClick={() => onChange(ranges.filter((r) => r.id !== range.id))}
                  className="p-1 text-[var(--text-muted)] hover:text-[var(--accent-red)] opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 group-focus-within:opacity-100 transition-opacity"
                  aria-label="Eliminar rango"
                >
                  <Trash2 size={14} />
                </Button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <label className="flex flex-col gap-1 flex-1 min-w-0">
                <span className="text-2xs font-medium text-[var(--text-muted)]">Desde hoja</span>
                <input
                  type="number"
                  min={1}
                  max={maxPage}
                  value={range.fromPage}
                  onChange={(e) => {
                    const fromPage = Math.max(1, Math.min(maxPage, Number(e.target.value) || 1));
                    const toPage = Math.max(fromPage, range.toPage);
                    onChange(updateRange(ranges, range.id, { fromPage, toPage }));
                  }}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent-primary)] focus:border-[var(--accent-primary)] transition-shadow"
                />
              </label>
              <span className="text-2xs text-[var(--text-muted)] pt-5">al</span>
              <label className="flex flex-col gap-1 flex-1 min-w-0">
                <span className="text-2xs font-medium text-[var(--text-muted)]">Hasta hoja</span>
                <input
                  type="number"
                  min={range.fromPage}
                  max={maxPage}
                  value={range.toPage}
                  onChange={(e) => {
                    const toPage = Math.max(
                      range.fromPage,
                      Math.min(maxPage, Number(e.target.value) || range.fromPage),
                    );
                    onChange(updateRange(ranges, range.id, { toPage }));
                  }}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent-primary)] focus:border-[var(--accent-primary)] transition-shadow"
                />
              </label>
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-2xs font-medium text-[var(--text-muted)]">Cuadrante afectado</span>
              <textarea
                rows={2}
                value={range.cuadrante}
                onChange={(e) => onChange(updateRange(ranges, range.id, { cuadrante: e.target.value }))}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 py-2 text-sm resize-none focus:outline-none focus:ring-1 focus:ring-[var(--accent-primary)] focus:border-[var(--accent-primary)] transition-shadow placeholder:text-[color:color-mix(in_srgb,var(--text-muted)_50%,transparent)]"
                placeholder="AV EL SOL-AV.GUARDIA CIVIL, DISTRITO CHORRILLOS"
              />
            </label>
          </div>
        ))}
      </div>
    </div>
  );
}
