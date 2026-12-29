import { useId } from 'react';
import { ArrowRight, X } from 'lucide-react';
import { agentApi, type AgentArtifact } from '../../api/agentApi';
import { useToastAction } from '../../hooks/useToastAction';
import Button from '../ui/Button';
import { DialogSurface } from '../ui/Dialog';

export default function ArtifactShelf({
  artifacts,
  sessionId,
  onJump,
  onClose,
}: {
  artifacts: AgentArtifact[];
  sessionId: string;
  onJump: (id: string) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const toast = useToastAction();
  const unique = new Map<string, AgentArtifact>();
  for (const artifact of artifacts) {
    if (artifact.files.length) unique.set(artifact.files.map((file) => file.sha256).join(','), artifact);
  }

  return (
    <DialogSurface portal labelledBy={titleId} onClose={onClose} className="max-w-lg p-4">
      <header className="mb-2 flex items-center justify-between">
        <h2 id={titleId} className="text-md font-semibold">
          Entregables de la conversación
        </h2>
        <Button size="sm" variant="ghost" aria-label="Cerrar entregables" onClick={onClose}>
          <X size={14} />
        </Button>
      </header>
      <ul className="max-h-[60vh] divide-y divide-[var(--border-subtle)] overflow-y-auto">
        {[...unique.values()].reverse().map((artifact) => (
          <li key={artifact.id}>
            <Button
              size="sm"
              variant="ghost"
              className="w-full justify-between text-left"
              onClick={() => {
                if (artifact.kind !== 'page' || !artifact.living_snapshot) return onJump(artifact.id);
                void toast(async () => {
                  await agentApi.agentArtifactAction({ session_id: sessionId, action: 'open', artifact_id: artifact.id,
                    sha256: artifact.files[0].sha256, file_index: 0 });
                  onClose();
                }, { error: 'No se pudo abrir la copia', rethrow: false });
              }}
            >
              <span className="truncate">
                {artifact.kind === 'page' ? artifact.title : artifact.files.map((file) => file.name).join(', ')}
              </span>
              <ArrowRight size={14} />
            </Button>
          </li>
        ))}
      </ul>
    </DialogSurface>
  );
}
