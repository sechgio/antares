import type { BoardColumn, VistaType } from '../types';
import BoardView from './views/BoardView';
import GanttView from './views/GanttView';
import ListView from './views/ListView';
import TableView from './views/TableView';
import { ESPACIOS_VIRTUALIZE_THRESHOLD } from './views/virtualizeConfig';

const bar = 'rounded bg-[var(--bg-elevated)]';
const line = `${bar} h-[1lh]`;

function TaskRows({ count, table, columns }: { count: number; table: boolean; columns: BoardColumn[] }) {
  const cell = table ? 'px-3 py-2.5' : 'px-4 py-3';
  const status = (index: number) => (
    <td className={cell}>
      <div className={`${bar} inline-flex whitespace-nowrap rounded-full border border-transparent px-[25px] py-1 text-xs font-medium text-transparent`}>
        {columns.length ? columns[index % columns.length].name : '\u00a0'}
      </div>
    </td>
  );
  return Array.from({ length: Math.min(count, ESPACIOS_VIRTUALIZE_THRESHOLD) }, (_, i) => (
    <tr key={i} className="animate-pulse border-b border-[var(--border-subtle)]">
      <td className={table ? 'px-2 py-2.5' : 'px-3 py-3'}><div className={`${bar} mx-auto size-3.5`} /></td>
      {table && (
        <>
          <td className="px-2 py-2.5"><div className={`${line} mx-auto w-[1ch] text-sm tabular-nums font-medium`} /></td>
          <td className="px-2 py-2.5"><div className={`${bar} size-5 rounded-full`} /></td>
        </>
      )}
      <td className={cell}>
        <div className="inline-block w-[8.15em]">
          <div className={line} />
          <div className={`${line} mt-0.5 w-3/4 ${table ? 'text-xs' : 'text-sm'}`} />
        </div>
      </td>
      {!table && status(i)}
      <td className={cell}><div className={`${line} w-14`} /></td>
      {table && status(i)}
      <td className={cell}><div className={`${line} w-20 ${table ? 'text-sm' : ''}`} /></td>
      {table && <td className={cell}><div className={`${line} w-16 text-sm`} /></td>}
      <td className={cell}><div className={`${bar} ml-auto ${table ? 'h-[26px] w-[54px]' : 'h-7 w-[58px]'}`} /></td>
    </tr>
  ));
}

function BoardCards({ count, urgent }: { count: number; urgent: boolean }) {
  return Array.from({ length: Math.min(count, ESPACIOS_VIRTUALIZE_THRESHOLD) }, (_, i) => (
    <div key={i} className="shrink-0 animate-pulse rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3">
      <div className="ml-[26px]">
        <div className="h-[1lh] rounded bg-[var(--bg-input)] text-base leading-snug" />
        <div className="mt-1 h-[1lh] rounded bg-[var(--bg-input)] text-xs leading-relaxed" />
        <div className="mt-0.5 h-[1lh] rounded bg-[var(--bg-input)] text-xs" />
      </div>
      <div className="mt-2 w-28 rounded-full border border-transparent bg-[var(--bg-input)] py-1 text-xs"><div className="h-[1lh]" /></div>
      <div className="mt-2.5 flex flex-col gap-1.5">
        <div className="size-5 rounded-full bg-[var(--bg-input)]" />
        <div className="h-3 w-24 rounded bg-[var(--bg-input)]" />
        {urgent && <div className="h-3 w-16 rounded bg-[var(--bg-input)]" />}
      </div>
    </div>
  ));
}

function CalendarSkeleton() {
  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-elevated)]">
      <div className="flex min-h-0 flex-1 flex-col px-1 pb-1 pt-0.5 sm:px-2 sm:pb-2">
        <div className="mb-[0.35rem] flex flex-wrap items-center justify-between gap-2 px-1 pb-[0.2rem] pt-[0.3rem]">
          <div className="h-[1.9rem] w-64 rounded bg-[var(--bg-input)]" />
          <div className="h-[1.33rem] w-36 rounded bg-[var(--bg-input)]" />
          <div />
        </div>
        <div className="grid h-[1.92rem] shrink-0 grid-cols-7">
          {Array.from({ length: 7 }, (_, i) => <div key={i} className="m-2 rounded bg-[var(--bg-input)]" />)}
        </div>
        <div className="grid min-h-0 flex-1 animate-pulse grid-cols-7 grid-rows-6 border-l border-t border-[var(--border-subtle)]">
          {Array.from({ length: 42 }, (_, i) => (
            <div key={i} className="border-b border-r border-[var(--border-subtle)] p-1">
              <div className="ml-auto size-5 rounded bg-[var(--bg-input)]" />
            </div>
          ))}
        </div>
      </div>
      <div className="hidden shrink-0 border-t border-[var(--border-subtle)] px-3 py-1.5 text-xs sm:block">
        <div className="ml-auto h-[1lh] w-24 rounded bg-[var(--bg-input)]" />
      </div>
    </div>
  );
}

interface Props {
  view: VistaType;
  columns: BoardColumn[];
  showClosed?: boolean;
  counts?: Record<string, number>;
}

const noop = () => {};

function LoadingView({ view, columns, showClosed = false, counts }: Props) {
  if (view === 'calendar') return <CalendarSkeleton />;
  if (view === 'gantt') return <GanttView loading tareas={[]} columns={columns} onDatesChange={noop} />;
  if (view === 'board') {
    return (
      <BoardView
        tareas={[]}
        members={[]}
        columns={columns}
        showClosed={showClosed}
        onStatusChange={noop}
        onAddTask={noop}
        onAddColumn={async () => {}}
        onRenameColumn={async () => {}}
        onDeleteColumn={async () => {}}
        loadingCards={(status) => <BoardCards count={counts ? counts[status] ?? 0 : 2} urgent={status === 'urgent'} />}
      />
    );
  }
  const count = counts ? Object.values(counts).reduce((sum, n) => sum + n, 0) : 8;
  const View = view === 'table' ? TableView : ListView;
  return (
    <View
      tareas={[]}
      members={[]}
      loadingRows={<TaskRows columns={columns} count={count} table={view === 'table'} />}
      onToggleSelect={noop}
      onComplete={noop}
      onStatusChange={noop}
      onDelete={noop}
      onAddTask={noop}
    />
  );
}

export default function TareasLoadingSkeleton(props: Props) {
  return (
    <div className="loading-reveal h-full min-h-0" aria-busy="true" aria-label="Cargando tareas">
      <div className="h-full" inert><LoadingView {...props} /></div>
    </div>
  );
}
