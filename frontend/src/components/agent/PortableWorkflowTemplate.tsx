import { useState } from 'react';
import { agentApi, type AgentProfile } from '../../api/agentApi';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import Textarea from '../ui/Textarea';

const FORMAT = 'antares-agent-template/v3';
const EXAMPLE = JSON.stringify(
  {
    format: FORMAT,
    name: 'Revisor de entregas',
    workflow: {
      version: 1,
      title: 'Revisar una entrega',
      dependencies: [{ key: 'solicitud', kind: 'input', label: 'Solicitud original, facilitada en el encargo' }],
      steps: ['Resume {{solicitud}} y enumera los requisitos que faltan.'],
      sample: 'La entrega debe incluir la fecha, pero el borrador no la indica.',
      criterion: 'Devuelve la lista de requisitos que faltan sin modificar la entrega.',
    },
  },
  null,
  2,
);

export function PortableWorkflowImport({ onImported }: { onImported: (profile: AgentProfile) => void }) {
  const [source, setSource] = useState('');
  const [busy, setBusy] = useState(false);
  const { addToast } = useToast();
  const install = async () => {
    if (busy || !source.trim()) return;
    setBusy(true);
    try {
      const value: unknown = JSON.parse(source);
      if (!value || typeof value !== 'object' || !('format' in value) || value.format !== FORMAT)
        throw new Error('Usa una plantilla de flujo portable v3.');
      const result = await agentApi.agentTemplateImport(value);
      onImported(result.profile);
    } catch (error) {
      addToast({ message: errorMessage(error, 'No se pudo importar el flujo'), type: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="mt-4 rounded-lg border border-[var(--border-subtle)] p-3">
      <summary className="cursor-pointer text-sm font-medium">Importar flujo portable</summary>
      <p className="mt-2 text-sm text-[var(--text-secondary)]">
        Pega una plantilla revisada. Usa dependencias sin resolver y una muestra ficticia. No incluyas datos privados.
        La importación no activa ninguna rutina.
      </p>
      <Textarea
        className="mt-2 w-full"
        aria-label="JSON del flujo portable"
        value={source}
        rows={5}
        maxLength={65536}
        onChange={(event) => setSource(event.target.value)}
      />
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setSource(EXAMPLE)}>
          Cargar ejemplo
        </Button>
        <Button type="button" size="sm" disabled={busy || !source.trim()} onClick={() => void install()}>
          Importar sin activar
        </Button>
      </div>
    </details>
  );
}

export function PortableWorkflowRoutine({ profile, sessionId }: { profile: AgentProfile; sessionId: string }) {
  const workflow = profile.workflow_template;
  const [sample, setSample] = useState(workflow?.sample ?? '');
  const [busy, setBusy] = useState(false);
  const { addToast } = useToast();
  if (!workflow) return null;
  const act = async (action: () => Promise<unknown>, message: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
      addToast({ message, type: 'success' });
    } catch (error) {
      addToast({ message: errorMessage(error, 'No se pudo completar el flujo'), type: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-label="Flujo portable"
      className="space-y-2 rounded-lg border border-[var(--border-subtle)] p-3 text-sm"
    >
      <h4 className="font-semibold">
        {workflow.title} · v{workflow.version}
      </h4>
      <p>Resultado esperado: {workflow.criterion}</p>
      {workflow.dependencies.length > 0 && (
        <ul aria-label="Dependencias sin vincular" className="text-[var(--text-secondary)]">
          {workflow.dependencies.map(({ key, label }) => (
            <li key={key}>
              {key}: {label}
            </li>
          ))}
        </ul>
      )}
      {sessionId ? (
        <>
          <Textarea
            aria-label="Muestra del flujo portable"
            rows={3}
            className="w-full"
            value={sample}
            maxLength={1000}
            onChange={(event) => setSample(event.target.value)}
          />
          <Button
            size="sm"
            type="button"
            disabled={busy || !sample.trim()}
            onClick={() =>
              void act(
                () =>
                  agentApi.agentTasksSave({
                    session_id: sessionId,
                    kind: 'queue',
                    content: sample.trim(),
                    procedure_id: `portable-workflow:${profile.id}`,
                    procedure_version: workflow.version,
                  }),
                'Ensayo en cola. Verifícalo en Encargos antes de programarlo.',
              )
            }
          >
            Ensayar sin escrituras
          </Button>
        </>
      ) : (
        <p>Abre un chat para ensayar el flujo.</p>
      )}
      <Button
        size="sm"
        type="button"
        variant="ghost"
        disabled={busy}
        onClick={() =>
          void act(async () => {
            const { template } = await agentApi.agentTemplateExport(profile.id);
            await navigator.clipboard.writeText(JSON.stringify(template, null, 2));
          }, 'Plantilla copiada sin permisos ni resultados de la prueba.')
        }
      >
        Copiar flujo probado
      </Button>
    </section>
  );
}
