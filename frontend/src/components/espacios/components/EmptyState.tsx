import type { LucideIcon } from 'lucide-react';
import Button from '../../ui/Button';

export function isEmptyAfterLoad(count: number, loading?: boolean) {
  return !loading && count === 0;
}

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}

export default function EmptyState({ icon: Icon, title, description, actionLabel, onAction }: EmptyStateProps) {
  return (
    <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-5 px-6 py-12 text-center">
      <div className="relative">
        <div className="absolute inset-0 scale-150 rounded-full bg-[color:color-mix(in_srgb,var(--accent-primary)_6%,transparent)] blur-xl" />
        <div className="relative flex h-16 w-16 items-center justify-center rounded-2xl border border-[var(--border-medium)] bg-[var(--bg-elevated)] shadow-md">
          <Icon className="h-8 w-8 text-[var(--accent-primary-hover)]" strokeWidth={1.5} />
        </div>
      </div>

      <div className="max-w-sm space-y-2">
        <h3 className="text-md font-semibold text-[var(--text-primary)]">{title}</h3>
        <p className="text-base leading-relaxed text-[var(--text-muted)]">{description}</p>
      </div>

      {actionLabel && onAction && (
        <Button type="button" onClick={onAction} className="gap-2">
          {actionLabel}
        </Button>
      )}
    </div>
  );
}