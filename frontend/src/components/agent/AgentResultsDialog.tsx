import { useEffect, useState, type ComponentProps } from 'react';
import { X } from 'lucide-react';
import { DialogSurface } from '../ui/Dialog';
import Button from '../ui/Button';
import { errorMessage } from '../../utils/errors';
import DeliverableLibrary from './DeliverableLibrary';
import ProductivityPanel from './ProductivityPanel';
import FlowGallery from './FlowGallery';
import {
  agentApi,
  type AgentDeliverable as Deliverable,
  type AgentSessionMetrics as SessionMetrics,
} from '../../api/agentApi';

const labels = { library: 'Entregables', flows: 'Galería de flujos', productivity: 'Productividad' };
type Props = ComponentProps<typeof FlowGallery> & {
  panel: keyof typeof labels;
  close: () => void;
  preview: (file: Extract<Deliverable, { path: string }>) => void;
};

export default function AgentResultsDialog({ panel, close, preview, ...props }: Props) {
  const [files, setFiles] = useState<Deliverable[]>();
  const [metrics, setMetrics] = useState<SessionMetrics[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (panel === 'flows') return;
    let active = true;
    const load =
      panel === 'library'
        ? agentApi.agentDeliverablesList().then(({ files }) => {
            if (active) setFiles(files);
          })
        : agentApi.agentProductivityList().then(({ sessions }) => {
            if (active) setMetrics(sessions);
          });
    load.catch((err) => {
      if (active) setError(errorMessage(err, 'No se pudo consultar el historial.'));
    });
    return () => {
      active = false;
    };
  }, [panel]);

  return (
    <DialogSurface portal labelledBy="agent-results-title" onClose={close} className="max-w-2xl p-5">
      <header className="mb-4 flex items-center justify-between gap-2">
        <h2 id="agent-results-title" className="text-lg font-semibold">
          {labels[panel]}
        </h2>
        <Button variant="ghost" size="sm" aria-label="Cerrar" onClick={close}>
          <X size={16} />
        </Button>
      </header>
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        panel !== 'flows' && !files && !metrics && <p role="status">Consultando sesiones…</p>
      )}
      {panel === 'flows' && <FlowGallery {...props} />}
      {files && (
        <DeliverableLibrary
          sessions={props.sessions}
          files={files}
          preview={preview}
          reveal={async (file) => {
            await agentApi.agentDeliverableReveal(file.session_id, file.id);
          }}
        />
      )}
      {metrics && (
        <ProductivityPanel
          sessions={metrics}
          profiles={props.profiles}
          onSaved={props.onCreated}
          save={async (id, limit) => {
            await agentApi.agentSessionBudgetSet(id, limit);
          }}
        />
      )}
    </DialogSurface>
  );
}
