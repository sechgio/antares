import { useId, useState, type ComponentProps } from 'react';
import { Terminal, X } from 'lucide-react';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';
import { ApprovalCard } from './AgentTimeline';

type ApprovalProps = ComponentProps<typeof ApprovalCard>;

export default function AgentApprovalPrompt(props: ApprovalProps) {
  const { channel, method } = props.approval;
  if (channel === 'terminal' || method === 'shell_run' || method === 'shell_job_start') {
    return <TerminalApprovalPrompt {...props} />;
  }
  return <ApprovalCard {...props} />;
}

function TerminalApprovalPrompt(props: ApprovalProps) {
  const [reviewing, setReviewing] = useState(false);
  const title = useId();
  const close = () => setReviewing(false);
  return (
    <>
      <div className="flex items-center gap-2.5 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5">
        <Terminal size={16} className="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="text-sm font-medium">Permiso de PowerShell</p>
          <p className="text-xs text-[var(--text-secondary)]">Pendiente de revisión</p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          className="shrink-0"
          aria-haspopup="dialog"
          aria-label="Revisar comando de PowerShell"
          disabled={props.busy}
          onClick={() => setReviewing(true)}
        >
          Revisar
        </Button>
      </div>
      {reviewing && (
        <DialogSurface portal labelledBy={title} onClose={close} className="relative max-w-xl p-3">
          <h2 id={title} className="sr-only">
            Revisar comando de PowerShell
          </h2>
          <Button
            size="none"
            variant="ghost"
            className="absolute right-5 top-4 z-10 p-1.5"
            aria-label="Cerrar revisión"
            onClick={close}
          >
            <X size={16} aria-hidden="true" />
          </Button>
          <ApprovalCard {...props} />
        </DialogSurface>
      )}
    </>
  );
}
