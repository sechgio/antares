import { agentApi, type AgentTask } from '../../api/agentApi';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import { STOP_EFFECT_LABELS } from './ScheduledTaskHistory';

export function useScheduledRunControls(load: () => Promise<void>, setBusy: (id: string | null) => void) {
  const { confirm } = useDialog();
  const { addToast } = useToast();

  const toggleSchedule = async (task: AgentTask) => {
    setBusy(task.id);
    try {
      await agentApi.agentTasksPause(task.id, !task.paused);
      await load();
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo cambiar la pausa del encargo'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const stopRun = async (task: AgentTask) => {
    const runId = task.active_run_id;
    if (!runId) return;
    const ok = await confirm({
      title: 'Detener esta corrida',
      description: 'Se interrumpirá esta corrida. Una acción ya iniciada puede terminar y aplicar cambios.',
      confirmLabel: 'Detener esta corrida',
      cancelLabel: 'Conservar',
      type: 'destructive',
    });
    if (!ok) return;
    setBusy(task.id);
    try {
      const result = await agentApi.agentTasksStop(task.id, runId);
      await load();
      addToast(
        result.stopped
          ? { message: STOP_EFFECT_LABELS[result.effect], type: result.effect === 'none' ? 'success' : 'warning' }
          : { message: 'La corrida seleccionada ya terminó o cambió.', type: 'warning' },
      );
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo detener la corrida'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  return { toggleSchedule, stopRun };
}
