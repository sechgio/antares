import type { CanvasSyncStatus } from '../hooks/useCanvasSync';
import { memo } from 'react';
import { CloudCheck, RefreshCw, AlertCircle } from 'lucide-react';
import { WithHoverTooltip } from '@/components/ui/HoverTooltip';

interface SyncStatusBadgeProps {
  status: CanvasSyncStatus;
}

export default memo(function SyncStatusBadge({ status }: SyncStatusBadgeProps) {
  if (status === 'idle') return null;

  const isSyncing = status === 'syncing';
  const isError = status === 'error';

  if (isSyncing) {
    return (
      <WithHoverTooltip label="Sincronizando cambios en la nube" placement="bottom">
        <div
          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-accent-blue/25 bg-accent-blue/[0.08] text-accent-blue select-none transition duration-150 hover:bg-accent-blue/15"
          aria-label="Sincronizando cambios en la nube"
        >
          <RefreshCw className="h-3.5 w-3.5 animate-spin text-accent-blue shrink-0" />
        </div>
      </WithHoverTooltip>
    );
  }

  if (isError) {
    return (
      <WithHoverTooltip label="Error al sincronizar con la nube — reintentando" placement="bottom">
        <div
          className="relative inline-flex h-7 w-7 items-center justify-center rounded-md border border-accent-yellow/25 bg-accent-yellow/[0.08] text-accent-yellow select-none transition duration-150 hover:bg-accent-yellow/15"
          aria-label="Error al sincronizar con la nube — reintentando"
        >
          <AlertCircle className="h-3.5 w-3.5 text-accent-yellow shrink-0" />
          <span className="absolute top-0.5 right-0.5 flex h-1.5 w-1.5">
            <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-accent-yellow animate-pulse" />
          </span>
        </div>
      </WithHoverTooltip>
    );
  }

  return (
    <WithHoverTooltip label="Sincronizado con la nube" placement="bottom">
      <div
        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-accent-green/20 bg-accent-green/[0.06] text-accent-green/90 select-none transition duration-150 hover:bg-accent-green/10 hover:text-accent-green"
        aria-label="Sincronizado con la nube"
      >
        <CloudCheck className="h-3.5 w-3.5 shrink-0" />
      </div>
    </WithHoverTooltip>
  );
});

