import { useId, type ReactNode } from 'react';
import { X, type LucideIcon } from 'lucide-react';
import { DialogSurface } from '../ui/Dialog';

type ToolProps = {
  icon: LucideIcon;
  label: string;
  title?: string;
  onClick: () => void;
  disabled?: boolean;
  size?: number;
};

export function PanelTool({ icon: Icon, label, size = 14, ...button }: ToolProps) {
  return (
    <button type="button" className="agent-panel__tool" aria-label={label} {...button}>
      <Icon size={size} aria-hidden="true" />
    </button>
  );
}

type ViewerProps = { title: string; icon: LucideIcon; actions?: ReactNode; onClose: () => void; children: ReactNode };

export function PanelViewer({ title, icon: Icon, actions, onClose, children }: ViewerProps) {
  const titleId = useId();
  return (
    <DialogSurface portal instant onClose={onClose} labelledBy={titleId} className="agent-panel-viewer">
      <header className="agent-panel-viewer__bar">
        <PanelTool icon={X} size={16} label="Cerrar vista completa" title="Cerrar (Esc)" onClick={onClose} />
        <p id={titleId} className="agent-panel-viewer__title">
          <Icon size={14} aria-hidden="true" />
          <span>{title}</span>
        </p>
        <div className="agent-panel-viewer__actions">{actions}</div>
      </header>
      <div className="agent-panel-viewer__body">{children}</div>
    </DialogSurface>
  );
}
