import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentProfile, type AgentSession, type AgentTask } from '../../api/agentApi';
import { connectionsApi, type ConnectionProviderSpec } from '../../api/connectionsApi';
import { mcpApi } from '../../api/mcpApi';
import AgentBotPanel, { partitionBotTasks } from './AgentBotPanel';
import AgentBotConnectors, { withConnectorAccess } from './AgentBotConnectors';

vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast: vi.fn() }) }));

const DAY = 86_400_000;
const NOW = 10 * DAY;
const profile: AgentProfile = {
  id: 'reva',
  name: 'Reva',
  description: 'Revisa informes',
  instructions: '',
  starter: '',
  tools: null,
};
const chat = (id: string, title: string, extra: Partial<AgentSession> = {}): AgentSession => ({
  id,
  title,
  provider: 'local',
  model: 'm',
  created_at: 1,
  updated_at: NOW - 3 * DAY,
  last_error: null,
  profile: { id: 'reva', name: 'Reva' },
  ...extra,
});
const task = (id: string, extra: Partial<AgentTask>): AgentTask => ({
  id,
  session_id: 'home',
  content: `Encargo ${id}`,
  due_at: 1,
  interval_ms: 0,
  status: 'pending',
  created_at: NOW - 3 * DAY,
  ...extra,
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
    tasks: [
      task('abierto', { content: 'Implementar paridad' }),
      task('hecho', { status: 'delivered', content: 'Corregir CI del PR', session_id: 'ci' }),
    ],
  });
  const onSelect = vi.fn();
  render(
    <AgentBotPanel
      profile={profile}
      chats={chats}
      sessionId="home"
      now={NOW}
      onSelect={onSelect}
      onNewChat={vi.fn()}
      onSettings={vi.fn()}
    />,
  );

  expect(screen.getByText('Recibido. Voy a separar el arreglo')).toBeTruthy();
  const closed = await screen.findByRole('region', { name: 'Cerrados' });
  fireEvent.click(within(closed).getByRole('button', { name: /Corregir CI del PR/ }));
  expect(onSelect).toHaveBeenCalledWith('ci');
  expect(within(screen.getByRole('region', { name: 'En curso' })).getByText('Implementar paridad')).toBeTruthy();
  expect(screen.getByText(/Pide a Reva en el chat/)).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Cerrados' }));
  expect(within(closed).queryByRole('button', { name: /Corregir CI del PR/ })).toBeNull();
});

it('permite reintentar si falla la carga de los encargos', async () => {
  const list = vi.spyOn(agentApi, 'agentTasksList').mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ queues: [], tasks: [] });
  render(<AgentBotPanel profile={profile} chats={chats} sessionId="home" now={NOW}
    onSelect={vi.fn()} onNewChat={vi.fn()} onSettings={vi.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent(/encargos/);
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(list).toHaveBeenCalledTimes(2);
});

it('filtra los chats y crea uno nuevo desde la pestaña Chats', async () => {
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ queues: [], tasks: [] });
  const onNewChat = vi.fn();
  const onSelect = vi.fn();
  render(
    <AgentBotPanel
      profile={profile}
      chats={chats}
      sessionId="home"
      now={NOW}
      onSelect={onSelect}
      onNewChat={onNewChat}
      onSettings={vi.fn()}
    />,
  );

  fireEvent.click(screen.getByRole('tab', { name: 'Chats' }));
  const panel = screen.getByRole('tabpanel');
  expect(
    within(panel)
      .getByRole('button', { name: /Home Chat/ })
      .getAttribute('aria-current'),
  ).toBe('true');
  expect(within(panel).getAllByText('3d')).toHaveLength(2);

  fireEvent.change(screen.getByRole('textbox', { name: 'Buscar chats de Reva' }), { target: { value: 'corregir' } });
  expect(within(panel).queryByText('Home Chat')).toBeNull();
  fireEvent.click(within(panel).getByRole('button', { name: /Corregir CI/ }));
  expect(onSelect).toHaveBeenCalledWith('ci');

  fireEvent.click(screen.getByRole('button', { name: 'Nuevo chat' }));
  expect(onNewChat).toHaveBeenCalled();
});

const provider = (id: string, label: string, extra: Partial<ConnectionProviderSpec>): ConnectionProviderSpec => ({
  id,
  label,
  description: `Usa ${label}`,
  docs: '',
  auth_type: 'oauth_pkce',
  requires_client_secret: false,
  scopes: [],
  redirect_hint: '',
  provider: id,
  configured: true,
  connected: false,
  ...extra,
});

it('cambia el acceso a un conector sobre la lista permitida o la de bloqueadas', () => {
  expect(withConnectorAccess({ tools: null, tools_deny: ['x'] }, ['a', 'b'], false)).toEqual({
    tools: null,
    tools_deny: ['x', 'a', 'b'],
  });
  expect(withConnectorAccess({ tools: null, tools_deny: ['a', 'x'] }, ['a'], true)).toEqual({
    tools: null,
    tools_deny: ['x'],
  });
  expect(withConnectorAccess({ tools: ['x'] }, ['a'], true)).toEqual({ tools: ['x', 'a'], tools_deny: [] });
  expect(withConnectorAccess({ tools: ['x', 'a'] }, ['a'], false)).toEqual({ tools: ['x'], tools_deny: [] });
});

it('distingue una consulta fallida de una cuenta sin conectores', async () => {
  vi.spyOn(connectionsApi, 'connectionsProviders').mockResolvedValue({ providers: [], categories: [] });
  vi.spyOn(agentApi, 'agentToolsList').mockResolvedValue({ tools: [] });
  vi.spyOn(mcpApi, 'mcpServersList').mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ servers: [] });
  render(<AgentBotConnectors profile={profile} onOpenComplementos={vi.fn()} onProfileSaved={vi.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('consultar los conectores');
  expect(screen.queryByText('Añadir un conector')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByText('Añadir un conector')).toBeVisible();
});

it('lista los conectores del agente, bloquea uno y lleva a reconectar el que lo necesita', async () => {
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ queues: [], tasks: [] });
  vi.spyOn(connectionsApi, 'connectionsProviders').mockResolvedValue({
    providers: [
      provider('github', 'GitHub', { connected: true, account: 'octo' }),
      provider('slack', 'Slack', { state: 'reauth_required' }),
      provider('google', 'Google', {}),
    ],
    categories: [],
  });
  vi.spyOn(mcpApi, 'mcpServersList').mockResolvedValue({ servers: [] });
  vi.spyOn(agentApi, 'agentToolsList').mockResolvedValue({
    tools: [
      { name: 'github_workflow_runs', gated: false, kind: 'native', providers: ['github'] },
      { name: 'slack_post', gated: true, kind: 'native', providers: ['slack'] },
    ],
  });
  const saved = { ...profile, tools_deny: ['github_workflow_runs'] };
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  const onOpenComplementos = vi.fn();
  const onProfileSaved = vi.fn();
  render(
    <AgentBotPanel
      profile={profile}
      chats={chats}
      sessionId="home"
      now={NOW}
      onSelect={vi.fn()}
      onNewChat={vi.fn()}
      onSettings={vi.fn()}
      onOpenComplementos={onOpenComplementos}
      onProfileSaved={onProfileSaved}
    />,
  );

  fireEvent.click(screen.getByRole('tab', { name: 'Conectores' }));
  const list = await screen.findByRole('region', { name: 'Conectores' });
  expect(within(list).getByText('octo')).toBeTruthy();
  expect(within(list).queryByText('Google')).toBeNull();

  const toggle = within(list).getByRole('switch', { name: 'Permitir a Reva usar GitHub' });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(toggle);
  await waitFor(() => expect(onProfileSaved).toHaveBeenCalledWith(saved));
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'reva', tools: null, tools_deny: ['github_workflow_runs'] }),
  );

  fireEvent.click(within(list).getByRole('button', { name: 'Reconectar' }));
  expect(onOpenComplementos).toHaveBeenCalledWith('slack');
});

it('encola un ensayo de la versión del flujo, sin programar ninguna ejecución', async () => {
  const save = vi.spyOn(agentApi, 'agentTasksSave').mockResolvedValue({} as Awaited<ReturnType<typeof agentApi.agentTasksSave>>);
  render(<AgentBotPanel profile={{ ...profile, workflow_template: {
    version: 3, title: 'Revisar entrega', dependencies: [{ key: 'fuente', kind: 'file', label: 'Documento local' }],
    steps: ['Revisa la fuente'], sample: 'Ejemplo ficticio', criterion: 'Identifica los campos faltantes.',
  } }} chats={[chat('home', 'Chat')]} sessionId="home" now={NOW} onSelect={vi.fn()} onNewChat={vi.fn()} onSettings={vi.fn()} />);
  expect(screen.getByText(/fuente: Documento local/)).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Ensayar sin escrituras' }));
  await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({
    session_id: 'home', kind: 'queue', content: 'Ejemplo ficticio',
    procedure_id: `portable-workflow:${profile.id}`, procedure_version: 3,
  }));
});
