import { memo, useMemo } from 'react';
import MarkdownCodeBlock from './MarkdownCodeBlock';
import { parseOpenUiDashboard } from './openUiDashboard';
import { TablePanel } from './PanelRenderer';

const OpenUiDashboardView = memo(function OpenUiDashboardView({ source }: { source: string }) {
  const dashboard = useMemo(() => parseOpenUiDashboard(source), [source]);
  if (!dashboard) return <MarkdownCodeBlock lang="openui" text={source} />;

  return (
    <section aria-label={dashboard.title} className="agent-panel grid min-w-0 gap-3">
      <h3 className="agent-panel__title">{dashboard.title}</h3>
      <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2">
        {dashboard.widgets.map((item, index) =>
          item.kind === 'table' ? (
            <div key={index} className="col-span-full min-w-0">
              <TablePanel props={item.props} />
            </div>
          ) : (
            <div
              key={index}
              className="min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3"
            >
              <p className="break-words text-xs text-[var(--text-secondary)]">{item.label}</p>
              <p className="mt-1 break-words text-base font-semibold tabular-nums text-[var(--text-primary)]">
                {item.value}
              </p>
            </div>
          ),
        )}
      </div>
    </section>
  );
});

export default OpenUiDashboardView;
