import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentSession, type AgentTask } from '../../api/agentApi';
import AgentRoutines from './AgentRoutines';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));

const bot = { id: 'bot', name: 'Rutinario' };
const sessions: AgentSession[] = [
  { id: 'old', title: 'Antigua', provider: 'local', model: 'm', created_at: 1, updated_at: 1, last_error: null, profile: bot },
  { id: 'new', title: 'Reciente', provider: 'local', model: 'm', created_at: 2, updated_at: 5, last_error: null, profile: bot },
  { id: 'other', title: 'Otra', provider: 'local', model: 'm', created_at: 3, updated_at: 9, last_error: null },
];
const task = (id: string, extra: Partial<AgentTask>): AgentTask => ({
  id, session_id: 'old', content: `Rutina ${id}`, due_at: 1, interval_ms: 3_600_000, status: 'pending', created_at: 1, ...extra,
});

beforeEach(() => {
  vi.restoreAllMocks();
  addToast.mockClear();
  vi.spyOn(agentApi, 'agentSessionsList').mockResolvedValue({ sessions });
});

it('permite reintentar si no pudo comprobar las rutinas', async () => {
  vi.spyOn(agentApi, 'agentTasksList').mockRejectedValueOnce(new Error('offline')).mockResolvedValue({
    queues: [], tasks: [task('diaria', {})],
  });
  await act(async () => { render(<AgentRoutines profileId="bot" />); });
  expect(screen.getByRole('alert')).toHaveTextContent('No se pudieron cargar las rutinas');
  expect(screen.queryByText(/Abre una conversación/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByText('Rutina diaria')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('lista solo las rutinas activas del agente y crea las nuevas en su conversación más reciente', async () => {
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ queues: [], tasks: [
    task('diaria', { interval_ms: 86_400_000 }),
    task('local', { interval_ms: 0, calendar: { at_local_time: '07:30', days_of_week: [1, 2, 3, 4, 5] }, timezone: 'America/Lima' }),
    task('unica', { interval_ms: 0 }),
    task('cancelada', { status: 'cancelled' }),
    task('ajena', { session_id: 'other' }),
  ] });
  const save = vi.spyOn(agentApi, 'agentTasksSave').mockResolvedValue({ scheduled: task('nueva', {}) });
  await act(async () => { render(<AgentRoutines profileId="bot" />); });
  const list = within(screen.getByRole('list', { name: 'Rutinas del agente' }));
  expect(list.getAllByRole('listitem')).toHaveLength(2);
  expect(list.getByText('Rutina diaria')).toBeInTheDocument();
  expect(list.getByText('cada día')).toBeInTheDocument();
  expect(list.getByText('L-V 07:30, America/Lima')).toBeInTheDocument();
  expect(list.getAllByText('Antigua')).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Conversación de la rutina' })).toHaveTextContent('Reciente');
  fireEvent.change(screen.getByLabelText('Encargo de la rutina'), { target: { value: 'Resume los correos' } });
  fireEvent.change(screen.getByLabelText('Repetir cada (minutos)'), { target: { value: '60' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Añadir' })); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ session_id: 'new', content: 'Resume los correos', every_minutes: 60 }));
});

it('programa la rutina en la conversación seleccionada del mismo agente', async () => {
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ queues: [], tasks: [] });
  const save = vi.spyOn(agentApi, 'agentTasksSave').mockResolvedValue({ scheduled: task('nueva', {}) });
  await act(async () => { render(<AgentRoutines profileId="bot" />); });
  fireEvent.click(screen.getByRole('button', { name: 'Conversación de la rutina' }));
  expect(screen.queryByRole('option', { name: 'Otra' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('option', { name: 'Antigua' }));
  fireEvent.change(screen.getByLabelText('Encargo de la rutina'), { target: { value: 'Resume los correos' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Añadir' })); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ session_id: 'old' }));
});

it('cancela una rutina y avisa cuando el agente ya tiene tres', async () => {
  const list = vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ queues: [], tasks: [task('a', {}), task('b', {}), task('c', {})] });
  const cancel = vi.spyOn(agentApi, 'agentTasksCancel').mockResolvedValue({ cancelled: true, id: 'a' });
  await act(async () => { render(<AgentRoutines profileId="bot" />); });
  expect(screen.getByText(/ya tiene 3 rutinas/)).toBeInTheDocument();
  expect(screen.queryByLabelText('Encargo de la rutina')).not.toBeInTheDocument();
  list.mockResolvedValue({ queues: [], tasks: [task('b', {}), task('c', {})] });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancelar rutina: Rutina a' })); });
  expect(cancel).toHaveBeenCalledWith('a');
  expect(screen.getByLabelText('Encargo de la rutina')).toBeInTheDocument();
});

it('pide abrir una conversación cuando el agente aún no tiene ninguna', async () => {
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [sessions[2]] });
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ queues: [], tasks: [] });
  await act(async () => { render(<AgentRoutines profileId="bot" />); });
  expect(screen.getByText(/Abre una conversación con este agente/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Añadir' })).not.toBeInTheDocument();
});

it.each([
  { option: 'Correo recibido', provider: 'Outlook', input: 'Filtro de correo', value: 'Pedido',
    trigger: { type: 'email_received', provider: 'microsoft', query: 'Pedido' } },
  { option: 'Archivo nuevo en Drive', provider: 'OneDrive', input: 'ID de la carpeta', value: '123!abc',
    trigger: { type: 'drive_file_added', provider: 'microsoft', folder_id: '123!abc' } },
  { option: 'Webhook local', input: 'Ruta del webhook', value: '/pedidos', trigger: { type: 'webhook', path: '/pedidos' } },
])('guarda $option sin fecha ni intervalo', async ({ option, provider, input, value, trigger }) => {
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ queues: [], tasks: [] });
  const save = vi.spyOn(agentApi, 'agentTasksSave').mockResolvedValue({ scheduled: task('nueva', {}) });
  await act(async () => { render(<AgentRoutines profileId="bot" />); });
  fireEvent.click(screen.getByRole('button', { name: 'Disparador de la rutina' }));
  fireEvent.click(screen.getByRole('option', { name: option }));
  if (provider) {
    fireEvent.click(screen.getByRole('button', { name: 'Proveedor del disparador' }));
    fireEvent.click(screen.getByRole('option', { name: provider }));
  }
  fireEvent.change(screen.getByLabelText(input), { target: { value } });
  fireEvent.change(screen.getByLabelText('Encargo de la rutina'), { target: { value: 'Resume el evento' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Añadir' })); });
  expect(save).toHaveBeenCalledWith({ session_id: 'new', content: 'Resume el evento', trigger });
});

it('encadena una rutina al resultado verificado de un encargo concreto', async () => {
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ queues: [], tasks: [task('origen', {})] });
  const save = vi.spyOn(agentApi, 'agentTasksSave').mockResolvedValue({ scheduled: task('nueva', {}) });
  await act(async () => { render(<AgentRoutines profileId="bot" />); });
  fireEvent.click(screen.getByRole('button', { name: 'Disparador de la rutina' }));
  fireEvent.click(screen.getByRole('option', { name: 'Resultado verificado' }));
  fireEvent.click(screen.getByRole('button', { name: 'Encargo de origen' }));
  fireEvent.click(screen.getByRole('option', { name: 'Rutina origen' }));
  fireEvent.change(screen.getByLabelText('Encargo de la rutina'), { target: { value: 'Procesa el resultado' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Añadir' })); });
  expect(save).toHaveBeenCalledWith({
    session_id: 'new', content: 'Procesa el resultado', trigger: { type: 'task_result_verified', task_id: 'origen' },
  });
});

it.each([3, 5])('aplica el máximo configurado con %i rutinas activas', async (count) => {
  const tasks = Array.from({ length: count }, (_, i) => task(String(i), {}));
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ queues: [], tasks });
  await act(async () => { render(<AgentRoutines profileId="bot" maxRoutines={5} />); });
  if (count === 5) {
    expect(screen.getByText(/ya tiene 5 rutinas/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Encargo de la rutina')).not.toBeInTheDocument();
  } else {
    expect(screen.getByLabelText('Encargo de la rutina')).toBeInTheDocument();
  }
});
