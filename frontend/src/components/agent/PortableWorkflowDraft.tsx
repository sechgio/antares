import { useState } from 'react';
import { z } from 'zod';
import { credential, local } from '../../../../shared/agent-portable-text.json';
import { agentApi, type AgentTask } from '../../api/agentApi';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import Textarea from '../ui/Textarea';

const FORMAT = 'antares-agent-template/v3';
const nonPortable = new RegExp([credential, local].join('|'), 'i');
const portableText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((text) => !nonPortable.test(text));
const portableDraft = z.strictObject({
  format: z.literal(FORMAT),
  name: portableText(60),
  description: portableText(200).optional(),
  workflow: z.strictObject({
    title: portableText(120),
    version: z.number().int().min(1).max(1000000),
    dependencies: z
      .array(
        z.strictObject({
          key: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
          kind: z.enum(['file', 'connector', 'input']),
          label: portableText(120),
        }),
      )
      .max(8)
      .refine((dependencies) => new Set(dependencies.map(({ key }) => key)).size === dependencies.length),
    steps: z.array(portableText(500)).min(1).max(8),
    sample: portableText(1000),
    criterion: portableText(500),
  }),
});

function parseDraft(draft: string) {
  try {
    const parsed: unknown = JSON.parse(draft);
    return portableDraft.safeParse(parsed).data;
  } catch {
    return undefined;
  }
}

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
      setDraft(
        JSON.stringify(
          {
            format: FORMAT,
            name: '',
            workflow: {
              title: '',
              version: item.version,
              dependencies: [],
              steps: item.steps.slice(0, 8).map(() => ''),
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
    const template = parseDraft(draft);
    if (!template) {
      addToast({
        message: 'Completa la plantilla sin enlaces, rutas ni credenciales y revisa el JSON.',
        type: 'error',
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(JSON.stringify(template, null, 2));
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
        Escribe los pasos con alias para las entradas, una muestra ficticia y el criterio de salida. El Bot receptor
        debe repetir el ensayo.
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
