import { AlertCircle, CalendarClock, CalendarOff } from 'lucide-react';

interface ViewStatsBarProps {
  scheduled: number;
  unscheduled: number;
  overdue: number;
}

export default function ViewStatsBar({ scheduled, unscheduled, overdue }: ViewStatsBarProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 py-1 text-xs text-[var(--text-secondary)]">
        <CalendarClock className="h-3 w-3 text-[var(--accent-text)]" />
        <span className="font-medium text-[var(--text-primary)]">{scheduled}</span>
        programadas
      </span>
      {unscheduled > 0 && (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 py-1 text-xs text-[var(--text-muted)]">
          <CalendarOff className="h-3 w-3" />
          <span className="font-medium text-[var(--text-secondary)]">{unscheduled}</span>
          sin fecha
        </span>
      )}
      {overdue > 0 && (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[color:color-mix(in_srgb,var(--accent-red)_25%,transparent)] bg-[color:color-mix(in_srgb,var(--accent-red)_8%,transparent)] px-2.5 py-1 text-xs text-[var(--accent-red)]">
          <AlertCircle className="h-3 w-3" />
          <span className="font-medium">{overdue}</span>
          atrasadas
        </span>
      )}
    </div>
  );
}