import { memo } from 'react';
import { AlertCircle, Radio, WifiOff, type LucideIcon } from 'lucide-react';
import { WithHoverTooltip } from '@/components/ui/HoverTooltip';
import type { CanvasCollaborator, CanvasRealtimeStatus } from '../sync/canvasRealtime';

type CanvasPresenceBadgeProps = {
  collaborators: CanvasCollaborator[];
  status: CanvasRealtimeStatus;
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const last = parts[parts.length - 1];
  return (parts.length > 1 ? `${parts[0]?.[0] ?? ''}${last?.[0] ?? ''}` : parts[0]?.slice(0, 2) ?? '?').toUpperCase();
}

const STATUS_PRESENTATION: Record<CanvasRealtimeStatus, {
  label: string;
  Icon: LucideIcon;
  iconClass: string;
  compactLabel: string;
}> = {
  idle: { label: 'Canvas sin conexión', Icon: WifiOff, iconClass: 'text-accent-yellow', compactLabel: 'Sin conexión' },
  live: { label: 'Canvas en vivo', Icon: Radio, iconClass: 'text-accent-green', compactLabel: 'En vivo' },
  connecting: {
    label: 'Conectando colaboración en vivo',
    Icon: Radio,
    iconClass: 'text-accent-green animate-pulse',
    compactLabel: 'Sin conexión',
  },
  error: { label: 'Error de colaboración, reintentando', Icon: AlertCircle, iconClass: 'text-accent-yellow', compactLabel: 'Sin conexión' },
  offline: { label: 'Canvas sin conexión', Icon: WifiOff, iconClass: 'text-accent-yellow', compactLabel: 'Sin conexión' },
};

function labelFor(collaborators: CanvasCollaborator[], status: CanvasRealtimeStatus): string {
  if (collaborators.length > 0) {
    return `${collaborators.length} colaborador${collaborators.length === 1 ? '' : 'es'} conectado${collaborators.length === 1 ? '' : 's'}`;
  }
  return STATUS_PRESENTATION[status].label;
}

export default memo(function CanvasPresenceBadge({
  collaborators,
  status,
}: CanvasPresenceBadgeProps) {
  if (status === 'idle' || (status === 'offline' && collaborators.length === 0)) return null;

  const label = labelFor(collaborators, status);
  const names = collaborators.map((collaborator) => collaborator.displayName).join(', ');
  const { Icon, iconClass, compactLabel } = STATUS_PRESENTATION[status];

  return (
    <WithHoverTooltip label={names ? `${label}: ${names}` : label} placement="bottom">
      <div
        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-accent-green/20 bg-accent-green/[0.06] px-2 text-accent-green/90 select-none transition duration-150 hover:bg-accent-green/10 hover:text-accent-green"
        aria-label={label}
        data-testid="canvas-presence-badge"
        data-status={status}
        role="status"
      >
        {collaborators.length > 0 ? (
          <span className="flex -space-x-1" aria-hidden>
            {collaborators.slice(0, 3).map((collaborator) => (
              <span
                key={`${collaborator.presenceKey}-${collaborator.userId}`}
                className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-[var(--cv-panel)] bg-[var(--cv-accent)] text-2xs font-semibold text-[var(--text-on-accent)]"
              >
                {initials(collaborator.displayName)}
              </span>
            ))}
            {collaborators.length > 3 ? (
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-[var(--cv-panel)] bg-[var(--cv-hover)] text-2xs font-semibold text-[var(--cv-text-muted)]">
                +{collaborators.length - 3}
              </span>
            ) : null}
          </span>
        ) : (
          <Icon className={`h-3 w-3 shrink-0 ${iconClass}`} aria-hidden />
        )}
        <span className="text-xs font-medium">{collaborators.length || compactLabel}</span>
      </div>
    </WithHoverTooltip>
  );
});
