import { useState } from 'react';
import { z } from 'zod';
import type { AgentMessage } from '../../api/agentApi';
import Button from '../ui/Button';
import ThemedSelect from '../ui/ThemedSelect';
import operations from './failureOperations.json';

export const caseKey = 'antares.agent.evaluation-cases';
const labels = {
  excel: 'Excel',
  pdf: 'PDF',
  correo: 'Borrador de correo',
  carpeta: 'Organizar carpeta',
  web: 'Investigar con fuentes',
  plantilla: 'Rellenar plantilla',
  escritorio: 'Escritorio',
};
const scenario = z.enum(['excel', 'pdf', 'correo', 'carpeta', 'web', 'plantilla', 'escritorio']);
const entry = z
  .strictObject({
    format: z.literal('antares-failure/v1'),
    consent: z.literal(true),
    date: z.iso.date(),
    scenario,
    operation: z.string().optional(),
    outcome: z.enum(['fallo', 'requiere_accion']),
    calls: z.number().int().nonnegative(),
    errors: z.number().int().nonnegative(),
  })
  .refine((item) => item.operation === undefined || operations[item.scenario].includes(item.operation));
const store = z.strictObject({ version: z.literal(1), cases: z.array(entry) });
type Entry = z.infer<typeof entry>;

function read() {
  const raw = localStorage.getItem(caseKey);
  if (raw === null) return [];
  return store.parse(JSON.parse(raw)).cases;
}

function write(cases: Entry[]) {
  if (cases.length) localStorage.setItem(caseKey, JSON.stringify(store.parse({ version: 1, cases })));
  else localStorage.removeItem(caseKey);
  const saved = read();
  if (JSON.stringify(saved) !== JSON.stringify(cases)) throw new Error('No se pudo comprobar el registro.');
  return saved;
}

function suggest(names: string[]) {
  if (names.some((name) => name.startsWith('excel_'))) return 'excel';
  if (names.includes('mail_draft')) return 'correo';
  if (names.some((name) => name.startsWith('web_'))) return 'web';
  if (names.some((name) => /^(cua_|desktop_)/.test(name))) return 'escritorio';
  if (names.includes('fs_write')) return 'plantilla';
  if (names.includes('file_read')) return 'pdf';
  return 'carpeta';
}

const options = Object.entries(labels).map(([value, label]) => ({ value, label }));
const failure = 'No pude comprobar el registro local. Revisa el almacenamiento de la aplicación.';

export function RecordFailure({ message, messages }: { message: AgentMessage; messages: AgentMessage[] }) {
  const [state, setState] = useState<'closed' | 'review' | 'saved'>('closed');
  const calls = messages.flatMap((part) => part.tool_calls ?? []);
  const [selected, setSelected] = useState<string>(() => suggest(calls.map((call) => call.name)));
  const [error, setError] = useState(false);
  if (state === 'closed')
    return (
      <Button size="sm" variant="ghost" onClick={() => setState('review')}>
        Guardar fallo para pruebas
      </Button>
    );
  if (state === 'saved')
    return <p role="status">Caso guardado en Productividad. Puedes descargarlo o eliminarlo allí.</p>;
  const failed = calls.filter((call) => ['denied', 'failed', 'interrupted'].includes(call.status));
  const errors = failed.length;
  const choices = operations[scenario.parse(selected)];
  const operation = failed.find((call) => choices.includes(call.name))?.name;
  const timestamp = message.ts || messages.reduce((last, part) => part.ts || last, 0) || Date.now();
  const date = new Date(timestamp).toISOString().slice(0, 10);
  const save = () => {
    try {
      const item = entry.parse({
        format: 'antares-failure/v1',
        consent: true,
        date,
        scenario: selected,
        operation,
        outcome: message.outcome,
        calls: calls.length,
        errors,
      });
      write([...read(), item]);
      setState('saved');
    } catch {
      setError(true);
    }
  };
  return (
    <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2">
      <p>Elige la actividad para simular un fallo con datos de prueba.</p>
      <ThemedSelect aria-label="Actividad del caso" options={options} value={selected} onChange={setSelected} />
      <p>
        El caso simulará un fallo en <code>{operation ?? choices[0]}</code>.
      </p>
      <p>
        Se guardarán en este equipo la actividad, {operation && 'la operación fallida, '}la fecha {date} y el resultado{' '}
        {message.outcome}. También se guardan los recuentos de llamadas ({calls.length}) y errores ({errors}). Se
        excluyen mensajes, rutas y archivos. Nada se envía.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={save}>
          Autorizar y guardar
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setState('closed')}>
          Cancelar
        </Button>
      </div>
      {error && <p role="alert">{failure}</p>}
    </div>
  );
}

function download(item: Entry) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(item, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'caso-' + item.scenario + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function FailureHistory() {
  const [cases, setCases] = useState(() => {
    try {
      return read();
    } catch {
      console.warn(failure);
      return null;
    }
  });
  if (!cases) return <p role="alert">{failure}</p>;
  if (!cases.length) return null;
  const remove = (index: number) => {
    try {
      const current = read();
      if (JSON.stringify(current) !== JSON.stringify(cases)) throw new Error('El registro cambió.');
      setCases(write(current.filter((_, i) => i !== index)));
    } catch {
      setCases(null);
    }
  };
  return (
    <section aria-label="Casos de prueba" className="space-y-2">
      <h3 className="font-semibold">Casos de prueba guardados</h3>
      {cases.map((item, index) => (
        <div key={index} className="flex flex-wrap items-center gap-2">
          <span>
            {labels[item.scenario]} · {item.date} · {item.outcome}
          </span>
          <Button size="sm" variant="secondary" onClick={() => download(item)}>
            Descargar caso
          </Button>
          <Button size="sm" variant="ghost" onClick={() => remove(index)}>
            Eliminar caso
          </Button>
        </div>
      ))}
    </section>
  );
}
