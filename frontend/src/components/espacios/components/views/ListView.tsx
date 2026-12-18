import { ListTodo } from 'lucide-react';
import React, { useMemo } from 'react';
import { List } from 'react-window';
import EmptyState, { isEmptyAfterLoad } from '../EmptyState';
import type { BoardColumn, Tarea, TeamMember } from '../../types';
import { isOverdue } from '../../utils/filters';
import ListTaskRowContent from './ListTaskRowContent';
import SelectAllCheckbox from './SelectAllCheckbox';
import { useViewportHeight } from './useViewportHeight';
import { ESPACIOS_VIRTUALIZE_THRESHOLD, LIST_ROW_HEIGHT } from './virtualizeConfig';

interface ListViewProps {
  loadingRows?: React.ReactNode;
  tareas: Tarea[];
  members: TeamMember[];
  columns?: BoardColumn[];
  selectedIds?: Set<string>;
  onToggleSelect?: (id: string) => void;
  onToggleSelectAll?: () => void;
  onStatusChange: (id: string, status: Tarea['status']) => void;
  onEdit?: (tarea: Tarea) => void;
  onDelete: (id: string) => void;
  onAddTask?: () => void;
}

const ROW_GRID =
  'grid grid-cols-[auto_minmax(180px,2fr)_140px_140px_120px_88px] items-center gap-2 min-w-[720px]';

type RowData = {
  tareas: Tarea[];
  members: TeamMember[];
  columns: BoardColumn[];
  selectedIds?: Set<string>;
  selectable: boolean;
  onToggleSelect?: (id: string) => void;
  onStatusChange: (id: string, status: Tarea['status']) => void;
  onEdit?: (tarea: Tarea) => void;
  onDelete: (id: string) => void;
};

type RowComponentProps = {
  ariaAttributes: { 'aria-posinset': number; 'aria-setsize': number; role: 'listitem' };
  index: number;
  style: React.CSSProperties;
} & RowData;

const ListVirtualRow = React.memo(function ListVirtualRow({
  ariaAttributes,
  index,
  style,
  tareas,
  members,
  columns,
  selectedIds,
  selectable,
  onToggleSelect,
  onStatusChange,
  onEdit,
  onDelete,
}: RowComponentProps) {
  const tarea = tareas[index];
  if (!tarea) return <div style={style} />;
  const overdue = isOverdue(tarea, columns);
  const selected = selectedIds?.has(tarea.id) ?? false;

  return (
    <div
      style={style}
      {...ariaAttributes}
      className={`${ROW_GRID} border-b border-[var(--border-subtle)] px-3 transition-colors hover:bg-[color:color-mix(in_srgb,var(--bg-elevated)_50%,transparent)] ${
        overdue ? 'bg-[var(--accent-red)]/[0.03]' : ''
      } ${selected ? 'bg-[var(--accent-primary)]/[0.06]' : ''}`}
      data-virtual-row
    >
      <ListTaskRowContent
        variant="grid"
        tarea={tarea}
        members={members}
        columns={columns}
        selectedIds={selectedIds}
        selectable={selectable}
        onToggleSelect={onToggleSelect}
        onStatusChange={onStatusChange}
        onEdit={onEdit}
        onDelete={onDelete}
      />
    </div>
  );
});

function ListRowTable({
  loadingRows,
  tareas,
  members,
  columns,
  selectedIds,
  selectable,
  allSelected,
  someSelected,
  onToggleSelect,
  onToggleSelectAll,
  onStatusChange,
  onEdit,
  onDelete,
}: {
  loadingRows?: React.ReactNode;
  tareas: Tarea[];
  members: TeamMember[];
  columns: BoardColumn[];
  selectedIds?: Set<string>;
  selectable: boolean;
  allSelected: boolean;
  someSelected: boolean;
  onToggleSelect?: (id: string) => void;
  onToggleSelectAll?: () => void;
  onStatusChange: (id: string, status: Tarea['status']) => void;
  onEdit?: (tarea: Tarea) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <div className="overflow-x-auto px-2">
      <table className="w-full min-w-[720px] text-left text-base">
        <thead>
          <tr className="border-b border-[var(--border-subtle)] text-2xs uppercase tracking-eyebrow text-[var(--text-muted)] font-semibold">
            {selectable && (
              <th className="w-10 px-3 py-3">
                <SelectAllCheckbox
                  allSelected={allSelected}
                  someSelected={someSelected}
                  onToggleSelectAll={onToggleSelectAll}
                />
              </th>
            )}
            <th className="px-4 py-3 font-medium">Tarea</th>
            <th className="px-4 py-3 font-medium">Estado</th>
            <th className="px-4 py-3 font-medium">Asignado</th>
            <th className="px-4 py-3 font-medium">Vencimiento</th>
            <th className="w-10 px-4 py-3 font-medium" />
          </tr>
        </thead>
        <tbody>
          {loadingRows}
          {tareas.map((tarea) => {
            const overdue = isOverdue(tarea, columns);
            const selected = selectedIds?.has(tarea.id) ?? false;
            return (
              <tr
                key={tarea.id}
                className={`border-b border-[var(--border-subtle)] transition-colors hover:bg-[color:color-mix(in_srgb,var(--bg-elevated)_50%,transparent)] ${
                  overdue ? 'bg-[var(--accent-red)]/[0.03]' : ''
                } ${selected ? 'bg-[var(--accent-primary)]/[0.06]' : ''}`}
              >
                <ListTaskRowContent
                  variant="table"
                  tarea={tarea}
                  members={members}
                  columns={columns}
                  selectedIds={selectedIds}
                  selectable={selectable}
                  onToggleSelect={onToggleSelect}
                  onStatusChange={onStatusChange}
                  onEdit={onEdit}
                  onDelete={onDelete}
                />
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function ListView({
  loadingRows,
  tareas,
  members,
  columns = [],
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
  onStatusChange,
  onEdit,
  onDelete,
  onAddTask,
}: ListViewProps) {
  const useVirtual = tareas.length >= ESPACIOS_VIRTUALIZE_THRESHOLD;
  const { containerRef, height: listHeight } = useViewportHeight(useVirtual);

  const selectable = Boolean(onToggleSelect);
  const allSelected = selectable && tareas.length > 0 && tareas.every((t) => selectedIds?.has(t.id));
  const someSelected = selectable && tareas.some((t) => selectedIds?.has(t.id));

  const rowProps = useMemo<RowData>(
    () => ({
      tareas,
      members,
      columns,
      selectedIds,
      selectable,
      onToggleSelect,
      onStatusChange,
      onEdit,
      onDelete,
    }),
    [tareas, members, columns, selectedIds, selectable, onToggleSelect, onStatusChange, onEdit, onDelete],
  );

  if (isEmptyAfterLoad(tareas.length, Boolean(loadingRows))) {
    return (
      <EmptyState
        icon={ListTodo}
        title="Sin tareas"
        description="Crea tareas para organizar el trabajo de tu proyecto. Puedes asignarlas, fecharlas y cambiar su estado."
        actionLabel={onAddTask ? 'Nueva tarea' : undefined}
        onAction={onAddTask}
      />
    );
  }

  if (!useVirtual) {
    return (
      <ListRowTable
        loadingRows={loadingRows}
        tareas={tareas}
        members={members}
        columns={columns}
        selectedIds={selectedIds}
        selectable={selectable}
        allSelected={allSelected}
        someSelected={someSelected}
        onToggleSelect={onToggleSelect}
        onToggleSelectAll={onToggleSelectAll}
        onStatusChange={onStatusChange}
        onEdit={onEdit}
        onDelete={onDelete}
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col px-2" data-virtualized-list>
      <div className={`${ROW_GRID} shrink-0 border-b border-[var(--border-subtle)] px-3 py-3 text-2xs uppercase tracking-eyebrow text-[var(--text-muted)] font-semibold`}>
        {selectable ? (
          <div className="px-1">
            <SelectAllCheckbox
              allSelected={allSelected}
              someSelected={someSelected}
              onToggleSelectAll={onToggleSelectAll}
            />
          </div>
        ) : (
          <span />
        )}
        <span className="font-medium">Tarea</span>
        <span className="font-medium">Estado</span>
        <span className="font-medium">Asignado</span>
        <span className="font-medium">Vencimiento</span>
        <span />
      </div>
      <div ref={containerRef} className="min-h-0 flex-1 overflow-x-auto">
        {listHeight > 0 && (
          <List
            rowCount={tareas.length}
            rowHeight={LIST_ROW_HEIGHT}
            defaultHeight={listHeight}
            overscanCount={8}
            rowComponent={ListVirtualRow as (props: RowComponentProps) => React.ReactElement | null}
            rowProps={rowProps}
            style={{ height: listHeight, width: '100%' }}
            role="list"
            aria-label="Tareas"
          />
        )}
      </div>
    </div>
  );
}
