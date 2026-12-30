import approvalCopy from '../../../../shared/agent-approval-copy.json';
import { useEffect, useState, type ComponentProps } from 'react';
import { agentApi, type TemporaryGrant } from '../../api/agentApi';
import Button from '../ui/Button';
import { methodLabel } from './methodLabels';
import { ApprovalCard } from './AgentTimeline';
import DirectFileApprovalCard, { supportsDirectFileApproval } from './DirectFileApprovalCard';

type ApprovalProps = ComponentProps<typeof ApprovalCard> & {
  activeFileId?: string;
  onFileDecision?: () => void;
};

export default function AgentApprovalPrompt({ activeFileId, onFileDecision, ...props }: ApprovalProps) {
  const { approval } = props;
  const direct = activeFileId === approval.id && supportsDirectFileApproval(approval);
  const queued = !!activeFileId && !direct && supportsDirectFileApproval(approval);
  const card = <ApprovalCard {...props} busy={props.busy || queued} />;
  return (
    <div id={`agent-approval-${approval.id}`} className="space-y-2">
      {approval.method === 'mail_send' && <p role="status">{approvalCopy.mail_send}</p>}
      {approval.method === 'slack_post' && <p role="status">{approvalCopy.slack_post}</p>}
      {direct && onFileDecision
        ? <DirectFileApprovalCard approval={approval} onDecision={onFileDecision} fallback={card} />
        : card}
    </div>
  );
}

export function TemporaryGrants({ sessionId, grants, refresh }: {
  sessionId: string; grants: TemporaryGrant[]; refresh: () => Promise<unknown>;
}) {
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const next = Math.min(...grants.filter(item => item.expires_at > now).map(item => item.expires_at));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [now, grants]);

  async function revoke(key: string) {
    setBusy(true);
    setError('');
    try {
      await agentApi.agentTemporaryGrants(sessionId, key);
      await refresh();
    } catch {
      setError('No se pudo confirmar la revocación. Vuelve a consultar los permisos.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-2 text-sm">
    {grants.map(item => (
      <div key={item.key} className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-medium)] p-3">
        <span className="min-w-0 flex-1 break-all">{methodLabel(item.method)} · {item.scope}</span>
        {item.expires_at > now ? <>
          <span>Expira a las {new Date(item.expires_at).toLocaleTimeString()}</span>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void revoke(item.key)}>Revocar</Button>
        </> : <span>Permiso vencido</span>}
      </div>
    ))}
    {error && <p role="alert">{error}</p>}
  </div>;
}
