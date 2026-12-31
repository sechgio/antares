import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { agentApi, type AgentApproval } from '../../api/agentApi';
import { onNotify } from '../../api/core';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';

export function supportsDirectFileApproval(approval: AgentApproval) {
  return (
    window.electronAPI?.agentFileApprovalCardAvailable === true &&
    !approval.batch?.length && approval.channel === 'files' &&
    (approval.method === 'fs_write' || approval.method === 'fs_edit')
  );
}

export default function DirectFileApprovalCard({
  approval,
  onDecision,
  fallback,
}: {
  approval: AgentApproval;
  onDecision: () => void;
  fallback: ReactNode;
}) {
  const [viewId] = useState(() => crypto.randomUUID());
  const [error, setError] = useState('');
  const [decided, setDecided] = useState(false);
  const active = !error && !decided;
  const refresh = useEffectEvent(onDecision);
  const { id, session_id: sessionId } = approval;
  const focus = async (showFallback: boolean) => {
    try {
      const { focused } = await agentApi.agentFileApprovalCard('focus', viewId, id, sessionId);
      if (showFallback && !focused) setError('Abre la revisión para decidir sobre este archivo.');
    } catch (err) {
      setError(errorMessage(err, 'No se pudo enfocar la aprobación.'));
    }
  };

  useEffect(() => {
    if (!active) return;
    let mounted = true;
    const stop = onNotify((method, raw) => {
      if (
        method !== 'agent.file_approval_card' ||
        !raw ||
        typeof raw !== 'object' ||
        !('view_id' in raw) ||
        raw.view_id !== viewId
      )
        return;
      if ('error' in raw && typeof raw.error === 'string') setError(raw.error);
      else setDecided(true);
      refresh();
    });
    void agentApi
      .agentFileApprovalCard('open', viewId, id, sessionId)
      .then(({ opened }) => {
        if (mounted && !opened) {
          setError('La revisión en el chat ya no está disponible.');
          refresh();
        }
      })
      .catch((err: unknown) => {
        if (mounted) setError(errorMessage(err, 'No se pudo abrir la aprobación en el chat.'));
      });
    return () => {
      mounted = false;
      stop();
      void agentApi.agentFileApprovalCard('close', viewId, id, sessionId).catch(() => {
        console.warn('No se pudo cerrar la revisión de archivos.');
      });
    };
  }, [active, id, sessionId, viewId]);

  if (error)
    return (
      <>
        <p role="status" className="mb-2 text-sm text-[var(--text-secondary)]">
          {error}
        </p>
        {fallback}
      </>
    );
  if (decided)
    return (
      <p role="status" className="text-sm text-[var(--text-secondary)]">
        Actualizando la conversación…
      </p>
    );
  return (
    <div
      id={`agent-file-approval-${viewId}`}
      className="grid h-[328px] place-items-center rounded-xl border border-[var(--border-subtle)]"
    >
      <Button
        size="sm"
        variant="secondary"
        onFocus={() => void focus(false)}
        onClick={(event) => {
          event.currentTarget.parentElement?.scrollIntoView?.({ block: 'nearest' });
          void focus(true);
        }}
      >
        Revisar archivo
      </Button>
    </div>
  );
}
