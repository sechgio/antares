import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentQueueState, type AgentSession, type AgentTask } from '../../api/agentApi';
import ScheduledTasksPanel from './ScheduledTasksPanel';

const { addToast, confirm } = vi.hoisted(() => ({ addToast: vi.fn(), confirm: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm }) }));

const sessions: AgentSession[] = [
  { id: 's1', title: 'Primera', provider: 'local', model: 'm', created_at: 1, updated_at: 1, last_error: null },
];

const pending: AgentTask = {
  id: 't1', session_id: 's1', content: 'Revisar la bandeja', due_at: Date.now() + 3600000, interval_ms: 1800000,
  status: 'pending', created_at: 1, updated_at: 1, timezone: 'America/Lima', silent: true,
  runs: [{ at: Date.now() - 60000, due_at: Date.now() - 120000, status: 'delivered' }],
  last_run_at: Date.now() - 60000, last_status: 'delivered',
};
const delivered: AgentTask = {
  id: 't2', session_id: 's1', content: 'Informe único', due_at: Date.now() - 60000, interval_ms: 0,
  status: 'delivered', created_at: 1, updated_at: 1, timezone: 'America/Lima', silent: false,
  runs: [{ at: Date.now() - 30000, due_at: Date.now() - 60000, status: 'delivered' }],
};
const queued: AgentTask = {
  id: 'q1', session_id: 's1', kind: 'queue', seq: 1, content: 'Preparar el cierre mensual',
  due_at: 0, interval_ms: 0, status: 'pending', created_at: 2, updated_at: 2, runs: [],
};
const runningQueued: AgentTask = {
  ...queued, id: 'q2', seq: 2, content: 'Ejecutando cierre', status: 'delivering', active_run_id: 'run-q2',
};
const pausedQueue: AgentQueueState = { session_id: 's1', paused: true, paused_reason: 'manual', pending: 1, running: 0 };

beforeEach(() => {
  vi.restoreAllMocks();
  confirm.mockReset();
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ tasks: [pending, delivered], queues: [] });
  vi.spyOn(agentApi, 'agentTasksSave').mockResolvedValue({ scheduled: pending });
  vi.spyOn(agentApi, 'agentTasksRun').mockResolvedValue({ scheduled: pending });
  vi.spyOn(agentApi, 'agentTasksCancel').mockResolvedValue({ cancelled: true, id: 't1' });
  vi.spyOn(agentApi, 'agentTasksQueue').mockResolvedValue({ queue: { ...pausedQueue, paused: false } });
});

async function open() {
  render(<ScheduledTasksPanel sessions={sessions} sessionId="s1" onClose={vi.fn()} />);
  await waitFor(() => expect(screen.getByText('Revisar la bandeja')).toBeInTheDocument());
}

it('muestra estado, repetición, silencio e historial de ejecuciones', async () => {
  await open();
  expect(screen.getByText('Programado')).toBeInTheDocument();
  expect(screen.getByText('Entregado')).toBeInTheDocument();
  expect(screen.getByText(/Cada 30 min/)).toBeInTheDocument();
  expect(screen.getByText('Silencioso')).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: /Ejecutar ahora/ })).toHaveLength(1);
  expect(screen.getAllByText('Entregado')).toHaveLength(1);

  fireEvent.click(screen.getByRole('button', { name: /Historial de ejecuciones: Revisar la bandeja/ }));
  expect(screen.getAllByText('Entregado')).toHaveLength(2);
});

it('edita un encargo pendiente y envía la repetición en minutos', async () => {
  await open();
  fireEvent.click(screen.getByRole('button', { name: /Editar encargo: Revisar la bandeja/ }));
  expect(screen.getByLabelText('Contenido del encargo')).toHaveValue('Revisar la bandeja');
  fireEvent.change(screen.getByLabelText('Contenido del encargo'), { target: { value: 'Revisar la bandeja actualizada' } });
  fireEvent.change(screen.getByLabelText('Repetición en minutos'), { target: { value: '60' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' })); });

  expect(agentApi.agentTasksSave).toHaveBeenLastCalledWith(expect.objectContaining({
    session_id: 's1', id: 't1', content: 'Revisar la bandeja actualizada', every_minutes: 60, silent: true,
    due_at: expect.stringMatching(/Z$/),
  }));
  expect(addToast).toHaveBeenCalledWith({ message: 'Encargo actualizado', type: 'success' });
});

it('muestra cron y una corrida atrasada y conserva el horario al editar', async () => {
  vi.mocked(agentApi.agentTasksList).mockResolvedValue({ tasks: [{
    ...pending, interval_ms: 0, calendar: { cron: '30 7 * * 1-5' },
    runs: [{ at: 120000, due_at: 60000, status: 'delivered', late: true }],
  }], queues: [] });
  await open();
  expect(screen.getByText('Cron 30 7 * * 1-5, America/Lima')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Historial de ejecuciones/ }));
  expect(screen.getByText('Atrasada')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Editar encargo/ }));
  expect(screen.queryByLabelText('Fecha y hora')).not.toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' })); });
  expect(agentApi.agentTasksSave).toHaveBeenLastCalledWith({ kind: 'schedule', session_id: 's1', id: 't1', content: pending.content, silent: true });
});

it('crea un encargo nuevo para la conversación elegida', async () => {
  await open();
  fireEvent.click(screen.getByRole('button', { name: /Nuevo encargo/ }));
  fireEvent.change(screen.getByLabelText('Contenido del encargo'), { target: { value: 'Preparar el cierre mensual' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Programar encargo' })); });

  expect(agentApi.agentTasksSave).toHaveBeenLastCalledWith(expect.objectContaining({
    session_id: 's1', content: 'Preparar el cierre mensual', every_minutes: null, silent: false,
    due_at: expect.stringMatching(/Z$/),
  }));
  expect(vi.mocked(agentApi.agentTasksSave).mock.calls.at(-1)?.[0]).not.toHaveProperty('id');
  expect(addToast).toHaveBeenCalledWith({ message: 'Encargo programado', type: 'success' });
});

it('ejecuta ahora y cancela sólo tras confirmar', async () => {
  confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await open();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Ejecutar ahora/ })); });
  expect(agentApi.agentTasksRun).toHaveBeenCalledWith('t1');
  expect(addToast).toHaveBeenCalledWith({ message: 'Encargo enviado a ejecutar', type: 'success' });

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Cancelar encargo: Revisar la bandeja/ })); });
  expect(agentApi.agentTasksCancel).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Cancelar encargo: Revisar la bandeja/ })); });
  expect(agentApi.agentTasksCancel).toHaveBeenCalledWith('t1');
});

it('muestra la cola FIFO y permite pausarla y reanudarla', async () => {
  vi.mocked(agentApi.agentTasksList).mockResolvedValue({ tasks: [pending, queued], queues: [pausedQueue] });
  await open();

  expect(screen.getByText('Cola de Primera')).toBeInTheDocument();
  expect(screen.getByText('Preparar el cierre mensual')).toBeInTheDocument();
  expect(screen.getByText('En pausa')).toBeInTheDocument();
  expect(screen.getByText(/turno anterior|cola está pausada/)).toBeInTheDocument();

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reanudar cola de Primera' })); });
  expect(agentApi.agentTasksQueue).toHaveBeenCalledWith('s1', 'resume');
  expect(addToast).toHaveBeenCalledWith({ message: 'Cola reanudada', type: 'success' });
});

it('añade un encargo en cola sin pedir fecha y lo envía como kind queue', async () => {
  await open();
  fireEvent.click(screen.getByRole('button', { name: /Añadir a la cola/ }));
  expect(screen.getByText('Nuevo encargo en cola')).toBeInTheDocument();
  expect(screen.queryByLabelText('Fecha y hora')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Contenido del encargo'), { target: { value: 'Revisar el cierre' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Encolar encargo' })); });

  expect(agentApi.agentTasksSave).toHaveBeenLastCalledWith({
    session_id: 's1', kind: 'queue', content: 'Revisar el cierre',
  });
  expect(addToast).toHaveBeenCalledWith({ message: 'Encargo añadido a la cola', type: 'success' });
});

it('cancela un encargo pendiente de la cola', async () => {
  vi.mocked(agentApi.agentTasksList).mockResolvedValue({
    tasks: [pending, queued],
    queues: [{ session_id: 's1', paused: false, pending: 1, running: 0 }],
  });
  confirm.mockResolvedValueOnce(true);
  await open();
  expect(screen.getByText('En cola')).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Cancelar de la cola: Preparar el cierre mensual/ })); });
  expect(agentApi.agentTasksCancel).toHaveBeenCalledWith('q1');
});

it('detiene la corrida activa de la cola y muestra el estado de sus cambios', async () => {
  vi.mocked(agentApi.agentTasksList).mockResolvedValue({
    tasks: [pending, runningQueued],
    queues: [{ session_id: 's1', paused: false, pending: 0, running: 1 }],
  });
  const stop = vi.spyOn(agentApi, 'agentTasksStop').mockResolvedValue({ stopped: true, effect: 'applied' });
  confirm.mockResolvedValueOnce(true);
  await open();
  expect(screen.getByText('Ejecutando')).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Detener esta corrida: Ejecutando cierre/ })); });
  expect(stop).toHaveBeenCalledWith('q2', 'run-q2');
  expect(addToast).toHaveBeenCalledWith({ message: expect.stringMatching(/ya informó que aplicó cambios/), type: 'warning' });
});

it('pausa y reanuda próximas corridas mientras la corrida actual sigue disponible para detener', async () => {
  const running = { ...pending, status: 'delivering', active_run_id: 'run-t1' } satisfies AgentTask;
  vi.mocked(agentApi.agentTasksList).mockResolvedValueOnce({ tasks: [running], queues: [] })
    .mockResolvedValue({ tasks: [{ ...running, paused: true }], queues: [] });
  const pause = vi.spyOn(agentApi, 'agentTasksPause').mockResolvedValue({ id: 't1', paused: true });
  await open();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pausar próximas corridas' })); });
  expect(pause).toHaveBeenCalledWith('t1', true);
  expect(screen.getByRole('button', { name: 'Detener esta corrida' })).toBeEnabled();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reanudar próximas corridas' })); });
  expect(pause).toHaveBeenLastCalledWith('t1', false);
});

it('conserva la pregunta pendiente y no ofrece reintentar antes de responder', async () => {
  const waiting: AgentTask = { ...pending, status: 'needs_input', question: '¿Qué hoja debo usar?' };
  vi.mocked(agentApi.agentTasksList).mockResolvedValue({ tasks: [waiting], queues: [] });
  await open();
  expect(screen.getByText(/Qué hoja debo usar/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Ejecutar ahora|Reintentar|Probar con muestra/ })).not.toBeInTheDocument();
  expect(agentApi.agentTasksRun).not.toHaveBeenCalled();
});

it('encola una muestra independiente sin ejecutar ni editar el disparador de la rutina', async () => {
  const event = { ...pending, interval_ms: 0, trigger: { type: 'task_result_new', task_id: 'source' } } satisfies AgentTask;
  vi.mocked(agentApi.agentTasksList).mockResolvedValue({ tasks: [event], queues: [] });
  await open();
  expect(screen.getByText('Por evento')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Ejecutar ahora|Reintentar/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Probar con muestra/ }));
  expect(screen.getByRole('button', { name: 'Encolar ensayo' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Datos de muestra'), { target: { value: '  informe ficticio  ' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Encolar ensayo' })); });
  expect(agentApi.agentTasksSave).toHaveBeenCalledWith({
    session_id: 's1', kind: 'queue', trial_id: 't1', content: 'informe ficticio',
  });
  expect(agentApi.agentTasksRun).not.toHaveBeenCalled();
});

it('muestra el resultado del ensayo sin instrucciones internas ni opción de reprogramarlo', async () => {
  const sample: AgentTask = {
    ...queued, content: 'Instrucciones internas de la prueba', status: 'delivered', output: 'Hallazgo de la muestra',
    procedure_trial: { id: 't1', version: 1, title: 'Prueba de rutina: revisión', routine_sample: true },
    runs: [{ at: 10, due_at: 0, status: 'delivered', id: 'trial-run', verified_at: 11 }],
  };
  vi.mocked(agentApi.agentTasksList).mockResolvedValue({ tasks: [pending, sample], queues: [] });
  await open();
  expect(screen.getByText('Prueba de rutina: revisión')).toBeInTheDocument();
  expect(screen.getByText('Hallazgo de la muestra')).toBeInTheDocument();
  expect(screen.queryByText(sample.content)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Programar rutina' })).not.toBeInTheDocument();
});
