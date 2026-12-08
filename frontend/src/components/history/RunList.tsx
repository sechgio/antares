import React, { useMemo } from 'react';
import { useTranslation } from '../../i18n';
import {
  getRunType,
  safeJsonParse,
  type HistoryRunRow,
} from './runTypes';
import Button from '@/components/ui/Button';

export type HistoryRun = HistoryRunRow;

interface RunListProps {
  runs: HistoryRun[];
  selected: HistoryRun | null;
  onSelect: (run: HistoryRun) => void;
  selectedIds?: Set<number>;
  onToggleSelect?: (id: number) => void;
}

interface RunListItemProps {
  run: HistoryRun;
  isSelected: boolean;
  isChecked: boolean;
  showCheckboxes: boolean;
  onSelect: (run: HistoryRun) => void;
  onToggleSelect?: (id: number) => void;
}

const MemoizedRunListItem = React.memo(function RunListItem({
  run,
  isSelected,
  isChecked,
  showCheckboxes,
  onSelect,
  onToggleSelect,
}: RunListItemProps) {
  const { t } = useTranslation();
  const {
    fileCount,
    hasErrors,
    allErrors,
    total,
    successRate,
    meta,
    summary,
    formattedDate,
    formattedTime,
  } = useMemo(() => {
    const files = safeJsonParse<string[]>(run.files_json, []);
    const options = safeJsonParse<Record<string, unknown>>(run.options_json, {});
    const tot = run.ok_count + run.err_count;
    const rate = tot > 0 ? Math.round((run.ok_count / tot) * 100) : 100;
    const m = getRunType(run.run_type || 'conversion');
    const s = m.listSummary?.(run, files, options, t);
    const d = new Date(run.timestamp);
    return {
      fileCount: files.length,
      hasErrors: run.err_count > 0,
      allErrors: run.ok_count === 0 && run.err_count > 0,
      total: tot,
      successRate: rate,
      meta: m,
      summary: s,
      formattedDate: d.toLocaleDateString(),
      formattedTime: d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };
  }, [run, t]);

  return (
    <div
      className={`flex w-full gap-2.5 rounded-lg px-3 py-2.5 text-left text-base transition-colors ${
        isSelected ? 'bg-[var(--bg-elevated)]' : 'hover:bg-[var(--bg-elevated)]'
      }`}
    >
      {showCheckboxes && (
        <input
          type="checkbox"
          checked={isChecked}
          onChange={() => onToggleSelect?.(run.id)}
          onClick={(e) => e.stopPropagation()}
          aria-label={t('history.selection.toggle', { id: run.id })}
          className="mt-1 h-3.5 w-3.5 accent-[var(--accent-primary)]"
        />
      )}
      <Button variant="none" size="none"
        onClick={() => onSelect(run)}
        className="flex-1 min-w-0 text-left"
      >
        <div className="mb-1 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="shrink-0 text-xs tabular-nums text-[var(--text-muted)]">
              #{run.id}
            </span>
            <span className="truncate text-sm font-medium text-[var(--text-primary)]">
              {formattedDate}{' '}
              <span className="text-[var(--text-muted)] font-normal">{formattedTime}</span>
            </span>
          </div>
          <span
            className={`inline-flex h-5 shrink-0 items-center rounded-full px-1.5 text-2xs font-semibold ${
              allErrors
                ? 'bg-[color:color-mix(in_srgb,var(--accent-red)_15%,transparent)] text-[var(--accent-red)]'
                : hasErrors
                  ? 'bg-[color:color-mix(in_srgb,var(--accent-yellow)_15%,transparent)] text-[var(--accent-yellow)]'
                  : 'bg-[color:color-mix(in_srgb,var(--accent-green)_15%,transparent)] text-[var(--accent-green)]'
            }`}
            title={`${successRate}% éxito`}
          >
            {run.ok_count}/{total}
          </span>
        </div>
        <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)] flex-wrap">
          <span className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-2xs font-semibold ${meta.badgeClass}`}>
            {t(meta.labelKey)}
          </span>
          {summary?.parts.map((part, index) => (
            <span key={`${run.id}-summary-${index}`} className="truncate">
              {index > 0 ? <span className="text-[var(--text-muted)] mx-0.5">·</span> : null}
              {part}
            </span>
          ))}
          {!summary && fileCount > 0 && (
            <span>{t('history.list.files', { count: fileCount })}</span>
          )}
        </div>
      </Button>
    </div>
  );
});

export default function RunList({ runs, selected, onSelect, selectedIds, onToggleSelect }: RunListProps) {
  const { t } = useTranslation();
  const showCheckboxes = Boolean(selectedIds && onToggleSelect);

  if (runs.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-center p-8">
        <p className="text-sm text-[var(--text-secondary)]">{t('history.noRuns')}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-0.5 p-1.5">
      {runs.map((run) => (
        <MemoizedRunListItem
          key={run.id}
          run={run}
          isSelected={selected?.id === run.id}
          isChecked={selectedIds?.has(run.id) ?? false}
          showCheckboxes={showCheckboxes}
          onSelect={onSelect}
          onToggleSelect={onToggleSelect}
        />
      ))}
    </div>
  );
}
