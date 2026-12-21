import type { AgentSession, AgentTask } from '../../api/agentApi';
import Button from '../ui/Button';
import { buildAgentReviewDraft, isReviewableAgentSource, type AgentReviewDraft } from './agentReviewDraft';

export default function AgentEspaciosActions({
  task,
  session,
  content,
  disabled,
  onDraft,
}: {
  task: AgentTask | null;
  session: AgentSession | undefined;
  content: string;
  disabled: boolean;
  onDraft: (title: string, review?: AgentReviewDraft) => void;
}) {
  if (session && !isReviewableAgentSource(session)) return null;
  const review = task && buildAgentReviewDraft(task, session);
  return (
    <>
      <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onDraft(session ? content : 'Tarea de Bot')}>
        Crear tarea en Espacios
      </Button>
      {review && (
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={() => onDraft('Revisar resultado del Bot', review)}
        >
          Enviar a revisión
        </Button>
      )}
    </>
  );
}
