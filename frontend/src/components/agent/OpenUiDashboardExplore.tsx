import { useMemo, useRef, type RefObject } from 'react';
import { ChevronRight, RotateCcw } from 'lucide-react';
import Button from '../ui/Button';
import { TablePanel } from './PanelRenderer';
import { DashboardChartCard } from './OpenUiDashboardTiles';
import {
  dashboardSnapshot,
  NO_DASHBOARD_FILTERS,
  type DashboardDataset,
  type DashboardFilters,
} from './dashboardDataset';

const formatValue = new Intl.NumberFormat('es', { maximumFractionDigits: 4 });

type ExploreProps = {
  dataset: DashboardDataset;
  filters: DashboardFilters;
  setFilters: (filters: DashboardFilters) => void;
};

function DashboardFiltersBar({
  dataset,
  filters,
  setFilters,
  groupSelect,
}: ExploreProps & { groupSelect: RefObject<HTMLSelectElement | null> }) {
  const options = useMemo(() => [...new Set(dataset.rows.map(({ group }) => group))].sort(), [dataset]);
  return (
    <div className="agent-openui__filters" role="group" aria-label="Filtros del tablero">
      <label>
        {dataset.dimension}
        <select
          ref={groupSelect}
          value={filters.group}
          onChange={(e) => setFilters({ ...filters, group: e.target.value })}
        >
          <option value="">Todas</option>
          {options.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
      </label>
      <label>
        Desde
        <input type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} />
      </label>
      <label>
        Hasta
        <input type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} />
      </label>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => setFilters(NO_DASHBOARD_FILTERS)}
        disabled={!filters.group && !filters.from && !filters.to}
      >
        <RotateCcw size={14} /> Restablecer
      </Button>
    </div>
  );
}

export default function OpenUiDashboardExplore(props: ExploreProps & { expanded: boolean }) {
  const { dataset, filters, setFilters, expanded } = props;
  const groupSelect = useRef<HTMLSelectElement>(null);
  const { rows, total, average, trendChart, breakdownChart } = useMemo(
    () => dashboardSnapshot(dataset, filters),
    [dataset, filters],
  );
  const details = useMemo(
    () => ({
      title: 'Registros del tablero',
      columns: ['Fecha', dataset.dimension, 'Detalle', `${dataset.measure} (${dataset.unit})`],
      rows: rows.map(({ day, group, label, value }) => [day, group, label, value]),
    }),
    [rows, dataset],
  );
  return (
    <div className="agent-openui__body agent-openui__explore">
      <DashboardFiltersBar {...props} groupSelect={groupSelect} />
      <dl className="agent-openui__metrics" aria-label="Indicadores">
        <div className="agent-openui__metric">
          <dt>Total · {dataset.measure}</dt>
          <dd>
            {formatValue.format(total)} <small>{dataset.unit}</small>
          </dd>
        </div>
        <div className="agent-openui__metric">
          <dt>Promedio por registro</dt>
          <dd>
            {average === null ? '—' : formatValue.format(average)} {average !== null && <small>{dataset.unit}</small>}
          </dd>
        </div>
        <div className="agent-openui__metric">
          <dt>Registros visibles</dt>
          <dd role="status">
            {rows.length} <small>de {dataset.rows.length}</small>
          </dd>
        </div>
      </dl>
      {rows.length > 0 ? (
        <>
          <div className="agent-openui__plots">
            <DashboardChartCard spec={trendChart} unit={dataset.unit} />
            <DashboardChartCard spec={breakdownChart} unit={dataset.unit}>
              {breakdownChart.labels.length > 1 && (
                <div className="agent-openui__drill" role="group" aria-label="Explorar categoría">
                  {breakdownChart.labels.map((group) => (
                    <Button
                      key={group}
                      size="sm"
                      variant="ghost"
                      aria-label={`Ver detalle: ${group}`}
                      onClick={() => {
                        setFilters({ ...filters, group });
                        groupSelect.current?.focus();
                      }}
                    >
                      {group}
                      <ChevronRight size={13} />
                    </Button>
                  ))}
                </div>
              )}
            </DashboardChartCard>
          </div>
          <div className="agent-openui__table">
            <TablePanel props={details} paginateInline={expanded} />
          </div>
        </>
      ) : (
        <p className="agent-openui__empty">
          {filters.from && filters.to && filters.from > filters.to
            ? 'La fecha de inicio debe ser anterior o igual a la fecha final.'
            : 'No hay registros con estos filtros.'}
        </p>
      )}
      <footer className="agent-openui__source">
        <strong>Fuente:</strong> {dataset.source} · Datos de esta respuesta
      </footer>
    </div>
  );
}
