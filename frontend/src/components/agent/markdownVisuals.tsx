import { lazy, Suspense, type ReactNode } from 'react';
import ErrorBoundary from '../ui/ErrorBoundary';
import MarkdownCodeBlock from './MarkdownCodeBlock';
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

export function VisualPlaceholder({ lang }: { lang: string }) {
  return (
    <div
      role="status"
      className="w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
    >
      <p className="border-b border-[var(--border-subtle)] px-4 py-2.5 text-sm text-[var(--text-muted)]">
        Generando {VISUAL_LABELS[lang]}…
      </p>
      <div className="flex h-[188px] items-end gap-2 px-4 pb-4 pt-3.5 motion-safe:animate-pulse" aria-hidden="true">
        {[45, 70, 55, 85, 40, 65].map((height, i) => (
          <span
            key={i}
            className="flex-1 rounded-t-sm bg-[color:color-mix(in_srgb,var(--text-primary)_7%,transparent)]"
            style={{ height: `${height}%` }}
          />
        ))}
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
