import { useCallback, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import {
  agentApi,
  type AgentExternalTrigger,
  type AgentSession,
  type AgentTask,
  type AgentTaskResultTrigger,
  type TriggerProvider,
} from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';
import Input from '../ui/Input';
import ThemedSelect from '../ui/ThemedSelect';
import { calendarText } from './agentTaskSchedule';

const triggerLabels = {
  interval: 'Por intervalo',
  email_received: 'Correo recibido',
  drive_file_added: 'Archivo nuevo en Drive',
  webhook: 'Webhook local',
  task_completed: 'Corrida terminada',
  task_result_new: 'Resultado nuevo',
  task_result_verified: 'Resultado verificado',
};
const triggerOptions = Object.entries(triggerLabels).map(([value, label]) => ({ value, label }));

function isExternal(type: string | undefined): type is AgentExternalTrigger['type'] {
  return type === 'email_received' || type === 'drive_file_added' || type === 'webhook';
}

function isTaskResult(type: string | undefined): type is AgentTaskResultTrigger['type'] {
  return type === 'task_completed' || type === 'task_result_new' || type === 'task_result_verified';
}

function everyText(ms: number): string {
  const minutes = Math.round(ms / 60000);
  if (minutes % 1440 === 0) return minutes === 1440 ? 'cada día' : `cada ${minutes / 1440} días`;
  if (minutes % 60 === 0) return minutes === 60 ? 'cada hora' : `cada ${minutes / 60} h`;
  return `cada ${minutes} min`;
}

function makeTrigger(type: string, provider: TriggerProvider, value: string): AgentExternalTrigger | AgentTaskResultTrigger | undefined {
  if (type === 'email_received') return { type, provider, query: value };
  if (type === 'drive_file_added') return { type, provider, folder_id: value };
  if (type === 'webhook') return { type, path: value };
  if (isTaskResult(type)) return { type, task_id: value };
}

function routineLabel(task: AgentTask) {
  const type = task.trigger?.type;
  if (task.trigger?.type === 'webhook') return `Webhook local · ${task.trigger.path}`;
  if (isExternal(type) || isTaskResult(type)) return triggerLabels[type];
  return task.calendar ? calendarText(task) : everyText(task.interval_ms);
}

function routineDestination(conversations: { value: string; label: string }[], sessionId: string) {
  return conversations.find(({ value }) => value === sessionId) ?? conversations[0];
}

export function AgentRoutineLimits({ maxRoutines, setMaxRoutines, routineMinMinutes, setRoutineMinMinutes }: {
  maxRoutines: string;
  setMaxRoutines: (value: string) => void;
  routineMinMinutes: string;
  setRoutineMinMinutes: (value: string) => void;
}) {
  return (
    <section className="space-y-2">
      <h3 className="px-1 text-sm font-medium text-[var(--text-primary)]">Límites de rutinas</h3>
      <div className="grid grid-cols-2 gap-3">
        <label className="grid gap-1.5 text-sm text-[var(--text-secondary)]">
          <span className="px-1">Máximo <span className="text-[var(--text-muted)]">(1–10)</span></span>
          <Input type="number" inputMode="numeric" min={1} max={10} step={1} value={maxRoutines}
            onChange={(e) => setMaxRoutines(e.target.value)} aria-label="Máximo de rutinas"
            placeholder="3" className="w-full" />
        </label>
        <label className="grid gap-1.5 text-sm text-[var(--text-secondary)]">
          <span className="px-1">Intervalo mínimo <span className="text-[var(--text-muted)]">(min)</span></span>
          <Input type="number" inputMode="numeric" min={5} max={1440} step={1} value={routineMinMinutes}
            onChange={(e) => setRoutineMinMinutes(e.target.value)} aria-label="Intervalo mínimo de rutinas en minutos"
            placeholder="30" className="w-full" />
        </label>
      </div>
    </section>
  );
}

export default function AgentRoutines({ profileId, maxRoutines = 3 }: {
  profileId: string;
  maxRoutines?: number;
}) {
  const { addToast } = useToast();
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [routines, setRoutines] = useState<AgentTask[]>([]);
  const [sources, setSources] = useState<{ value: string; label: string }[]>([]);
  const [sessionId, setSessionId] = useState('');
  const [content, setContent] = useState('');
  const [minutes, setMinutes] = useState('1440');
  const [triggerType, setTriggerType] = useState('interval');
  const [provider, setProvider] = useState<TriggerProvider>('google');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const conversations = sessions.map((session) => ({ value: session.id, label: session.title || 'Sin título' }));
  const destination = routineDestination(conversations, sessionId);

  const [loadFailed, setLoadFailed] = useState(false);
  const refresh = useCallback(async () => {
    const [{ sessions: all }, { tasks }] = await Promise.all([agentApi.agentSessionsList(), agentApi.agentTasksList()]);
    const own = all.filter((session) => session.profile?.id === profileId).sort((a, b) => b.updated_at - a.updated_at);
    const ids = new Set(own.map((session) => session.id));
    setSessions(own);
    setSources(tasks.filter((task) => task.status !== 'cancelled' && !task.origin_task_id && !task.procedure_trial)
      .map((task) => ({ value: task.id, label: task.content.slice(0, 100) })));
    setRoutines(tasks.filter((task) => task.kind !== 'queue' && (task.interval_ms > 0 || task.calendar || isExternal(task.trigger?.type) || isTaskResult(task.trigger?.type))
      && ids.has(task.calendar ? task.target_session_id || task.session_id : task.session_id)
      && (task.status === 'pending' || task.status === 'delivering')));
  }, [profileId]);

  const load = useCallback(async () => {
    try {
      await refresh();
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, [refresh]);
  useEffect(() => { void load(); }, [load]);

  const add = async () => {
    const every = Number(minutes);
    if (busy || !content.trim() || !destination) return;
    const value = filter.trim();
    const trigger = makeTrigger(triggerType, provider, value);
    if (trigger ? !value : !Number.isInteger(every) || every < 1) return;
    setBusy(true);
    try {
      await agentApi.agentTasksSave({
        session_id: destination.value,
        content: content.trim(),
        ...(trigger ? { trigger } : { every_minutes: every, due_at: new Date(Date.now() + every * 60000).toISOString() }),
      });
      setContent('');
      setFilter('');
      await load();
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo crear la rutina'), type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (id: string) => {
    try {
      await agentApi.agentTasksCancel(id);
      await load();
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo cancelar la rutina'), type: 'error' });
    }
  };

  if (loadFailed) return (
    <div role="alert">
      No se pudieron cargar las rutinas.
      <Button size="sm" variant="ghost" onClick={() => void load()}>Reintentar</Button>
    </div>
  );
  const full = routines.length >= maxRoutines;
  return (
    <section className="space-y-2">
      <h3 className="px-1 text-sm font-medium text-[var(--text-primary)]">Rutinas</h3>
      <div className="space-y-3 rounded-xl bg-[var(--bg-base)] p-4">
      {routines.length > 0 && (
        <ul className="space-y-1" aria-label="Rutinas del agente">
          {routines.map((task) => (
            <li key={task.id} className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
              <div className="min-w-0 flex-1">
                <div className="truncate" title={task.content}>{task.content}</div>
                <div className="truncate text-[var(--text-muted)]">
                  {conversations.find(({ value }) => value === (task.calendar ? task.target_session_id || task.session_id : task.session_id))?.label}
                </div>
              </div>
              <span className={task.calendar
                ? 'max-w-[55%] break-words text-[var(--text-muted)]'
                : 'max-w-[55%] shrink-0 truncate text-[var(--text-muted)]'}
                title={task.trigger?.type === 'webhook' ? task.trigger.path : undefined}>
                {routineLabel(task)}
              </span>
              <Button variant="ghost" size="sm" aria-label={`Cancelar rutina: ${task.content.slice(0, 60)}`} onClick={() => void cancel(task.id)}>
                <X size={12} />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!sessions.length ? (
        <p className="text-xs leading-relaxed text-[var(--text-muted)]">Abre una conversación con este agente para programar rutinas.</p>
      ) : full ? (
        <p className="text-xs leading-relaxed text-[var(--text-muted)]">El agente ya tiene {maxRoutines} {maxRoutines === 1 ? 'rutina' : 'rutinas'}; cancela alguna para crear otra.</p>
      ) : (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <ThemedSelect aria-label="Conversación de la rutina" value={destination?.value ?? ''}
              onChange={setSessionId} options={conversations} disabled={busy} />
            <ThemedSelect aria-label="Disparador de la rutina" value={triggerType} options={triggerOptions} disabled={busy}
              onChange={(value) => { setTriggerType(value); setFilter(''); }} />
          </div>
          {(triggerType === 'email_received' || triggerType === 'drive_file_added') && (
            <ThemedSelect aria-label="Proveedor del disparador" value={provider}
              onChange={(value) => { setProvider(value === 'microsoft' ? 'microsoft' : 'google'); setFilter(''); }}
              options={triggerType === 'email_received'
                ? [{ value: 'google', label: 'Gmail' }, { value: 'microsoft', label: 'Outlook' }]
                : [{ value: 'google', label: 'Google Drive' }, { value: 'microsoft', label: 'OneDrive' }]} disabled={busy} />
          )}
          {isTaskResult(triggerType) ? (
            <ThemedSelect aria-label="Encargo de origen" value={filter} options={sources} disabled={busy}
              placeholder="Elige el encargo de origen" onChange={setFilter} />
          ) : triggerType !== 'interval' && (
            <Input value={filter} onChange={(e) => setFilter(e.target.value)} disabled={busy}
              aria-label={triggerType === 'email_received' ? 'Filtro de correo' : triggerType === 'drive_file_added' ? 'ID de la carpeta' : 'Ruta del webhook'}
              placeholder={triggerType === 'email_received' ? (provider === 'google' ? 'from:correo@ejemplo.com' : 'Texto en el asunto')
                : triggerType === 'drive_file_added' ? 'ID de la carpeta' : '/pedidos'}
              maxLength={triggerType === 'email_received' ? 500 : 200} />
          )}
          {triggerType === 'webhook' && (
            <p className="break-all text-xs text-[var(--text-muted)]">
              Envía un archivo con <code>Antares.exe --agent-webhook-post {filter.trim() || '/pedidos'} pedido.json</code>.
            </p>
          )}
          <div className="flex items-center gap-2">
            <Input value={content} onChange={(e) => setContent(e.target.value)} maxLength={12000} aria-label="Encargo de la rutina"
              placeholder="Por ejemplo, resume los correos del día" className="min-w-0 flex-1"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add(); } }} />
            {triggerType === 'interval' && (
              <Input type="number" inputMode="numeric" min={1} value={minutes} onChange={(e) => setMinutes(e.target.value)}
                aria-label="Repetir cada (minutos)" className="w-20" />
            )}
            <Button variant="ghost" size="sm" disabled={busy || !content.trim() || (triggerType !== 'interval' && !filter.trim())}
              onClick={() => void add()}>Añadir</Button>
          </div>
        </div>
      )}
      </div>
    </section>
  );
}
