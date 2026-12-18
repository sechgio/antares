import { lazy, Suspense, type ReactNode } from 'react';
import ErrorBoundary from '../ui/ErrorBoundary';
import MarkdownCodeBlock from './MarkdownCodeBlock';
import './openui-dashboard.css';
import type { Block } from './markdownBlocks';

const OpenUiEditView = lazy(() => import('./OpenUiEditView'));
const OpenUiDashboardView = lazy(() => import('./OpenUiDashboardView'));
export const VISUAL_LABELS: Record<string, string> = {
  chart: 'gráfico',
  svg: 'ilustración',
  html: 'interfaz',
  mermaid: 'diagrama',
  openui: 'panel de resumen',
  'openui-edit': 'cambio de interfaz',
};

function DashboardPlaceholder({ editing }: { editing: boolean }) {
  const bar = 'rounded bg-[var(--bg-input)]';
  return (
    <div role="status">
      {editing && <div className={`${bar} h-5 w-2/3`} />}
      <div className="agent-openui">
        <div className="agent-openui__header">
          <span className="agent-openui__icon" />
          <div>
            <p>Generando {editing ? VISUAL_LABELS['openui-edit'] : VISUAL_LABELS.openui}…</p>
            <div className={`${bar} agent-openui__title-placeholder h-[1lh] w-1/2`} />
          </div>
        </div>
        <div className="agent-openui__body motion-safe:animate-pulse" aria-hidden="true">
          <dl className="agent-openui__metric">
            <dt className={`${bar} h-[1lh] w-1/3`} />
            <dd className={`${bar} h-[1lh] w-1/2`} />
          </dl>
          <div className="agent-openui__table">
            <div className="agent-panel__head">
              <div className="agent-panel__title flex flex-wrap gap-x-2">
                <div className={`${bar} h-[1lh] w-20`} />
                <div className={`${bar} h-[1lh] w-14`} />
              </div>
              <div className="agent-panel__search" />
              <div className="agent-panel__tool" />
              <div className="agent-panel__tool" />
            </div>
            <div className="divide-y divide-[var(--border-subtle)] text-sm">
              {[0, 1, 2].map((i) => (
                <div key={i} className="grid grid-cols-2 gap-4 py-2">
                  <div className={`${bar} h-[1lh]`} />
                  <div className={bar} />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      {editing && <div className={`${bar} h-[1lh] w-1/2 text-xs`} />}
    </div>
  );
}

export function VisualPlaceholder({ lang }: { lang: string }) {
  if (isOpenUiLanguage(lang)) return <DashboardPlaceholder editing={lang === 'openui-edit'} />;
  return (
    <div
      role="status"
      className="w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
    >
      <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] py-2 pl-4 pr-2.5">
        <p className="min-w-0 flex-1 truncate text-sm text-[var(--text-muted)]">Generando {VISUAL_LABELS[lang]}…</p>
        <div className="w-28 rounded-lg bg-[var(--bg-input)] py-1 text-xs"><div className="h-[1lh]" /></div>
      </div>
      <div className="px-4 pb-4 pt-3.5 motion-safe:animate-pulse" aria-hidden="true">
        {lang === 'chart' ? (
          <div className="chat-chart-placeholder flex items-end gap-2">
            {[45, 70, 55, 85, 40, 65].map((height, i) => (
              <span key={i} className="flex-1 rounded-t-sm bg-[var(--bg-input)]" style={{ height: `${height}%` }} />
            ))}
          </div>
        ) : (
          <div className={`rounded bg-[var(--bg-input)] ${lang === 'mermaid' ? 'h-[60px]' : 'h-40'}`} />
        )}
      </div>
    </div>
  );
}

export function isOpenUiLanguage(lang?: string) {
  return lang === 'openui' || lang === 'openui-edit';
}

export function OpenUiBlock({
  block,
  enabled,
  streaming,
  editingPending,
  cursor,
  messageId,
}: {
  block: Extract<Block, { kind: 'code' }>;
  enabled?: boolean;
  streaming: boolean;
  editingPending: boolean;
  cursor: ReactNode;
  messageId?: number;
}) {
  const code = <MarkdownCodeBlock lang={block.lang} text={block.text} open={block.open} cursor={cursor} />;
  if (!enabled || (block.open && !streaming && !editingPending)) return code;
  const editing = block.lang === 'openui-edit';
  const loading = <VisualPlaceholder lang={editing ? 'openui-edit' : 'openui'} />;
  if (block.open || (editing && editingPending)) return loading;
  return (
    <Suspense fallback={loading}>
      <ErrorBoundary key={block.text} view="agent-openui" fallback={code}>
        {editing ? (
          <OpenUiEditView source={block.text} messageId={messageId} />
        ) : (
          <OpenUiDashboardView source={block.text} />
        )}
      </ErrorBoundary>
    </Suspense>
  );
}
