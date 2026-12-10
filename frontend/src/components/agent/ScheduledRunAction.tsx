import { useId, useState } from 'react';
import { Play } from 'lucide-react';
import { agentApi, type AgentTask } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';
import Textarea from '../ui/Textarea';

export default function ScheduledRunAction({
  task,
  busy,
  setBusy,
  load,
  onRun,
}: {
  task: AgentTask;
  busy: boolean;
  setBusy: (value: string | null) => void;
  load: () => Promise<void>;
  onRun: () => void;
}) {
  const { addToast } = useToast();
  const label = useId();
  const [open, setOpen] = useState(false);
  const [sample, setSample] = useState('');
  const endpoint = task.content.slice(0, 60);
  if (
    task.status === 'needs_input' ||
    task.status === 'delivering' ||
    task.status === 'cancelled' ||
    task.status === 'delivered'
  )
    return null;
  if (!task.trigger) {
    if (task.paused) return null;
    const action = task.status === 'pending' ? 'Ejecutar ahora' : 'Reintentar';
    return (
      <Button variant="ghost" size="sm" aria-label={`${action}: ${endpoint}`} disabled={busy} onClick={onRun}>
        <Play size={12} /> {action}
      </Button>
    );
  }
  if (task.status !== 'pending') return null;
  if (!open)
    return (
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={() => setOpen(true)}
        aria-label={`Probar con muestra: ${endpoint}`}
      >
        Probar con muestra
      </Button>
    );
  const submit = async () => {
    if (!sample.trim() || busy) return;
    setBusy(task.id);
    try {
      await agentApi.agentTasksSave({
        session_id: task.session_id,
        kind: 'queue',
        trial_id: task.id,
        content: sample.trim(),
      });
      setSample('');
      setOpen(false);
      await load();
      addToast({ message: 'Ensayo añadido a la cola', type: 'success' });
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo encolar el ensayo'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };
  return (
    <form
      className="w-full space-y-2 p-1"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="block text-sm" htmlFor={label}>
        Datos de muestra
      </label>
      <Textarea
        id={label}
        rows={3}
        required
        maxLength={2000}
        value={sample}
        onChange={(event) => setSample(event.target.value)}
        className="w-full"
      />
      <p className="text-xs text-[var(--text-muted)]">
        Ensayo de solo lectura. No cambia la rutina ni consume un evento real.
      </p>
      <div className="flex gap-2">
        <Button size="sm" type="submit" disabled={busy || !sample.trim()}>
          Encolar ensayo
        </Button>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          disabled={busy}
          onClick={() => {
            setOpen(false);
            setSample('');
          }}
        >
          Descartar muestra
        </Button>
      </div>
    </form>
  );
}
