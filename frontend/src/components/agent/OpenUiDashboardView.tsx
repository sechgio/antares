import { lazy, memo, Suspense, useMemo } from 'react';
import { LayoutDashboard } from 'lucide-react';
import MarkdownCodeBlock from './MarkdownCodeBlock';
import { parseOpenUiDashboard, type DashboardWidget } from './openUiDashboard';
import { TablePanel } from './PanelRenderer';
import './openui-dashboard.css';

const DashboardChart = lazy(() => import('./OpenUiDashboardChart'));
type Metric = Extract<DashboardWidget, { kind: 'metric' }>;
type Group = { kind: 'metrics'; items: Metric[] } | Exclude<DashboardWidget, Metric>;

function groupMetrics(widgets: DashboardWidget[]): Group[] {
  const groups: Group[] = [];
  for (const widget of widgets) {
    const previous = groups[groups.length - 1];
    if (widget.kind !== 'metric') groups.push(widget);
    else if (previous?.kind === 'metrics') previous.items.push(widget);
    else groups.push({ kind: 'metrics', items: [widget] });
  }
  return groups;
}

function DashboardGroup({ group }: { group: Group }) {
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
  if (group.kind === 'table') {
    return (
      <div className="agent-openui__table">
        <TablePanel props={group.props} />
      </div>
    );
  }
  return (
    <section className="agent-openui__chart" aria-label={group.spec.title}>
      <header>
        <h4>{group.spec.title}</h4>
        <span>{group.unit}</span>
      </header>
      <Suspense
        fallback={
          <p className="agent-openui__chart-placeholder" role="status">
            Cargando gráfico…
          </p>
        }
      >
        <DashboardChart spec={group.spec} />
      </Suspense>
    </section>
  );
}

const OpenUiDashboardView = memo(function OpenUiDashboardView({ source }: { source: string }) {
  const dashboard = useMemo(() => {
    const parsed = parseOpenUiDashboard(source);
    return parsed && { title: parsed.title, groups: groupMetrics(parsed.widgets) };
  }, [source]);
  if (!dashboard) return <MarkdownCodeBlock lang="openui" text={source} />;

  return (
    <section aria-label={dashboard.title} className="agent-openui">
      <header className="agent-openui__header">
        <span className="agent-openui__icon" aria-hidden="true">
          <LayoutDashboard size={17} />
        </span>
        <div>
          <p>Resumen interactivo</p>
          <h3>{dashboard.title}</h3>
        </div>
      </header>
      <div className="agent-openui__body">
        {dashboard.groups.map((group, index) => (
          <DashboardGroup key={index} group={group} />
        ))}
      </div>
    </section>
  );
});

export default OpenUiDashboardView;
