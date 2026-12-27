import { Pencil, Trash2 } from 'lucide-react';
import { WithHoverTooltip } from '@/components/ui/HoverTooltip';
import Button from '@/components/ui/Button';
import type { Tarea, BoardColumn, TeamMember } from '../../types';

export interface ScheduleProps {
  tareas: Tarea[];
  columns?: BoardColumn[];
  onDatesChange?: (id: string, startDate: string | null, dueDate: string | null) => void;
  onAddTask?: () => void;
  onAddTaskOnDate?: (dueDate: string) => void;
  onEditTask?: (tarea: Tarea) => void;
}

export type TaskStatusProps = { status: Tarea['status']; color: string; isDone?: boolean };

export interface TaskListProps {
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

export type TaskRowData = Pick<TaskListProps,
  'members' | 'selectedIds' | 'onToggleSelect' | 'onStatusChange' | 'onEdit' | 'onDelete'
> & { columns: BoardColumn[]; selectable: boolean };

export interface TaskRowProps extends TaskRowData {
  variant: 'grid' | 'table';
  tarea: Tarea;
}

export function TaskSelectCheckbox({
  tarea,
  selected,
  onToggle,
}: {
  tarea: Tarea;
  selected: boolean;
  onToggle?: (id: string) => void;
}) {
  return (
    <input
      type="checkbox"
      checked={selected}
      onChange={() => onToggle?.(tarea.id)}
      aria-label={`Seleccionar ${tarea.title}`}
      className="h-3.5 w-3.5 rounded-sm border-[var(--border-subtle)] accent-[var(--accent-primary)]"
    />
  );
}

export function TaskRowActions({
  tarea,
  onEdit,
  onDelete,
  small = false,
}: {
  tarea: Tarea;
  onEdit?: (tarea: Tarea) => void;
  onDelete: (id: string) => void;
  small?: boolean;
}) {
  const iconClass = small ? 'h-3.5 w-3.5' : 'h-4 w-4';
  const hoverBg = small ? 'hover:bg-[var(--bg-input)]' : 'hover:bg-[var(--bg-elevated)]';
  const motion = small ? '' : ' transition-colors';
  return (
    <>
      {onEdit && (
        <WithHoverTooltip label="Editar" placement="bottom">
          <Button variant="none" size="none"
            onClick={() => onEdit(tarea)}
            className={`rounded-md p-1.5 text-[var(--text-muted)]${motion} ${hoverBg} hover:text-[var(--text-primary)]`}
            aria-label={`Editar ${tarea.title}`}
          >
            <Pencil className={iconClass} />
          </Button>
        </WithHoverTooltip>
      )}
      <WithHoverTooltip label="Eliminar" placement="bottom">
        <Button variant="none" size="none"
          onClick={() => onDelete(tarea.id)}
          className={`rounded-md p-1.5 text-[var(--text-muted)]${motion} ${hoverBg} hover:text-[var(--accent-red)]`}
          aria-label={`Eliminar ${tarea.title}`}
        >
          <Trash2 className={iconClass} />
        </Button>
      </WithHoverTooltip>
    </>
  );
}
