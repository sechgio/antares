import { useState } from 'react';
import { agentApi, type AgentTask } from '../../api/agentApi';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import Textarea from '../ui/Textarea';

export default function PortableWorkflowDraft({ trial, disabled }: { trial: AgentTask; disabled: boolean }) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const { addToast } = useToast();
  const prepare = async () => {
    setBusy(true);
    try {
      const recipe = trial.procedure_trial;
      const { items } = await agentApi.agentMemoryList();
      const item = items.find(
        (entry) =>
          entry.id === recipe?.id &&
          entry.version === recipe.version &&
          entry.status === 'active' &&
          entry.kind === 'procedure',
      );
      if (!item?.steps?.length) throw new Error('El procedimiento ya no coincide con la versión ensayada.');
      // Never copy the trial's input/output or instructor's grants into a template.
      setDraft(
        JSON.stringify(
          {
            format: 'antares-agent-template/v3',
            name: item.title.slice(0, 60),
            workflow: {
              title: item.title,
              version: item.version,
              dependencies: [],
              steps: item.steps.map(({ purpose }) => purpose),
              sample: '',
              criterion: '',
            },
          },
          null,
          2,
        ),
      );
    } catch (error) {
      addToast({ message: errorMessage(error, 'No se pudo preparar la plantilla'), type: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(draft);
      addToast({ message: 'Borrador copiado. Impórtalo desde Nuevo agente → Plantillas.', type: 'success' });
    } catch (error) {
      addToast({ message: errorMessage(error, 'No se pudo copiar el borrador'), type: 'error' });
    }
  };
  if (!draft)
    return (
      <Button variant="ghost" size="sm" type="button" disabled={busy || disabled} onClick={() => void prepare()}>
        Preparar plantilla portable
      </Button>
    );
  return (
    <section aria-label="Borrador de plantilla portable" className="w-full space-y-2 text-sm">
      <p>
        Sustituye rutas y cuentas por alias, elimina datos privados y añade una muestra ficticia y el criterio de
        salida. El Bot receptor debe repetir el ensayo.
      </p>
      <Textarea
        aria-label="Borrador de flujo portable"
        value={draft}
        rows={5}
        className="w-full"
        onChange={(event) => setDraft(event.target.value)}
      />
      <Button size="sm" type="button" disabled={!draft.trim()} onClick={() => void copy()}>
        Copiar borrador revisado
      </Button>
      <Button variant="ghost" size="sm" type="button" onClick={() => setDraft('')}>
        Cerrar borrador
      </Button>
    </section>
  );
}
