import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentProfile, type AgentSession, type AgentTask } from '../../api/agentApi';
import AgentBotPanel, { partitionBotTasks } from './AgentBotPanel';

const DAY = 86_400_000;
const NOW = 10 * DAY;
const profile: AgentProfile = { id: 'reva', name: 'Reva', description: 'Revisa informes', instructions: '', starter: '', tools: null };
const chat = (id: string, title: string, extra: Partial<AgentSession> = {}): AgentSession => ({
  id, title, provider: 'local', model: 'm', created_at: 1, updated_at: NOW - 3 * DAY, last_error: null,
  profile: { id: 'reva', name: 'Reva' }, ...extra,
});
const task = (id: string, extra: Partial<AgentTask>): AgentTask => ({
  id, session_id: 'home', content: `Encargo ${id}`, due_at: 1, interval_ms: 0, status: 'pending', created_at: NOW - 3 * DAY, ...extra,
});
const chats = [
  chat('home', 'Home Chat', { last_reply: { text: 'Recibido. Voy a separar el arreglo', at: NOW - 3 * DAY } }),
  chat('ci', 'Corregir CI'),
];

beforeEach(() => {
  vi.restoreAllMocks();
});

it('separa encargos abiertos, cerrados y automatizaciones del agente', () => {
  const { open, closed, automations } = partitionBotTasks(
    [
      task('abierto', {}),
      task('hecho', { status: 'delivered' }),
      task('rutina', { interval_ms: DAY }),
      task('cola', { kind: 'queue' }),
      task('ajeno', { session_id: 'otro' }),
    ],
    new Set(['home']),
  );
  expect(open.map((item) => item.id)).toEqual(['abierto']);
  expect(closed.map((item) => item.id)).toEqual(['hecho']);
  expect(automations.map((item) => item.id)).toEqual(['rutina']);
});

it('muestra Inicio con sus secciones y abre la conversación de un encargo', async () => {
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({
    queues: [],
    tasks: [task('abierto', { content: 'Implementar paridad' }), task('hecho', { status: 'delivered', content: 'Corregir CI del PR', session_id: 'ci' })],
  });
  const onSelect = vi.fn();
  render(<AgentBotPanel profile={profile} chats={chats} sessionId="home" now={NOW} onSelect={onSelect} onNewChat={vi.fn()} onSettings={vi.fn()} />);

  expect(screen.getByText('Recibido. Voy a separar el arreglo')).toBeTruthy();
  const closed = await screen.findByRole('region', { name: 'Cerrados' });
  fireEvent.click(within(closed).getByRole('button', { name: /Corregir CI del PR/ }));
  expect(onSelect).toHaveBeenCalledWith('ci');
  expect(within(screen.getByRole('region', { name: 'En curso' })).getByText('Implementar paridad')).toBeTruthy();
  expect(screen.getByText(/Pide a Reva en el chat/)).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Cerrados' }));
  expect(within(closed).queryByRole('button', { name: /Corregir CI del PR/ })).toBeNull();
});

it('filtra los chats y crea uno nuevo desde la pestaña Chats', async () => {
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ queues: [], tasks: [] });
  const onNewChat = vi.fn();
  const onSelect = vi.fn();
  render(<AgentBotPanel profile={profile} chats={chats} sessionId="home" now={NOW} onSelect={onSelect} onNewChat={onNewChat} onSettings={vi.fn()} />);

  fireEvent.click(screen.getByRole('tab', { name: 'Chats' }));
  const panel = screen.getByRole('tabpanel');
  expect(within(panel).getByRole('button', { name: /Home Chat/ }).getAttribute('aria-current')).toBe('true');
  expect(within(panel).getAllByText('3d')).toHaveLength(2);

  fireEvent.change(screen.getByRole('textbox', { name: 'Buscar chats de Reva' }), { target: { value: 'corregir' } });
  expect(within(panel).queryByText('Home Chat')).toBeNull();
  fireEvent.click(within(panel).getByRole('button', { name: /Corregir CI/ }));
  expect(onSelect).toHaveBeenCalledWith('ci');

  fireEvent.click(screen.getByRole('button', { name: 'Nuevo chat' }));
  expect(onNewChat).toHaveBeenCalled();
});
