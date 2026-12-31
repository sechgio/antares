import { agentApi } from '../../api/agentApi';
import Button from '../ui/Button';

function resumeControlTitle(canResumeSummary: boolean) {
  return canResumeSummary ? 'Reintentar el resumen del contexto' : 'Reanudar el encargo desde el último punto';
}

function resumeSummaryOrTurn(
  canResumeSummary: boolean,
  sessionId: string,
  send: (correction?: boolean, suggestion?: string) => void,
) {
  if (canResumeSummary && sessionId) {
    void agentApi.agentSummaryResume(sessionId);
    return;
  }
  void send(false, 'Continúa el encargo pendiente');
}

export function ResumeControl({
  canResumeSummary,
  sessionId,
  send,
  disabled,
}: {
  canResumeSummary: boolean;
  sessionId: string;
  send: (correction?: boolean, suggestion?: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="mb-2 flex items-center justify-end gap-2">
      <span className="text-sm text-[var(--text-secondary)]">
        {canResumeSummary ? resumeControlTitle(true) : 'Continúa el encargo pendiente'}
      </span>
      <Button
        variant="none"
        size="none"
        className="flex h-8 items-center rounded-full border border-[var(--border-subtle)] px-3 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] disabled:opacity-50"
        onClick={() => resumeSummaryOrTurn(canResumeSummary, sessionId, send)}
        disabled={disabled || !sessionId}
        aria-label="Reanudar"
        title={resumeControlTitle(canResumeSummary)}
      >
        Reanudar
      </Button>
    </div>
  );
}
