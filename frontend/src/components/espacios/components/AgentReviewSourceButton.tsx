import Button from '../../ui/Button';
import { openAgentReviewSource, readAgentReviewSource } from '../utils/agentReviewSource';

export default function AgentReviewSourceButton({ userId, taskId }: { userId?: string; taskId?: string }) {
  const source = readAgentReviewSource(userId, taskId);
  if (!source || !userId) return null;
  if (source === 'unreadable') {
    return <p role="alert">No se pudo leer el vínculo al encargo de origen guardado en este equipo.</p>;
  }
  return (
    <div className="space-y-1">
      <Button type="button" variant="secondary" size="sm" onClick={() => openAgentReviewSource(userId, source)}>
        Abrir encargo de origen
      </Button>
      <p className="text-sm text-[var(--text-secondary)]">Vínculo privado guardado en este equipo.</p>
    </div>
  );
}
