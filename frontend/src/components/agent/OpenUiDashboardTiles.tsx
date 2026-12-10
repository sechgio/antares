import { lazy, Suspense, type ReactNode } from 'react';
import type { ChartSpec } from '../../../../shared/chart-spec.js';
import type { DashboardWidget } from './openUiDashboard';
import { TablePanel } from './PanelRenderer';

const DashboardChart = lazy(() => import('./OpenUiDashboardChart'));
type Metric = Extract<DashboardWidget, { kind: 'metric' }>;
type Card = Extract<DashboardWidget, { kind: 'card' }>;
type Group =
  | { kind: 'metrics'; items: Metric[] }
  | { kind: 'cards'; items: Card[] }
  | Exclude<DashboardWidget, Metric | Card>;

function groupMetrics(widgets: DashboardWidget[]): Group[] {
  const groups: Group[] = [];
  for (const widget of widgets) {
    const previous = groups[groups.length - 1];
    if (widget.kind === 'metric') {
      if (previous?.kind === 'metrics') previous.items.push(widget);
      else groups.push({ kind: 'metrics', items: [widget] });
    } else if (widget.kind === 'card') {
      if (previous?.kind === 'cards') previous.items.push(widget);
      else groups.push({ kind: 'cards', items: [widget] });
    } else groups.push(widget);
  }
  return groups;
}

export function DashboardChartCard({ spec, unit, children }: { spec: ChartSpec; unit: string; children?: ReactNode }) {
  return (
    <section className="agent-openui__chart" data-chart-kind={spec.type} aria-label={spec.title}>
      <header>
        <h4>{spec.title}</h4>
        <span>{unit}</span>
      </header>
      <Suspense
        fallback={
          <p className="agent-openui__chart-placeholder" role="status">
            Cargando gráfico…
          </p>
        }
      >
        <DashboardChart spec={spec} />
      </Suspense>
      {children}
    </section>
  );
}

function DashboardGroup({ group, expanded }: { group: Group; expanded: boolean }) {
  if (group.kind === 'metrics') {
    return (
      <dl className="agent-openui__metrics" aria-label="Indicadores">
        {group.items.map(({ label, value }, index) => (
          <div className="agent-openui__metric" key={index}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    );
  }
  if (group.kind === 'cards') {
    return (
      <div className="agent-openui__cards">
        {group.items.map(({ title, eyebrow, body }, index) => (
          <article className="agent-openui__card" key={index}>
            <p className="agent-openui__eyebrow">{eyebrow}</p>
            <h4>{title}</h4>
            <p>{body}</p>
          </article>
        ))}
      </div>
    );
  }
  if (group.kind === 'table') {
    return (
      <div className="agent-openui__table">
        <TablePanel props={group.props} paginateInline={expanded} />
      </div>
    );
  }
  return <DashboardChartCard spec={group.spec} unit={group.unit} />;
}

export function OpenUiDashboardTiles({ widgets, expanded }: { widgets: DashboardWidget[]; expanded: boolean }) {
  return (
    <div className="agent-openui__body">
      {groupMetrics(widgets).map((group, index) => (
        <DashboardGroup key={index} group={group} expanded={expanded} />
      ))}
    </div>
  );
}
