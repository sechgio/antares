import { memo, useCallback, useId, useMemo, useRef, useState } from 'react';
import { LayoutDashboard, Maximize2, X } from 'lucide-react';
import MarkdownCodeBlock from './MarkdownCodeBlock';
import { parseOpenUiDashboard, type Dashboard } from './openUiDashboard';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import OpenUiDashboardExplore from './OpenUiDashboardExplore';
import OpenUiPrototype from './OpenUiPrototype';
import { OpenUiDashboardTiles } from './OpenUiDashboardTiles';
import { NO_DASHBOARD_FILTERS } from './dashboardDataset';
import './openui-dashboard.css';

export function OpenUiDashboardSurface({ dashboard, source }: { dashboard: Dashboard; source?: string }) {
  const [panelHeight, setPanelHeight] = useState(0);
  const surfaceRef = useRef<HTMLElement>(null);
  const [screen, setScreen] = useState(0);
  const [filters, setFilters] = useState(NO_DASHBOARD_FILTERS);
  const titleId = useId();
  const close = useCallback(() => setPanelHeight(0), []);

  const subtitle =
    dashboard.kind === 'prototype'
      ? 'Prototipo interactivo'
      : dashboard.kind === 'dataset'
        ? 'Dashboard explorable'
        : 'Resumen interactivo';
  const content =
    dashboard.kind === 'dataset' ? (
      <OpenUiDashboardExplore
        dataset={dashboard.dataset}
        filters={filters}
        setFilters={setFilters}
        expanded={panelHeight > 0}
      />
    ) : dashboard.kind === 'prototype' ? (
      <OpenUiPrototype
        screens={dashboard.screens}
        screen={screen}
        setScreen={setScreen}
        expanded={panelHeight > 0}
        source={source}
      />
    ) : (
      <OpenUiDashboardTiles widgets={dashboard.widgets} expanded={panelHeight > 0} />
    );
  return (
    <section
      ref={surfaceRef}
      aria-label={dashboard.title}
      className="agent-openui"
      style={panelHeight ? { minHeight: panelHeight } : undefined}
    >
      <header className="agent-openui__header">
        <span className="agent-openui__icon" aria-hidden="true">
          <LayoutDashboard size={17} />
        </span>
        <div>
          <p>{subtitle}</p>
          <h3>{dashboard.title}</h3>
        </div>
        <Button
          className="agent-openui__expand"
          variant="ghost"
          size="sm"
          aria-haspopup="dialog"
          onClick={() => setPanelHeight(surfaceRef.current?.offsetHeight || 1)}
        >
          <Maximize2 size={15} /> Abrir panel
        </Button>
      </header>
      {panelHeight ? (
        <DialogSurface portal instant onClose={close} labelledBy={titleId} className="agent-openui__dialog">
          <div className="agent-openui">
            <header className="agent-openui__header">
              <span className="agent-openui__icon" aria-hidden="true">
                <LayoutDashboard size={17} />
              </span>
              <div>
                <p>{dashboard.kind === 'prototype' ? subtitle : 'Panel de análisis'}</p>
                <h3 id={titleId}>{dashboard.title}</h3>
              </div>
              <Button className="agent-openui__expand" variant="ghost" size="sm" onClick={close}>
                <X size={16} /> Cerrar panel
              </Button>
            </header>
            {content}
          </div>
        </DialogSurface>
      ) : (
        content
      )}
    </section>
  );
}

const OpenUiDashboardView = memo(function OpenUiDashboardView({ source }: { source: string }) {
  const dashboard = useMemo(() => parseOpenUiDashboard(source), [source]);
  return dashboard ? (
    <OpenUiDashboardSurface dashboard={dashboard} source={source} />
  ) : (
    <MarkdownCodeBlock lang="openui" text={source} />
  );
});
export default OpenUiDashboardView;
