import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentRunNode, type AgentSession, type AgentTask } from '../../api/agentApi';
import * as spaces from '../espacios/api/espaciosApi';
import { readAgentReviewSource } from '../espacios/utils/agentReviewSource';
import { consumeEspaciosFocusTarget } from '../espacios/utils/focusTarget';
import AgentAttentionInbox from './AgentAttentionInbox';

const { addToast, auth } = vi.hoisted(() => {
  const auth: { user: { id: string } | null } = { user: null };
  return { addToast: vi.fn(), auth };
});
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => auth }));
afterEach(() => {
  auth.user = null;
  vi.restoreAllMocks();
  consumeEspaciosFocusTarget();
  localStorage.clear();
});
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));

it('muestra el resumen agrupado y resuelve cada Idea desde su tarjeta', async () => {
  const idea = { id: 'idea-a', session_id: 'chat', status: 'needs_input', content: 'Preparar informe',
    due_at: 0, interval_ms: 0, created_at: 1 } satisfies AgentTask;
  const other = { ...idea, id: 'idea-b', content: 'Revisar anexos' };
  const latest = { tasks: [], queues: [], notices: [
    { id: 'brief', session_id: 'chat', kind: 'brief', at: 2, text: '• Informe listo\n• Anexos revisados' },
  ] } satisfies Awaited<ReturnType<typeof agentApi.agentTasksList>>;
  vi.spyOn(agentApi, 'agentRunGraph').mockResolvedValue({ nodes: [], roots: [] });
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValueOnce({ ...latest, ideas: [idea, other] })
    .mockResolvedValueOnce({ ...latest, ideas: [other] }).mockResolvedValue(latest);
  const resolve = vi.spyOn(agentApi, 'agentIdeaResolve').mockResolvedValue({});
  const open = vi.fn();
  render(<AgentAttentionInbox sessions={[]} onClose={vi.fn()} onOpenTask={vi.fn()} onOpenSession={open} />);
  expect(await screen.findByText(/Resumen matutino/)).toBeVisible();
  expect(screen.getByText(/• Informe listo/)).toHaveTextContent('Anexos revisados');
  fireEvent.click(screen.getByRole('button', { name: 'Abrir conversación' }));
  expect(open).toHaveBeenCalledWith('chat');
  fireEvent.click(within(screen.getAllByRole('article')[0]).getByRole('button', { name: 'Hacerlo' }));
  await waitFor(() => expect(screen.queryByText(idea.content)).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: 'Ahora no' }));
  await waitFor(() => expect(screen.queryByText(other.content)).not.toBeInTheDocument());
  expect(resolve).toHaveBeenNthCalledWith(1, idea.id, true);
  expect(resolve).toHaveBeenNthCalledWith(2, other.id, false);
});

it('responde y verifica encargos de agentes distintos y ofrece el salto a la solicitud', async () => {
  const first: AgentSession = {
    id: 'first',
    title: 'Primera',
    provider: 'local',
    model: 'm',
    created_at: 1,
    updated_at: 1,
    last_error: null,
  };
  const second = { ...first, id: 'second', title: 'Segunda' };
  const source: AgentTask = {
    id: 'source',
    session_id: 'first',
    content: 'Solicitud',
    due_at: 0,
    interval_ms: 0,
    created_at: 1,
    status: 'delivered',
  };
  const question: AgentTask = {
    ...source,
    id: 'q',
    content: 'Revisar',
    status: 'needs_input',
    question: '¿Con qué fecha?',
  };
  const review: AgentTask = {
    ...source,
    id: 'r',
    session_id: 'second',
    content: 'Entregar',
    status: 'to_verify',
    origin_task_id: source.id,
    output: 'Informe preparado',
  };
  vi.spyOn(agentApi, 'agentRunGraph').mockResolvedValue({ nodes: [], roots: [] });
  vi.spyOn(agentApi, 'agentTasksList')
    .mockResolvedValueOnce({ tasks: [source, question, review], queues: [] })
    .mockResolvedValueOnce({ tasks: [source, review], queues: [] })
    .mockResolvedValue({ tasks: [source], queues: [] });
  const respond = vi.spyOn(agentApi, 'agentTasksRespond').mockResolvedValue({ answered: true, id: question.id });
  const verify = vi.spyOn(agentApi, 'agentTasksVerify').mockResolvedValue({ verified: true, id: review.id });
  const open = vi.fn();
  render(<AgentAttentionInbox sessions={[first, second]} onClose={vi.fn()} onOpenTask={open} />);
  const inbox = within(screen.getByRole('dialog', { name: 'Tareas de los Bots' }));
  expect(await inbox.findByText('Informe preparado')).toBeVisible();
  fireEvent.click(inbox.getByRole('button', { name: 'Ir a la solicitud' }));
  expect(open).toHaveBeenCalledWith(source);
  fireEvent.change(inbox.getByRole('textbox', { name: 'Respuesta para el encargo' }), { target: { value: 'Hoy' } });
  fireEvent.click(inbox.getByRole('button', { name: 'Responder' }));
  await waitFor(() => expect(inbox.queryByText('Revisar')).not.toBeInTheDocument());
  expect(respond).toHaveBeenCalledWith('q', 'Hoy');
  fireEvent.click(inbox.getByRole('button', { name: 'Marcar verificado' }));
  await waitFor(() => expect(inbox.queryByText('Entregar')).not.toBeInTheDocument());
  expect(inbox.getByText('Solicitud')).toBeVisible();
  expect(verify).toHaveBeenCalledWith('r');
});

it('muestra una fila por nodo y vuelve a ejecutar o cancela por ID de encargo', async () => {
  const node: AgentRunNode = { id: 'g', kind: 'delegation', title: 'Resumen', state: 'blocked',
    task_status: 'delivered', parent_id: null, depth: 1, children: [] };
  const task: AgentTask = { id: 't', session_id: 'g', status: 'blocked', content: 'Revisar informe',
    due_at: 0, interval_ms: 0, created_at: 0 };
  vi.spyOn(agentApi, 'agentRunGraph').mockResolvedValue({ nodes: [node, node], roots: ['g'] });
  vi.spyOn(agentApi, 'agentTasksList')
    .mockResolvedValueOnce({ tasks: [task], queues: [] })
    .mockResolvedValueOnce({ tasks: [{ ...task, status: 'pending' }], queues: [] })
    .mockResolvedValue({ tasks: [{ ...task, status: 'cancelled' }], queues: [] });
  const run = vi.spyOn(agentApi, 'agentTasksRun').mockResolvedValue({ scheduled: { ...task, status: 'pending' } });
  const cancel = vi.spyOn(agentApi, 'agentTasksCancel').mockResolvedValue({ cancelled: true, id: 't' });
  render(<AgentAttentionInbox sessions={[]} onClose={vi.fn()} onOpenTask={vi.fn()} />);
  expect(await screen.findByText('Hecha')).toBeVisible();
  expect(screen.getAllByText('Resumen')).toHaveLength(1);
  expect(screen.queryByText('Crear tarea en Espacios')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Volver a ejecutar' }));
  expect(await screen.findByText(/· Pendiente$/)).toBeVisible();
  expect(run).toHaveBeenCalledWith('t');
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  fireEvent.click(screen.getByRole('button', { name: 'Conservar' }));
  expect(cancel).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar cancelación' }));
  expect(await screen.findByText(/Bloqueada · Cancelada$/)).toBeVisible();
  expect(cancel).toHaveBeenCalledWith('t');
});

it('crea y abre una tarea en el proyecto elegido', async () => {
  auth.user = { id: 'user' };
  vi.spyOn(agentApi, 'agentRunGraph').mockResolvedValue({ nodes: [
    { id: 'g', kind: 'delegation', title: 'Resumen', state: 'done', parent_id: null, depth: 1, children: [] },
  ], roots: ['g'] });
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ tasks: [], queues: [] });
  vi.spyOn(spaces, 'fetchEspacios').mockResolvedValue([{ id: 'space', name: 'Equipo', created_at: '', updated_at: '', color: null, created_by: null }]);
  vi.spyOn(spaces, 'fetchProyectos').mockResolvedValue([{ id: 'project', name: 'Informes', espacio_id: 'space', created_at: '', updated_at: '', color: null, is_favorite: false }]);
  const create = vi.spyOn(spaces, 'createTarea').mockImplementation(async (proyecto_id, { title }, created_by) => ({
    id: 'new-task', proyecto_id, title, description: null, status: 'todo', assignee_id: null,
    start_date: null, due_date: null, sort_order: 0, created_by, created_at: '', updated_at: '',
  }));
  const open = vi.fn();
  const visible: AgentSession = { id: 'g', title: 'Resumen', provider: 'local', model: 'm', created_at: 1,
    updated_at: 1, last_error: null };
  render(<AgentAttentionInbox sessions={[visible]} onClose={vi.fn()} onOpenTask={vi.fn()} onOpenEspacios={open} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Crear tarea en Espacios' }));
  expect(screen.getByLabelText('Título en Espacios')).toHaveValue('Resumen');
  expect(screen.getByRole('button', { name: 'Crear tarea en Espacios' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Volver a la lista' }));
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Crear tarea en Espacios' }));
  const select = screen.getByRole('button', { name: 'Proyecto de Espacios' });
  await waitFor(() => expect(select).toBeEnabled());
  fireEvent.click(select);
  fireEvent.click(await screen.findByRole('option', { name: 'Equipo · Informes' }));
  fireEvent.click(screen.getByRole('button', { name: 'Crear tarea en Espacios' }));
  await waitFor(() => expect(open).toHaveBeenCalledOnce());
  expect(create).toHaveBeenCalledExactlyOnceWith('project', { title: 'Resumen' }, 'user');
  expect(consumeEspaciosFocusTarget()).toEqual({ espacioId: 'space', proyectoId: 'project', tareaId: 'new-task' });
});


it('prepara una revisión editable sin copiar la conversación ni las rutas y conserva su origen local', async () => {
  auth.user = { id: 'user' };
  const session: AgentSession = {
    id: 'original', title: 'Chat privado de operaciones', provider: 'local', model: 'm',
    created_at: 1, updated_at: 1, last_error: null,
  };
  const task: AgentTask = {
    id: 't-private', session_id: session.id, content: 'Trabajo reservado', status: 'to_verify',
    output: 'C:/privado/informe.pdf', question: 'Dato interno', created_at: 1, due_at: 0, interval_ms: 0,
    runs: [{ id: 'run-exact', at: 1, due_at: 0, status: 'delivered',
      evidence: { status: 'checked', outputs: [{ target: 'C:/privado/informe.pdf' }] } }],
  };
  vi.spyOn(agentApi, 'agentRunGraph').mockResolvedValue({ nodes: [], roots: [] });
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ tasks: [task], queues: [] });
  vi.spyOn(spaces, 'fetchEspacios').mockResolvedValue([{ id: 'space', name: 'Equipo', created_at: '', updated_at: '', color: null, created_by: null }]);
  vi.spyOn(spaces, 'fetchProyectos').mockResolvedValue([{ id: 'project', name: 'Informes', espacio_id: 'space', created_at: '', updated_at: '', color: null, is_favorite: false }]);
  const create = vi.spyOn(spaces, 'createTarea').mockImplementation(async (proyecto_id, { title, description }, created_by) => ({
    id: 'review-1', proyecto_id, title, description: description ?? null, status: 'todo', assignee_id: null,
    start_date: null, due_date: null, sort_order: 0, created_by, created_at: '', updated_at: '',
  }));
  const open = vi.fn();
  render(<AgentAttentionInbox sessions={[session]} onClose={vi.fn()} onOpenTask={vi.fn()} onOpenEspacios={open} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Enviar a revisión' }));
  const description = screen.getByRole('textbox', { name: /Descripción para el equipo/ });
  expect((description as HTMLTextAreaElement).value).toContain('1 comprobante(s)');
  expect((description as HTMLTextAreaElement).value).not.toContain('privado');
  expect(create).not.toHaveBeenCalled();
  fireEvent.change(description, { target: { value: 'Pendiente: revisar una vez antes de aprobar.' } });
  const select = screen.getByRole('button', { name: 'Proyecto de Espacios' });
  await waitFor(() => expect(select).toBeEnabled());
  fireEvent.click(select);
  fireEvent.click(await screen.findByRole('option', { name: 'Equipo · Informes' }));
  fireEvent.click(screen.getByRole('button', { name: 'Crear revisión en Espacios' }));
  await waitFor(() => expect(open).toHaveBeenCalledOnce());
  expect(create).toHaveBeenCalledExactlyOnceWith('project', {
    title: 'Revisar resultado del Bot', description: 'Pendiente: revisar una vez antes de aprobar.',
  }, 'user');
  expect(readAgentReviewSource('user', 'review-1')).toEqual({ sessionId: 'original', taskId: 't-private', runId: 'run-exact' });
  expect(readAgentReviewSource('different-user', 'review-1')).toBeNull();
});

it('no ofrece enviar tareas de conversaciones con periodos en incógnito', async () => {
  auth.user = { id: 'user' };
  const session: AgentSession = {
    id: 'private', title: 'Sesión', provider: 'local', model: 'm', created_at: 1, updated_at: 1,
    last_error: null, incognito_periods: [[1, 2]],
  };
  const task: AgentTask = { id: 't', session_id: session.id, content: 'No compartir',
    status: 'to_verify', created_at: 1, due_at: 0, interval_ms: 0 };
  vi.spyOn(agentApi, 'agentRunGraph').mockResolvedValue({ nodes: [], roots: [] });
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ tasks: [task], queues: [] });
  render(<AgentAttentionInbox sessions={[session]} onClose={vi.fn()} onOpenTask={vi.fn()} onOpenEspacios={vi.fn()} />);
  expect(await screen.findByText('No compartir')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Enviar a revisión' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Crear tarea en Espacios' })).not.toBeInTheDocument();
});
