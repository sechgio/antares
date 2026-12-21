import { useEffect, useState, useMemo, useRef, useCallback, type ComponentProps } from 'react';

import { useTranslation } from '../../i18n';

import { Download, FileText, Search, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { WithHoverTooltip } from '@/components/ui/HoverTooltip';

import { api } from '../../api';
import { downloadBase64Blob } from '../../utils/pdfAssets';

import { useToast } from '../../hooks/useToast';

import { useDialog } from '../../hooks/useDialog';

import RunList, { HistoryRun } from './RunList';

import RunDetail from './RunDetail';

import { dispatchHistoryReexecute } from './historyEvents';

import { getTypeFilters, type RunTypeId } from './runTypes';
import { HISTORY_PAGE_SIZE, useHistorySearch } from './useHistorySearch';
import Button from '@/components/ui/Button';




export default function HistoryView() {

  const { t } = useTranslation();

  const { addToast } = useToast();

  const { confirm } = useDialog();

  const [runs, setRuns] = useState<HistoryRun[]>([]);

  const [selected, setSelected] = useState<HistoryRun | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchRevision, setSearchRevision] = useState(0);

  const [activeType, setActiveType] = useState<RunTypeId | 'all'>('all');

  const [loadingRuns, setLoadingRuns] = useState(false);

  const [hasMoreRuns, setHasMoreRuns] = useState(false);

  const [loadedOnce, setLoadedOnce] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const runsRef = useRef<HistoryRun[]>([]);
  runsRef.current = runs;

  const reqId = useRef(0);

  const typeFilters = useMemo(() => getTypeFilters(t), [t]);
  const search = useHistorySearch(searchQuery.trim(), activeType, searchRevision, t);
  const filteredRuns = search?.rows ?? runs;



  const loadPage = useCallback(async (reset: boolean) => {
    const id = ++reqId.current;
    setLoadingRuns(true);
    try {
      const currentRuns = runsRef.current;
      const offset = reset ? 0 : currentRuns.length;
      const params: { limit: number; offset: number; run_type?: string } = {
        limit: HISTORY_PAGE_SIZE + 1,
        offset,
      };
      if (activeType !== 'all') params.run_type = activeType;

      const r = await api.historyList(params);
      if (id !== reqId.current) return;

      const rawRuns = (r?.runs as HistoryRun[]) || [];
      const page = rawRuns.slice(0, HISTORY_PAGE_SIZE);

      setHasMoreRuns(rawRuns.length > HISTORY_PAGE_SIZE);
      const nextRuns = reset ? page : [...runsRef.current, ...page];
      setRuns(nextRuns);
      if (selected && !nextRuns.some((run) => run.id === selected.id)) setSelected(null);
    } catch {
      if (id === reqId.current) addToast({ message: t('history.errors.load', { defaultValue: 'Error al cargar el historial' }), type: 'error' });
    } finally {
      if (id === reqId.current) {
        setLoadingRuns(false);
        setLoadedOnce(true);
      }
    }
  }, [activeType, selected, t, addToast]);



  const refresh = useCallback(() => {
    setSearchRevision((value) => value + 1);
    void loadPage(true);

  }, [loadPage]);



  useEffect(() => {

    setSelectedIds(new Set());

    void loadPage(true);
  }, [activeType]);



  const reexecute = (run: HistoryRun) => {

    dispatchHistoryReexecute(run);

    addToast({ message: t('history.toasts.reexecute'), type: 'success' });

  };



  const toggleSelected = useCallback((id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);



  const del = async (id: number) => {

    const ok = await confirm({

      title: t('history.confirmDelete.title'),

      description: t('history.confirmDelete.description'),

      type: 'destructive',

      confirmLabel: t('history.delete'),

    });

    if (!ok) return;

    try {

      await api.historyDelete(id);

      await refresh();

      if (selected?.id === id) setSelected(null);

      addToast({ message: t('history.toasts.deleted'), type: 'success' });

    } catch {

      addToast({ message: t('history.errors.delete'), type: 'error' });

    }

  };



  const delMany = async () => {

    if (selectedIds.size === 0) return;

    const ok = await confirm({

      title: t('history.confirmDeleteMany.title', { count: selectedIds.size }),

      description: t('history.confirmDeleteMany.description', { count: selectedIds.size }),

      type: 'destructive',

      confirmLabel: t('history.delete'),

    });

    if (!ok) return;

    try {

      const ids = Array.from(selectedIds);

      await api.historyDeleteMany(ids);

      await refresh();

      setSelectedIds(new Set());

      addToast({ message: t('history.toasts.deletedMany', { count: ids.length }), type: 'success' });

    } catch {

      addToast({ message: t('history.errors.delete'), type: 'error' });

    }

  };

  const handleExportCsv = async (idsToExport?: number[]) => {
    if (exporting) return;
    setExporting(true);
    try {
      const params = idsToExport && idsToExport.length > 0
        ? { ids: idsToExport }
        : { run_type: activeType !== 'all' ? activeType : undefined };
      const res = await api.historyExport(params);
      if (!res.csv) {
        addToast({ message: t('history.errors.export'), type: 'error' });
        return;
      }
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
      const filename = `historial_antares_${timestamp}.csv`;
      downloadBase64Blob(res.csv, filename, 'text/csv;charset=utf-8;');
      addToast({ message: t('history.toasts.exported', { count: res.count }), type: 'success' });
    } catch {
      addToast({ message: t('history.errors.export'), type: 'error' });
    } finally {
      setExporting(false);
    }
  };

  const hasActiveFilters = activeType !== 'all';
  const retrySearch = () => setSearchRevision((value) => value + 1);
  const loadMore = () => void loadPage(false);



  const toolbarButton = 'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40';

  return (
    <div className="flex h-full w-full flex-col px-3 pb-6 sm:px-6 text-[var(--text-primary)]">
      <div className="flex shrink-0 items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label={t('history.search.placeholder')}
            placeholder={t('history.search.placeholder')}
            className="h-8 w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
          />
        </div>

        <WithHoverTooltip label="Filtros" placement="bottom">
          <Button variant="none" size="none"
            onClick={() => setFiltersOpen((v) => !v)}
            aria-expanded={filtersOpen}
            aria-label="Filtros"
            className={`${toolbarButton} ${
              filtersOpen || hasActiveFilters
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
            }`}
          >
            <SlidersHorizontal size={14} />
            <span className="hidden sm:inline">Filtros</span>
            {hasActiveFilters && (
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)]" aria-hidden="true" />
            )}
          </Button>
        </WithHoverTooltip>

        <WithHoverTooltip label={t('history.actions.exportCsv')} placement="bottom">
          <Button variant="none" size="none"
            onClick={() => void handleExportCsv()}
            disabled={exporting || filteredRuns.length === 0}
            aria-label={t('history.actions.exportCsv')}
            className={`${toolbarButton} text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]`}
          >
            <Download size={14} />
            <span className="hidden sm:inline">{exporting ? t('history.exporting') : t('history.actions.exportCsv')}</span>
          </Button>
        </WithHoverTooltip>
      </div>

      {filtersOpen && (
        <div
          role="group"
          aria-label="Tipo de ejecución"
          className="mt-2 flex shrink-0 gap-1 overflow-x-auto animate-fade-in [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {typeFilters.map((filter) => (
            <Button variant="none" size="none"
              key={filter.value}
              onClick={() => setActiveType(filter.value)}
              aria-pressed={activeType === filter.value}
              className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                activeType === filter.value
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {filter.label}
            </Button>
          ))}
        </div>
      )}

      {selectedIds.size > 0 && (
        <div
          data-testid="history-bulk-bar"
          className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl sm:flex-nowrap sm:gap-3 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-sm"
        >
          <span className="font-medium text-[var(--text-primary)]">
            {t('history.selection.count', { count: selectedIds.size })}
          </span>
          <div className="flex items-center gap-1">
            <Button variant="none" size="none"
              onClick={() => void handleExportCsv(Array.from(selectedIds))}
              disabled={exporting}
              className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-40"
            >
              <Download size={12} />
              {exporting ? t('history.exporting') : t('history.actions.exportCsv')}
            </Button>
            <Button variant="none" size="none"
              onClick={() => void delMany()}
              className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-[var(--accent-red)] transition-colors hover:bg-[color:color-mix(in_srgb,var(--accent-red)_10%,transparent)]"
            >
              <Trash2 size={12} />
              {t('history.actions.deleteSelected', { count: selectedIds.size })}
            </Button>
            <Button variant="none" size="none"
              onClick={clearSelection}
              className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            >
              <X size={12} />
              {t('history.actions.clearSelection')}
            </Button>
          </div>
        </div>
      )}

      <div className="mt-3 flex min-h-0 flex-1 gap-4">
        <HistoryRunsPane
          runs={runs}
          selected={selected}
          onSelect={setSelected}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelected}
          search={search}
          retrySearch={retrySearch}
          loadedOnce={loadedOnce}
          hasMoreRuns={hasMoreRuns}
          loadingRuns={loadingRuns}
          loadMore={loadMore}
        />

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto custom-scrollbar">
          {selected ? (
            <RunDetail
              run={selected}
              onReexecute={() => reexecute(selected)}
              onDelete={() => del(selected.id)}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-subtle)] px-6 text-center animate-fade-in">
              <FileText size={22} strokeWidth={1.5} className="mb-2 text-[var(--text-muted)]" />
              <p className="text-sm text-[var(--text-secondary)]">{t('history.empty')}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}



interface HistoryRunsPaneProps extends ComponentProps<typeof RunList> {
  search: ReturnType<typeof useHistorySearch>;
  retrySearch: () => void;
  loadedOnce: boolean;
  hasMoreRuns: boolean;
  loadingRuns: boolean;
  loadMore: () => void;
}

function HistoryRunsPane({ search, retrySearch, loadedOnce, hasMoreRuns, loadingRuns, loadMore, ...listProps }: HistoryRunsPaneProps) {
  const { t } = useTranslation();
  return (
    <div className="flex w-[300px] shrink-0 flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      {search?.phase === 'partial' && (
        <div role="alert" className="border-b border-[var(--border-subtle)] p-2 text-xs text-[var(--accent-red)]">
          {t('history.search.partial')}
          <Button variant="none" size="none" className="ml-2 underline" onClick={retrySearch}>
            {t('history.search.retry')}
          </Button>
        </div>
      )}
      {search?.phase === 'searching' && (
        <p role="status" className="px-3 py-2 text-xs text-[var(--text-muted)]">{t('history.search.scanning')}</p>
      )}
      <div key={search ? `${search.key}:${search.page}` : "all"} className="min-h-0 flex-1 overflow-y-auto custom-scrollbar">
        {search ? (
          search.rows.length ? (
            <RunList {...listProps} runs={search.rows} />
          ) : search.phase === 'done' ? (
            <p className="p-8 text-center text-sm text-[var(--text-secondary)]">{t('history.search.noMatches')}</p>
          ) : null
        ) : loadedOnce || listProps.runs.length > 0 ? (
          <RunList {...listProps} />
        ) : (
          <p className="loading-reveal flex h-full items-center justify-center p-8 text-xs text-[var(--text-muted)]">
            {t('history.loadingRuns')}
          </p>
        )}
      </div>
      {search && search.total > HISTORY_PAGE_SIZE && (
        <div className="flex shrink-0 items-center justify-between gap-1 border-t border-[var(--border-subtle)] p-1.5 text-xs">
          <Button variant="none" size="none" className="px-1 underline disabled:opacity-50" disabled={search.page === 0} onClick={() => search.goToPage(search.page - 1)}>
            {t('history.search.previous')}
          </Button>
          <span>{t('history.search.page', { page: search.page + 1, total: Math.ceil(search.total / HISTORY_PAGE_SIZE) })}</span>
          <Button variant="none" size="none" className="px-1 underline disabled:opacity-50" disabled={(search.page + 1) * HISTORY_PAGE_SIZE >= search.total} onClick={() => search.goToPage(search.page + 1)}>
            {t('history.search.next')}
          </Button>
        </div>
      )}
      {!search && hasMoreRuns && (
        <div className="flex shrink-0 items-center justify-center border-t border-[var(--border-subtle)] p-1.5">
          <Button variant="none" size="none"
            onClick={loadMore}
            disabled={loadingRuns}
            className="h-7 w-full rounded-lg text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loadingRuns ? t('history.loading') : t('history.loadMore')}
          </Button>
        </div>
      )}
    </div>
  );
}
