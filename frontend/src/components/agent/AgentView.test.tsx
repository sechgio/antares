import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentApproval, type AgentInboxItem, type AgentMessage, type AgentPanel, type AgentPermissionMode, type AgentReasoningEffort, type AgentSession } from '../../api/agentApi';
import { aiProvidersApi, type AiProviderSpec } from '../../api/aiProvidersApi';
import { mcpApi } from '../../api/mcpApi';
import AgentView, { reuseMessages } from './AgentView';
import { clearTranscriptCache } from './transcriptCache';

const { addToast, confirm, loadedPanels } = vi.hoisted(() => ({
  addToast: vi.fn(), confirm: vi.fn(), loadedPanels: new Set<'browser' | 'tasks'>(),
}));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm }) }));
vi.mock('./AgentBrowserPanel', (importOriginal) => {
  loadedPanels.add('browser');
  return importOriginal();
});
vi.mock('./ScheduledTasksPanel', (importOriginal) => {
  loadedPanels.add('tasks');
  return importOriginal();
});

type Snapshot = Awaited<ReturnType<typeof agentApi.agentMessagesList>>;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function agentUpdates() {
  const listeners = new Set<(method: string, params: unknown) => void>();
  vi.spyOn(window.electronAPI, 'onNotify').mockImplementation((callback) => {
    listeners.add(callback);
    return () => { listeners.delete(callback); };
  });
  return (method = 'agent.changed', params: unknown = { session_id: 's1' }) => {
    for (const listener of [...listeners]) listener(method, params);
  };
}

const session: AgentSession = {
  id: 's1', title: 'Primera', provider: 'local', model: 'prueba',
  created_at: 1, updated_at: 1, last_error: null,
};
const empty: Snapshot = { messages: [], running: false, pending_approvals: [] };

async function openBotHistory(name: string) {
  const toggle = await screen.findByRole('button', { name: `Historial de ${name}` });
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
  return within(screen.getByRole('group', { name: `Historial de ${name}` }));
}

function searchBots(query: string) {
  if (!screen.queryByRole('textbox', { name: 'Buscar en Bots' })) {
    fireEvent.click(screen.getByRole('button', { name: 'Buscar en Bots' }));
  }
  const search = screen.getByRole('textbox', { name: 'Buscar en Bots' });
  fireEvent.change(search, { target: { value: query } });
  return search;
}

async function findChat(title: string, bot?: string) {
  if (bot) return (await openBotHistory(bot)).findByRole('button', { name: title });
  searchBots(title);
  const results = await screen.findByRole('group', { name: 'Historial de Antares' });
  return within(results).findByRole('button', { name: title });
}

async function clickChat(title: string, bot?: string) {
  const chat = await findChat(title, bot);
  await act(async () => { fireEvent.click(chat); });
}

it('muestra el estado de un encargo dirigido y permite volver entre conversaciones', async () => {
  const peer = { ...session, id: 's2', title: 'Revisor' };
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session, peer] });
  vi.spyOn(agentApi, 'agentMessagesList').mockImplementation(async (id) => ({
    ...empty,
    messages: [{
      role: 'assistant', notice: true, ts: 1,
      content: id === session.id ? 'Encargo enviado a Revisor' : 'Encargo recibido de Primera',
      handoff: {
        task_id: 'queue-id', peer_session_id: id === session.id ? peer.id : session.id, status: 'to_verify',
      },
    }],
  }));
  render(<AgentView />);
  await clickChat('Primera');
  expect(await screen.findByText('Encargo enviado a Revisor')).toBeInTheDocument();
  expect(screen.getByText('Por verificar')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Abrir conversación' }));
  expect(await screen.findByText('Encargo recibido de Primera')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Abrir conversación' }));
  expect(await screen.findByText('Encargo enviado a Revisor')).toBeInTheDocument();
});

it.each(['normal', 'verbose'])('mantiene el plan interno en la vista %s y en el menú', async (view) => {
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [{
    id: 'revisor', name: 'Revisor', description: '', instructions: '', starter: '', tools: null,
  }] });
  localStorage.setItem('antares-agent-transcript-view', view);
  const step = 'Contrastar el anexo';
  const plan = { goal: 'Revisar el informe', steps: [{ title: step, status: 'in_progress' as const }] };
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty,
    running: true,
    plan,
    messages: [{
      role: 'assistant', content: 'Informe revisado', ts: 1,
      tool_calls: [{ id: 'plan', name: 'task_plan', params: plan, status: 'done', gated: false }],
    }],
  });
  render(<AgentView />);
  await clickChat('Primera');
  expect(await screen.findByText('Informe revisado')).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Plan del agente' })).not.toBeInTheDocument();
  expect(screen.queryByText(step)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Opciones de la conversación' }));
  const menu = screen.getByRole('menu', { name: 'Opciones de la conversación' });
  expect(within(menu).queryByRole('menuitem', { name: /ver plan|ocultar plan/i })).not.toBeInTheDocument();
});

function openComposerOptions() {
  const options = screen.getByRole('button', { name: 'Opciones del mensaje' });
  if (options.getAttribute('aria-expanded') === 'false') fireEvent.click(options);
}

function editComposer(composer: HTMLElement, value: string, caret = value.length) {
  const text = document.createTextNode(value);
  composer.replaceChildren(text);
  composer.focus();
  document.getSelection()?.collapse(text, caret);
  fireEvent.input(composer);
}

it.each(['Opciones de la respuesta', 'Opciones de la conversación'])('ramifica desde %s usando el mensaje guardado', async (name) => {
  const branch = { ...session, id: 'branch', title: 'Rama de Primera' };
  const fork = vi.spyOn(agentApi, 'agentSessionFork').mockResolvedValue({ session: branch });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty, messages: [{ id: 8, role: 'assistant', content: 'Elige azul', ts: 123 }],
  });
  render(<AgentView />);
  await clickChat('Primera');
  await screen.findByText('Elige azul');
  fireEvent.click(screen.getByRole('button', { name }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Ramificar conversación' }));
  expect(fork).toHaveBeenCalledExactlyOnceWith('s1', 8);
  await waitFor(() => expect(agentApi.agentMessagesList).toHaveBeenCalledWith('branch'));
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
});

it('avisa del archivo creado antes de editar y reenviar en una rama', async () => {
  const branch = { ...session, id: 'corrected', title: 'Rama de Primera' };
  const fork = vi.spyOn(agentApi, 'agentSessionFork').mockResolvedValue({ session: branch });
  vi.spyOn(agentApi, 'agentEditPreview').mockResolvedValue({ revision: 'review', attachments: false, effects: [
    { name: 'fs_write', path: 'informe.txt', status: 'done', undo: { available: true, kind: 'delete' } },
    { name: 'mail_send', status: 'done' },
  ] });
  vi.spyOn(agentApi, 'agentMessagesList').mockImplementation(async id => id === 's1'
    ? { ...empty, messages: [{ role: 'user', id: 4, content: 'Crea el informe', ts: 5 }] } : empty);
  render(<AgentView />);
  await clickChat('Primera');
  await screen.findByText('Crea el informe');
  fireEvent.click(screen.getByRole('button', { name: 'Opciones de tu mensaje' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Editar y reenviar' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Editar y reenviar' }));
  expect(await dialog.findByText(/informe.txt/)).toBeInTheDocument();
  expect(dialog.getByText(/Se puede deshacer/)).toBeInTheDocument();
  expect(dialog.getByText(/Sin opción de deshacer/)).toBeInTheDocument();
  expect(fork).not.toHaveBeenCalled();
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Solo resume' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Reenviar en una rama' }));
  await waitFor(() => expect(agentApi.agentMessageSend).toHaveBeenCalledWith('corrected', 'Solo resume', expect.any(String), []));
  expect(fork).toHaveBeenCalledWith('s1', 4, 'review');
});

it('trae la respuesta lateral al borrador sin enviarla', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty, messages: [{ id: 1, role: 'assistant', content: 'Azul', ts: 1 }],
  });
  const ask = vi.spyOn(agentApi, 'agentSideChat').mockResolvedValue({ answer: 'Combina con @blanco', truncated: false });
  render(<AgentView />);
  await clickChat('Primera');
  await screen.findByText('Azul');
  const input = screen.getByRole('textbox', { name: 'Mensaje para el agente' });
  editComposer(input, 'Borrador');
  fireEvent.click(screen.getByRole('button', { name: 'Opciones de la conversación' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Chat lateral' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Pregunta lateral' }), { target: { value: '¿Con qué combina?' } });
  fireEvent.click(screen.getByRole('button', { name: 'Preguntar' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Traer al chat principal' }));
  expect(ask).toHaveBeenCalledWith('s1', '¿Con qué combina?');
  expect(input).toHaveTextContent('Borrador');
  expect(input).toHaveTextContent('Combina con ＠blanco');
  expect(screen.queryByLabelText('Pregunta lateral')).toBeNull();
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
});

it('cita una selección de tabla sin perder el borrador', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, messages: [
    { role: 'assistant', id: 12, ts: 1, content: '| Producto | Precio |\n| --- | --- |\n| Pan | 22 |\n| Café | 30 |' },
  ] });
  render(<AgentView />);
  await clickChat('Primera');
  const row = await screen.findByRole('row', { name: /Pan.*22/ });
  const input = screen.getByRole('textbox', { name: 'Mensaje para el agente' });
  editComposer(input, 'Comprueba esto');
  const range = document.createRange();
  const region = screen.getByRole('region', { name: 'Tabla de la respuesta' });
  expect(region).toContainElement(row);
  range.selectNodeContents(region);
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(range);
  fireEvent(document, new Event('selectionchange'));
  fireEvent.click(await screen.findByRole('button', { name: 'Citar' }));
  expect(screen.getByRole('group', { name: 'Mensaje citado' })).toHaveTextContent('Producto | Precio / Pan | 22 / Café | 30');
  expect(input).toHaveTextContent('Comprueba esto');
  expect(input).toHaveFocus();
  expect(screen.queryByRole('button', { name: 'Citar' })).toBeNull();
});

it('responde al mensaje elegido y permite quitar la cita sin perder el borrador', async () => {
  const content = 'Revisé los datos de @bot:revisor.';
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty, messages: [{ id: 8, role: 'assistant', content, ts: 1 }],
  });
  render(<AgentView />);
  await clickChat('Primera');
  await screen.findByText(content);
  const input = screen.getByRole('textbox', { name: 'Mensaje para el agente' });
  const reply = screen.getByRole('button', { name: 'Responder a este mensaje' });
  editComposer(input, 'Verifica el segundo dato.');
  fireEvent.click(reply);
  expect(input).toHaveFocus();
  expect(input).toHaveTextContent('Verifica el segundo dato.');
  expect(screen.getByRole('group', { name: 'Mensaje citado' })).toHaveTextContent(content);
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Quitar cita' }));
  expect(input).toHaveFocus();
  expect(input).toHaveTextContent('Verifica el segundo dato.');
  expect(screen.queryByRole('group', { name: 'Mensaje citado' })).not.toBeInTheDocument();

  fireEvent.click(reply);
  const transport = 'Verifica el segundo dato.\n\n> En respuesta a Antares: Revisé los datos de ＠bot:revisor.';
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith(session.id, transport, expect.any(String), []);
  expect(screen.queryByRole('group', { name: 'Mensaje citado' })).not.toBeInTheDocument();
});

it('abre adjuntos y referencias en el visor sin enviar mensajes al agente', async () => {
  vi.spyOn(agentApi, 'agentFileInfo').mockResolvedValue({ files: [
    { resource: 'notas.txt', exists: true, name: 'notas.txt', size: 4, mtime_ms: 1 },
    { resource: 'ejemplo.xlsx', exists: false },
  ] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty,
    messages: [{ role: 'assistant', content: '[Notas](attachment:notas.txt) y ejemplo.xlsx', ts: 1 }],
    context: { modules: [], accounts: [], files: [{ path: 'C:\\datos.xlsx', folder: false }] },
  });
  vi.spyOn(agentApi, 'agentAttach').mockResolvedValue({ attachments: [{ id: 'a1', name: 'informe.pdf', kind: 'files' }] });
  const preview = vi.spyOn(agentApi, 'agentFilePreview').mockResolvedValue({ kind: 'text', name: 'notas.txt', size: 4, text: 'Vista local', truncated: false });
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  const notes = await screen.findByRole('button', { name: 'Previsualizar Notas' });
  expect(screen.queryByRole('button', { name: 'Previsualizar ejemplo.xlsx' })).toBeNull();
  expect(screen.queryByText(/attachment:/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Panel del agente' }));
  expect(screen.getByRole('tab', { name: 'Cambios' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar panel del agente' }));
  expect(screen.queryByRole('tab', { name: 'Cambios' })).toBeNull();
  await act(async () => {
    fireEvent.click(notes);
    await vi.dynamicImportSettled();
  });
  expect(await screen.findByText('Vista local')).toBeInTheDocument();
  const selection = document.createRange();
  selection.selectNodeContents(screen.getByText('Vista local'));
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(selection);
  fireEvent(document, new Event('selectionchange'));
  fireEvent.click(await screen.findByRole('button', { name: 'Citar' }));
  const quote = screen.getByRole('group', { name: 'Mensaje citado' });
  expect(quote).toHaveTextContent('Vista previa');
  expect(quote).toHaveTextContent('Vista local');
  fireEvent.click(screen.getByRole('button', { name: 'Quitar cita' }));
  expect(preview).toHaveBeenLastCalledWith('s1', { kind: 'resource', resource: 'notas.txt' }, 0, 0);
  expect(screen.queryByRole('button', { name: 'Previsualizar datos.xlsx' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Archivos y accesos' }));
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Archivos y accesos' })).getByRole('button', { name: 'Previsualizar datos.xlsx' }));
  await waitFor(() => expect(preview).toHaveBeenLastCalledWith('s1', { kind: 'resource', resource: 'C:\\datos.xlsx' }, 0, 0));
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar archivos y accesos' }));
  openComposerOptions();
  await act(async () => { fireEvent.click(screen.getByLabelText('Adjuntar archivos')); });
  fireEvent.click(screen.getByRole('button', { name: 'Previsualizar informe.pdf' }));
  await waitFor(() => expect(preview).toHaveBeenLastCalledWith('s1', { kind: 'attachment', id: 'a1', name: 'informe.pdf' }, 0, 0));
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('Cerrar vista previa'));
  expect(screen.queryByLabelText('Vista previa de archivo')).toBeNull();
});
const suggestionProvider: AiProviderSpec = {
  id: 'local', label: 'Local', description: '', docs: '', editable_base_url: false, default_base_url: '', default_model: 'prueba',
  provider: 'openai', configured: true, has_key: true, key_masked: null, base_url: '', needs_key: false,
};
const availableTools = [
  { name: 'flows_list', kind: 'backend' as const, gated: false, enabled: true },
  { name: 'db_clear', kind: 'backend' as const, gated: true, enabled: true },
];
const scrollToDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
const scrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  addToast.mockClear();
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  vi.spyOn(aiProvidersApi, 'aiProvidersList').mockResolvedValue({ providers: [] });
  vi.spyOn(agentApi, 'agentToolsList').mockResolvedValue({ tools: [] });
  vi.spyOn(agentApi, 'agentInboxList').mockResolvedValue({ needs_you: [], suggestions: [] });
  vi.spyOn(mcpApi, 'mcpServersList').mockResolvedValue({ servers: [] });
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [] });
  vi.spyOn(agentApi, 'agentSessionsList').mockResolvedValue({ sessions: [session] });
  vi.spyOn(agentApi, 'agentMessageSend').mockResolvedValue({ accepted: true });
  vi.spyOn(agentApi, 'agentMessageStatus').mockResolvedValue({ status: 'missing' });
  vi.spyOn(agentApi, 'agentPolicyGet').mockResolvedValue({ rules: {}, audit: [] });
});

afterEach(() => {
  clearTranscriptCache();
  vi.useRealTimers();
  if (scrollToDescriptor) Object.defineProperty(HTMLElement.prototype, 'scrollTo', scrollToDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
  if (scrollIntoViewDescriptor) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scrollIntoViewDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

it('permite desactivar y volver a activar el ajuste global de suspensión desde Opciones de Bots', async () => {
  vi.spyOn(agentApi, 'agentSettingsGet').mockResolvedValue({ keep_awake: true });
  const save = vi.spyOn(agentApi, 'agentSettingsSet').mockImplementation(async (keep_awake) => ({ keep_awake }));
  render(<AgentView />);
  fireEvent.click(screen.getByRole('button', { name: 'Opciones de Bots' }));
  const setting = await screen.findByRole('checkbox', { name: 'Mantener el equipo despierto para los Bots' });
  await waitFor(() => expect(setting).toBeEnabled());
  expect(setting).toBeChecked();
  fireEvent.click(setting);
  await waitFor(() => expect(setting).not.toBeChecked());
  expect(save).toHaveBeenLastCalledWith(false);
  fireEvent.click(setting);
  await waitFor(() => expect(setting).toBeChecked());
  expect(save).toHaveBeenLastCalledWith(true);
});

it('usa la vista del bot desde el historial y al restaurar una sesión del modo anterior', async () => {
  const profile = { id: 'revisor', name: 'Revisor', description: '', instructions: '', starter: '', tools: null, created_at: 1, updated_at: 1 };
  localStorage.setItem('antares-agent-session', session.id);
  localStorage.setItem('antares-agent-session-entry', 'conversation');
  localStorage.setItem('antares-agent-transcript-view', 'thinking');
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [profile] });
  vi.spyOn(agentApi, 'agentSessionsList').mockResolvedValue({
    sessions: [{ ...session, profile: { id: profile.id, name: profile.name } }],
  });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty,
    messages: [{ role: 'assistant', content: 'Listo', reasoning: 'Cadena interna', ts: 1 }],
  });
  const { unmount } = render(<AgentView />);
  expect(await screen.findByText('Listo')).toBeVisible();
  expect(screen.queryByText('Cadena interna')).not.toBeInTheDocument();

  expect(screen.queryByRole('region', { name: 'Conversaciones' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Primera' })).not.toBeInTheDocument();
  await clickChat('Primera', 'Revisor');
  expect(screen.queryByText('Cadena interna')).not.toBeInTheDocument();

  fireEvent.click(screen.getByLabelText('Abrir conversación con Revisor'));
  expect(screen.queryByText('Cadena interna')).not.toBeInTheDocument();
  expect(screen.getByText('Listo')).toBeVisible();
  const menu = screen.getByRole('button', { name: 'Opciones de la conversación' });
  fireEvent.click(menu);
  expect(screen.queryByRole('menuitemradio', { name: /Pensamiento/ })).not.toBeInTheDocument();
  expect(screen.getByRole('menuitemradio', { name: /Normal/ })).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(menu);

  unmount();
  render(<AgentView />);
  expect(await screen.findByText('Listo')).toBeVisible();
  expect(screen.queryByText('Cadena interna')).not.toBeInTheDocument();
});

it('permite adjuntar directamente cuando la última respuesta indica que falta el archivo', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentSessionsList').mockResolvedValue({ sessions: [session] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, messages: [
    { role: 'user', content: 'Lee precios.csv', ts: 1 },
    { role: 'assistant', content: 'No encontré el archivo solicitado.', ts: 2, missing_file: true, outcome: 'requiere_accion' },
  ] });
  const attach = vi.spyOn(agentApi, 'agentAttach').mockResolvedValue({
    attachments: [{ id: 'precios', name: 'precios.csv', kind: 'files' }],
  });
  render(<AgentView />);
  const button = await screen.findByRole('button', { name: 'Adjuntar el archivo' });
  await act(async () => { fireEvent.click(button); });
  expect(attach).toHaveBeenCalledWith('files');
  expect(button).not.toBeInTheDocument();
});

it('cambia de Normal a Detallado y vuelve en el chat del Bot', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentSessionsList').mockResolvedValue({
    sessions: [{ ...session, profile: { id: 'revisor', name: 'Revisor' } }],
  });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, messages: [
    { role: 'assistant', content: 'Reviso el informe.', ts: 1,
      tool_calls: [
        { id: 'read', name: 'fs_read', params: { path: 'informe.txt' }, status: 'done', gated: false },
        { id: 'open', name: 'cua_launch_app', params: { app: 'winword' }, status: 'failed', gated: true,
          result: '{"error":"No se pudo abrir Word"}' },
      ] },
    { role: 'assistant', content: 'Listo', reasoning: 'Cadena interna', ts: 2 },
  ], pending_approvals: [{ id: 'approval', session_id: session.id, call_id: 'clear', method: 'db_clear', params: {},
    status: 'pending', created_at: 2, decided_at: null }] });
  const { unmount } = render(<AgentView />);
  expect(await screen.findByText('Reviso el informe.')).toBeVisible();
  expect(screen.queryByText(/por revisar/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Revisar y confirmar' })).toBeVisible();
  expect(screen.queryByText('informe.txt')).not.toBeInTheDocument();
  expect(screen.queryByText(/No se pudo abrir Word/)).not.toBeInTheDocument();

  const menu = screen.getByRole('button', { name: 'Opciones de la conversación' });
  fireEvent.click(menu);
  const normal = screen.getByRole('menuitemradio', { name: /Normal/ });
  expect(normal).toHaveAttribute('aria-checked', 'true');
  expect(normal).toHaveTextContent('Mensajes y archivos');
  fireEvent.click(screen.getByRole('menuitemradio', { name: /Detallado/ }));
  expect(screen.getByText('informe.txt')).toBeVisible();
  expect(screen.getByText(/No se pudo abrir Word/)).toBeVisible();
  expect(screen.queryByText('Cadena interna')).not.toBeInTheDocument();
  fireEvent.click(menu);
  fireEvent.click(screen.getByRole('menuitemradio', { name: /Normal/ }));
  expect(screen.queryByText('informe.txt')).not.toBeInTheDocument();

  unmount();
  render(<AgentView />);
  expect(await screen.findByText('Reviso el informe.')).toBeVisible();
  expect(screen.getByText('Listo')).toBeVisible();
  expect(screen.queryByText('informe.txt')).not.toBeInTheDocument();
  expect(screen.queryByText(/por revisar/)).not.toBeInTheDocument();
});

it('abre el agente personal con su propio modelo y sin acción de eliminar', async () => {
  const profile = { id: 'antares-personal', primary: true, name: 'Asistente personal', description: '',
    instructions: 'Ayuda', starter: '', tools: null, model: { provider: 'local', model: 'especial' }, created_at: 1, updated_at: 1 };
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  vi.mocked(agentApi.agentProfilesList).mockResolvedValue({ profiles: [profile] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const create = vi.spyOn(agentApi, 'agentSessionCreate').mockResolvedValue({ session: { ...session, ...profile.model } });
  render(<AgentView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Opciones de Asistente personal' }));
  expect(screen.queryByRole('menuitem', { name: 'Eliminar bot' })).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Nueva conversación' })); });
  expect(create).toHaveBeenCalledExactlyOnceWith({ ...profile.model, profile_id: profile.id });
});

it('crea el agente y abre su conversación sin enviar mensajes ni duplicarla al editar', async () => {
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const profile = { id: 'revisor', name: 'Revisor', color: '#0E7490', description: '', instructions: 'Revisa informes', starter: '', tools: null, created_at: 1, updated_at: 1 };
  vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile });
  const create = vi.spyOn(agentApi, 'agentSessionCreate').mockResolvedValue({ session: { ...session, profile: { id: profile.id, name: profile.name } } });
  render(<AgentView />);
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'Crear agente' }));
  const editor = within(await screen.findByRole('dialog', { name: 'Crear agente' }));
  fireEvent.change(editor.getByLabelText('Nombre del agente'), { target: { value: profile.name } });
  fireEvent.change(editor.getByLabelText('Indicaciones del agente'), { target: { value: profile.instructions } });
  fireEvent.click(editor.getByRole('button', { name: 'Cambiar avatar' }));
  fireEvent.click(editor.getByRole('radio', { name: 'Color Verde' }));
  await act(async () => { fireEvent.click(editor.getByRole('button', { name: 'Crear y chatear' })); });
  expect(create).toHaveBeenCalledExactlyOnceWith({ provider: 'local', model: 'prueba', profile_id: profile.id });
  expect(screen.queryByRole('dialog', { name: 'Crear agente' })).not.toBeInTheDocument();
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Opciones de Revisor' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Configurar bot' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(create).toHaveBeenCalledTimes(1);
});

it('permite cancelar, editar y crear una propuesta de agente desde el historial', async () => {
  vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({ skills: [
    { id: 'b'.repeat(24), name: 'informe-tecnico', description: 'Redacta informes' },
    { id: 'd'.repeat(24), name: 'otro-informe', description: 'Analiza informes', review_status: 'pending' },
  ], library: '', warnings: [], truncated: false });
  vi.mocked(agentApi.agentToolsList).mockResolvedValue({ tools: [
    { name: 'file_read', kind: 'backend', gated: false },
    { name: 'skills_read', kind: 'backend', gated: false },
    { name: 'shell_run', kind: 'backend', gated: true },
  ] });
  const proposal = { id: 'a'.repeat(64), name: 'Revisor', description: 'Revisa informes', instructions: 'Señala datos faltantes.' };
  const profile = { ...proposal, id: 'revisor', name: 'Revisor técnico', starter: '', tools: null, created_at: 1, updated_at: 1 };
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  const list = vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [] });
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, messages: [{
    id: 1, role: 'assistant', content: 'Tengo una propuesta.', ts: 1,
    tool_calls: [{ id: 'offer', name: 'profile_propose', params: {}, gated: false, status: 'done',
      result: JSON.stringify({ profile_proposal: proposal }) }],
  }] });
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile });
  const create = vi.spyOn(agentApi, 'agentSessionCreate').mockResolvedValue({
    session: { ...session, id: 'profile-chat', profile: { id: profile.id, name: profile.name } },
  });
  const { unmount } = render(<AgentView />);
  const card = within(await screen.findByRole('region', { name: 'Propuesta de agente' }));
  expect(card.getByText(proposal.description)).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(card.getByRole('button', { name: 'Revisar y crear' }));
  const editor = within(await screen.findByRole('dialog', { name: 'Crear agente' }));
  expect(editor.getByLabelText('Indicaciones del agente')).toHaveValue(proposal.instructions);
  expect(editor.getByText(/Leer un archivo autorizado,/)).toBeVisible();
  const recommended = await editor.findByRole('switch', { name: 'informe-tecnico' });
  expect(recommended).toBeChecked();
  expect(editor.queryByText('otro-informe')).toBeNull();
  fireEvent.click(recommended);
  expect(recommended).not.toBeChecked();
  expect(editor.getByLabelText('Indicaciones del agente')).toHaveValue(proposal.instructions);
  fireEvent.click(editor.getByRole('button', { name: 'Cancelar' }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(card.getByRole('button', { name: 'Revisar y crear' }));
  const reopened = within(await screen.findByRole('dialog', { name: 'Crear agente' }));
  fireEvent.change(reopened.getByLabelText('Nombre del agente'), { target: { value: profile.name } });
  fireEvent.click(reopened.getByRole('button', { name: 'Crear agente' }));
  await card.findByText('Agente creado');
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    proposal_id: proposal.id, name: profile.name, description: proposal.description, instructions: proposal.instructions,
    tools: ['file_read', 'skills_read'], skill_ids: ['b'.repeat(24)],
  }));
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(card.getByRole('button', { name: 'Abrir agente' }));
  await waitFor(() => expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ profile_id: profile.id })));

  unmount();
  localStorage.setItem('antares-agent-session', session.id);
  list.mockResolvedValue({ profiles: [], accepted_proposals: { [proposal.id]: profile.id } });
  render(<AgentView />);
  const restored = within(await screen.findByRole('region', { name: 'Propuesta de agente' }));
  expect(await restored.findByText('Agente borrado')).toBeVisible();
  expect(restored.queryByRole('button')).not.toBeInTheDocument();
});

it('guarda el agente sin proveedor y muestra el perfil sin intentar abrir un chat', async () => {
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const profile = { id: 'revisor', name: 'Revisor', description: '', instructions: 'Revisa informes', starter: '', tools: null, created_at: 1, updated_at: 1 };
  vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile });
  const create = vi.spyOn(agentApi, 'agentSessionCreate');
  render(<AgentView />);
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'Crear agente' }));
  const editor = within(await screen.findByRole('dialog', { name: 'Crear agente' }));
  fireEvent.change(editor.getByLabelText('Nombre del agente'), { target: { value: profile.name } });
  fireEvent.change(editor.getByLabelText('Indicaciones del agente'), { target: { value: profile.instructions } });
  await act(async () => { fireEvent.click(editor.getByRole('button', { name: 'Crear agente' })); });
  expect(create).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Opciones de Revisor' })).toBeInTheDocument();
  expect(addToast).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
});

it.each([
  { used: 150000, text: null },
  { used: 170000, text: /usó el 85 % de su presupuesto diario/ },
  { used: 200000, text: /agotó su presupuesto diario/ },
])('avisa del presupuesto diario del agente a partir del 80 %: $used', async ({ used, text }) => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [] });
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, token_budget: { limit: 200000, used } });
  render(<AgentView />);
  await waitFor(() => expect(list).toHaveBeenCalled());
  await act(async () => {});
  if (text) expect(await screen.findByText(text)).toBeInTheDocument();
  else expect(screen.queryByText(/presupuesto diario/)).not.toBeInTheDocument();
});

it.each([
  { options: { remember: true }, payload: { approval_id: 'a1', remember: true } },
  { options: { grantApp: true }, payload: { approval_id: 'a1', grant_app: true } },
  { options: {}, payload: { approval_id: 'a1' } },
])('conserva separados los permisos de dominio y aplicación: $options', async ({ options, payload }) => {
  const invoke = vi.spyOn(window.electronAPI, 'invoke').mockResolvedValue({});
  await agentApi.agentApprove('a1', options);
  expect(invoke).toHaveBeenCalledWith('agent_approve', payload);
});

it('busca skills, comandos y archivos en el mismo menú y permite adjuntar con +', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, context: {
    modules: [], accounts: [], files: [{ path: 'C:/trabajo/informe.xlsx', folder: false }, { path: 'C:/trabajo', folder: true }],
  } });
  vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({
    skills: [{ id: '1'.repeat(24), name: 'ventas', description: 'Revisa el total' }], warnings: [], library: '', truncated: false,
  });
  vi.spyOn(agentApi, 'agentMemoryList').mockResolvedValue({ items: [] });
  const attach = vi.spyOn(agentApi, 'agentAttach').mockResolvedValue({ attachments: [] });
  render(<AgentView />);
  await act(async () => {});
  const input = screen.getByLabelText('Mensaje para el agente');
  editComposer(input, '/');
  expect(await screen.findByRole('option', { name: /ventas.*Revisa el total/ })).toBeVisible();
  expect(screen.getByRole('option', { name: /entregables/ })).toBeVisible();
  editComposer(input, '@');
  expect(screen.getByRole('option', { name: /Carpeta · C:/ })).toBeVisible();
  fireEvent.click(screen.getByRole('option', { name: /Archivo · C:.*informe.xlsx/ }));
  expect(input.textContent).toContain('C:/trabajo/informe.xlsx');
  editComposer(input, '+');
  fireEvent.click(screen.getByRole('option', { name: /Adjuntar carpeta/ }));
  expect(attach).toHaveBeenCalledWith('folder');
  fireEvent.click(screen.getByRole('button', { name: 'Opciones del mensaje' }));
  fireEvent.click(screen.getByRole('button', { name: /Comandos y skills/ }));
  expect(screen.getByRole('option', { name: /ventas.*Revisa el total/ })).toBeVisible();
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
});

it('sugiere bots con @ y permite elegir con teclado sin enviar el mensaje', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: ['Revisor de PDFs', 'Redactor'].map((name, index) => ({
    id: `bot-${index}`, name, description: 'Comprueba firmas', instructions: 'Revisa', starter: '', tools: null, created_at: 1, updated_at: 1,
  })) });
  render(<AgentView />);
  await act(async () => {});
  const composer = screen.getByRole('textbox', { name: 'Mensaje para el agente' });
  editComposer(composer, 'Consulta @');
  expect(screen.getByRole('listbox', { name: 'Bots y conectores para mencionar' })).toBeVisible();
  expect(screen.getAllByRole('option', { name: /Comprueba firmas/ })).toHaveLength(2);
  fireEvent.keyDown(composer, { key: 'Enter', isComposing: true });
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  expect(composer.textContent).toBe('Consulta @');
  fireEvent.keyDown(composer, { key: 'ArrowDown' });
  expect(screen.getByRole('option', { name: /Redactor/ })).toHaveAttribute('aria-selected', 'true');
  fireEvent.keyDown(composer, { key: 'Enter' });
  expect(within(composer).getByRole('img', { hidden: true })).toBeVisible();
  expect(within(composer).getByText('Redactor')).toBeVisible();
  expect(composer.textContent).toBe('Consulta Redactor ');
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  editComposer(composer, 'Consulta @Revi');
  expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(1);
  fireEvent.keyDown(composer, { key: 'Escape' });
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  expect(composer.textContent).toBe('Consulta @Revi');
});

it('sugiere conectores y servidores MCP con @ e inserta la mención que habilita sus herramientas', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(mcpApi, 'mcpServersList').mockResolvedValue({ servers: [{
    id: 'srv', name: 'Mi Servidor', transport: 'http', url: 'https://mcp.example.com', command: '', args: [], secret_keys: [], tools_count: 3,
  }] });
  render(<AgentView />);
  await act(async () => {});
  const composer = screen.getByRole('textbox', { name: 'Mensaje para el agente' });
  editComposer(composer, 'Revisa @gma');
  expect(screen.getByRole('option', { name: /Gmail\s*Buscar y leer correos/ })).toHaveAttribute('aria-selected', 'true');
  fireEvent.keyDown(composer, { key: 'Enter' });
  expect(composer.textContent).toBe('Revisa Gmail ');
  expect(within(composer).getByText('Gmail').querySelector('svg')).toBeInTheDocument();
  editComposer(composer, 'Busca con @mi');
  await act(async () => {});
  expect(screen.getByRole('option', { name: /Mi Servidor\s*Servidor MCP · 3 herramientas/ })).toBeVisible();
  fireEvent.keyDown(composer, { key: 'Tab' });
  expect(composer.textContent).toBe('Busca con Mi Servidor ');
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  await act(async () => { fireEvent.keyDown(composer, { key: 'Enter' }); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith(session.id, 'Busca con @mi-servidor', expect.any(String), []);
});

it('muestra como chip con icono un conector escrito a mano, pero no un correo', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  localStorage.setItem('antares-agent-draft:s1', 'Usa @airtable y @gmail con ana@gmail.com');
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(mcpApi, 'mcpServersList').mockResolvedValue({ servers: [{
    id: 'srv', name: 'Airtable', transport: 'http', url: 'https://mcp.airtable.com/mcp', command: '', args: [], secret_keys: [], tools_count: 3,
  }] });
  render(<AgentView />);
  const composer = screen.getByRole('textbox', { name: 'Mensaje para el agente' });
  await waitFor(() => expect(composer.textContent).toBe('Usa Airtable y Gmail con ana@gmail.com'));
  expect(within(composer).getByText('Airtable').querySelector('svg')).toBeInTheDocument();
  expect(localStorage.getItem('antares-agent-draft:s1')).toBe('Usa @airtable y @gmail con ana@gmail.com');
});

it('distingue bots con nombres repetidos y conserva el texto después del cursor', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: ['Revisor', 'Révisor'].map((name, index) => ({
    id: `bot-${index}`, name, description: `Especialidad ${index}`, instructions: 'Revisa', starter: '', tools: null, created_at: 1, updated_at: 1,
  })) });
  render(<AgentView />);
  await act(async () => {});
  const composer = screen.getByRole('textbox', { name: 'Mensaje para el agente' });
  editComposer(composer, 'Pide @ el informe', 6);
  fireEvent.click(screen.getByRole('option', { name: /Especialidad 1/ }));
  expect(composer.textContent).toBe('Pide Révisor  el informe');
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  const mention = within(composer).getByText('Révisor');
  composer.replaceChildren('Pide ', mention, 'el informe');
  fireEvent.input(composer);
  await act(async () => { fireEvent.keyDown(composer, { key: 'Enter' }); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith(session.id, 'Pide @bot:bot-1 el informe', expect.any(String), []);
});

it('quita del mensaje el agente cuya mención se borra del borrador', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [{
    id: 'bot-1', name: 'Revisor', description: '', instructions: 'Revisa', starter: '', tools: null,
    created_at: 1, updated_at: 1,
  }] });
  render(<AgentView />);
  const composer = screen.getByRole('textbox', { name: 'Mensaje para el agente' });
  await waitFor(() => expect(agentApi.agentMessagesList).toHaveBeenCalledWith(session.id));
  editComposer(composer, 'Pide @Rev');
  fireEvent.click(await screen.findByRole('option', { name: /Revisor/ }));
  within(composer).getByText('Revisor').remove();
  fireEvent.input(composer, { inputType: 'deleteContentBackward' });
  expect(within(composer).queryByText('Revisor')).not.toBeInTheDocument();
  await act(async () => { fireEvent.keyDown(composer, { key: 'Enter' }); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith(session.id, 'Pide', expect.any(String), []);
});

it('muestra la mención de un borrador restaurado cuando se carga el perfil', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  localStorage.setItem('antares-agent-draft:s1', 'Consulta @bot:bot-1');
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const profiles = deferred<Awaited<ReturnType<typeof agentApi.agentProfilesList>>>();
  vi.spyOn(agentApi, 'agentProfilesList').mockReturnValue(profiles.promise);
  render(<AgentView />);
  const composer = screen.getByRole('textbox', { name: 'Mensaje para el agente' });
  await waitFor(() => expect(composer.textContent).toBe('Consulta @bot:bot-1'));
  await act(async () => profiles.resolve({ profiles: [{
    id: 'bot-1', name: 'Revisor', description: '', instructions: '', starter: '', tools: null,
    created_at: 1, updated_at: 1,
  }] }));
  expect(within(composer).getByText('Revisor')).toBeVisible();
  expect(within(composer).getByRole('img', { hidden: true })).toBeVisible();
  expect(localStorage.getItem('antares-agent-draft:s1')).toBe('Consulta @bot:bot-1');
});

it('conserva el bot seleccionado en la cola restaurada aunque cambie su nombre', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  const original = { id: 'bot-original', name: 'Revisor', description: '', instructions: 'Revisa', starter: '', tools: null,
    created_at: 1, updated_at: 1 };
  const profiles = vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [original] });
  const view = render(<AgentView />);
  await act(async () => {});
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Consulta @Rev');
  fireEvent.click(screen.getByRole('option', { name: /Revisor/ }));
  openComposerOptions();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Dejar para después' })); });
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  view.unmount();
  profiles.mockResolvedValue({ profiles: [{ ...original, name: 'Archivado' }, { ...original, id: 'bot-replacement' }] });
  list.mockResolvedValue(empty);
  render(<AgentView />);
  await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByTitle('Reintentar el envío pendiente')); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith(session.id, 'Consulta @bot:bot-original', expect.any(String), []);
});

it('agrupa Flujos y Pendiente de ti en una fila al pie de la lista de bots', async () => {
  vi.mocked(agentApi.agentInboxList).mockResolvedValue({ needs_you: [], suggestions: [], pending: [] });
  render(<AgentView />);
  const sidebar = within(await screen.findByRole('complementary', { name: 'Bots' }));
  const agents = sidebar.getByRole('region', { name: 'Agentes' });
  const shortcuts = sidebar.getByRole('group', { name: 'Accesos de Bots' });
  const flows = within(shortcuts).getByRole('button', { name: 'Flujos' });
  const pending = within(shortcuts).getByRole('button', { name: 'Pendiente de ti' });
  expect(sidebar.queryByText('Entregables')).not.toBeInTheDocument();
  expect(sidebar.queryByText('Productividad')).not.toBeInTheDocument();
  expect(agents.compareDocumentPosition(shortcuts)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(flows.compareDocumentPosition(pending)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

  fireEvent.click(flows);
  const gallery = await screen.findByRole('dialog', { name: 'Galería de flujos' });
  fireEvent.click(within(gallery).getByRole('button', { name: 'Cerrar' }));
  expect(gallery).not.toBeInTheDocument();
  fireEvent.click(pending);
  const inbox = await screen.findByRole('dialog', { name: 'Pendiente de ti' });
  fireEvent.click(within(inbox).getByRole('button', { name: 'Cerrar pendientes' }));
  expect(inbox).not.toBeInTheDocument();
});

it('busca bots y chats en un panel sin perder el borrador', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [{
    id: 'revisor', name: 'Revisor de PDFs', description: 'Comprueba firmas', instructions: 'Revisa', starter: '', tools: null,
    created_at: 1, updated_at: 1,
  }] });
  render(<AgentView />);
  await act(async () => {});
  const sidebar = within(screen.getByRole('complementary', { name: 'Bots' }));
  expect(sidebar.queryByRole('group', { name: 'Vistas del agente' })).not.toBeInTheDocument();
  const agents = sidebar.getByRole('region', { name: 'Agentes' });
  expect(within(agents).getByLabelText('Abrir conversación con Revisor de PDFs')).toBeInTheDocument();
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Borrador pendiente');
  fireEvent.click(sidebar.getByRole('button', { name: 'Buscar en Bots' }));
  fireEvent.change(sidebar.getByRole('textbox', { name: 'Buscar en Bots' }), { target: { value: 'firmas' } });
  expect(sidebar.getByLabelText('Abrir conversación con Revisor de PDFs')).toBeInTheDocument();
  expect(sidebar.queryByRole('button', { name: 'Primera' })).not.toBeInTheDocument();
  fireEvent.change(sidebar.getByRole('textbox', { name: 'Buscar en Bots' }), { target: { value: 'Primera' } });
  expect(sidebar.queryByLabelText('Abrir conversación con Revisor de PDFs')).not.toBeInTheDocument();
  const chat = sidebar.getByRole('button', { name: 'Primera' });
  const list = chat.closest('.overflow-y-auto');
  expect(list).toContainElement(within(agents).getByRole('group', { name: 'Historial de Antares' }));
  expect(list).not.toContainElement(within(agents).getByRole('button', { name: 'Bots' }));
  fireEvent.click(sidebar.getByRole('button', { name: 'Cerrar búsqueda' }));
  expect(sidebar.getByLabelText('Abrir conversación con Revisor de PDFs')).toBeInTheDocument();
  expect(screen.getByLabelText('Mensaje para el agente').textContent).toBe('Borrador pendiente');
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
});

it('busca herramientas por etiqueta o nombre y abre solo los grupos con coincidencias', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.mocked(agentApi.agentToolsList).mockResolvedValue({ tools: [
    ...availableTools, { name: 'shell_run', kind: 'backend', gated: true, enabled: false },
  ] });
  const save = vi.spyOn(agentApi, 'agentToolsSet');
  render(<AgentView />);
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'Herramientas del agente' }));
  const panel = within(screen.getByRole('dialog', { name: 'Herramientas del agente' }));
  const search = panel.getByRole('textbox', { name: 'Buscar herramientas' });
  await waitFor(() => expect(search).toHaveFocus());
  const transitions = getComputedStyle(search).transitionProperty.split(',').map((property) => property.trim());
  expect(transitions).toContain('border-color');
  expect(transitions).not.toContain('all');
  expect(transitions).not.toContain('visibility');
  expect(panel.getByText('2 de 3 habilitadas')).toBeInTheDocument();
  fireEvent.change(search, { target: { value: 'PowerShell' } });
  expect(panel.getByRole('switch', { name: 'Habilitar shell_run' })).toHaveAttribute('aria-checked', 'false');
  expect(panel.queryByText('Uso general', { selector: 'summary' })).not.toBeInTheDocument();
  fireEvent.change(search, { target: { value: 'db_clear' } });
  expect(panel.getByRole('switch', { name: 'Habilitar db_clear' })).toBeInTheDocument();
  fireEvent.change(search, { target: { value: 'sin-coincidencias' } });
  expect(panel.getByText(/No hay coincidencias/)).toBeInTheDocument();
  fireEvent.click(panel.getByRole('button', { name: 'Limpiar búsqueda de herramientas' }));
  expect(search).toHaveValue('');
  expect(save).not.toHaveBeenCalled();
});

it('filtra skills y MCP sin instalar ni habilitar capacidades automáticamente', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.mocked(agentApi.agentToolsList).mockResolvedValue({ tools: [
    ...availableTools,
    { name: 'skills_list', kind: 'backend', module: 'agent', gated: false, enabled: false },
    { name: 'skills_read', kind: 'backend', module: 'agent', gated: false, enabled: false },
    { name: 'mcp_library', kind: 'mcp', gated: true, enabled: false },
  ] });
  const save = vi.spyOn(agentApi, 'agentToolsSet');
  render(<AgentView />);
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'Herramientas del agente' }));
  const panel = within(screen.getByRole('dialog', { name: 'Herramientas del agente' }));
  const filters = within(panel.getByRole('group', { name: 'Filtrar herramientas' }));
  fireEvent.click(filters.getByRole('button', { name: 'Skills' }));
  expect(panel.getByRole('switch', { name: 'Habilitar skills_list' })).toHaveAttribute('aria-checked', 'false');
  expect(panel.getAllByRole('switch')).toHaveLength(2);
  expect(panel.getByText(/no instalan skills/)).toBeInTheDocument();
  fireEvent.click(filters.getByRole('button', { name: 'MCP' }));
  expect(panel.getAllByRole('switch')).toHaveLength(1);
  expect(panel.getByRole('switch', { name: 'Habilitar mcp_library' })).toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(filters.getByRole('button', { name: 'Skills' }));
  save.mockResolvedValueOnce({ tools: [] });
  await act(async () => { fireEvent.click(panel.getByRole('switch', { name: 'Habilitar skills_list' })); });
  expect(save).toHaveBeenLastCalledWith('s1', ['flows_list', 'db_clear', 'skills_list']);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'Herramientas del agente' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Herramientas del agente' })).toHaveFocus();
});

it('muestra conversaciones de una sola línea y reserva los avatares de la barra lateral para los agentes', async () => {
  const profile = { id: 'p1', name: 'Reportes', description: 'Prepara informes', instructions: '', starter: '', tools: null, created_at: 1, updated_at: 1 };
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [profile] });
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [
    { ...session, profile: { id: profile.id, name: profile.name }, last_error: 'Proveedor sin conexión' },
    { ...session, id: 's2', title: '' },
  ] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  localStorage.setItem('antares-agent-session', session.id);
  render(<AgentView />);
  const sidebar = screen.getByRole('complementary', { name: 'Bots' });
  const history = await openBotHistory('Reportes');
  const first = history.getByRole('button', { name: 'Primera' });
  expect(first).toHaveAttribute('title', 'Primera');
  expect(first).toHaveAttribute('aria-current', 'page');
  expect(history.queryAllByRole('img')).toHaveLength(0);
  expect(within(sidebar).queryByText(/prueba|local|hace|ahora/)).not.toBeInTheDocument();
  expect(within(sidebar).getByTitle('Proveedor sin conexión')).toBeInTheDocument();
  expect(screen.getByRole('main', { name: 'Conversación del agente' }).querySelector('header svg[role="img"]')).toBeNull();
  expect(within(sidebar).getAllByRole('img')).toHaveLength(1);
  expect(within(sidebar).getByRole('img', { name: 'Reportes' })).toBeInTheDocument();
  const second = await findChat('Conversación');
  await act(async () => { fireEvent.click(second); });
  expect(second).toHaveAttribute('aria-current', 'page');
  expect(agentApi.agentMessagesList).toHaveBeenLastCalledWith('s2');
  fireEvent.click(within(sidebar).getByRole('button', { name: 'Cerrar búsqueda' }));
  expect((await openBotHistory('Reportes')).getByRole('button', { name: 'Primera' })).not.toHaveAttribute('aria-current');
});

it('conserva la búsqueda y el borrado desde las filas compactas', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session, { ...session, id: 's2', title: 'Segunda' }] });
  confirm.mockResolvedValue(true);
  const remove = vi.spyOn(agentApi, 'agentSessionDelete').mockResolvedValue({ deleted: true, id: 's2' });
  render(<AgentView />);
  const sidebar = screen.getByRole('complementary', { name: 'Bots' });
  await findChat('Segunda');
  expect(within(sidebar).queryByRole('button', { name: 'Primera' })).not.toBeInTheDocument();
  expect(within(sidebar).getByRole('button', { name: 'Segunda' })).toBeInTheDocument();
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session] });
  fireEvent.click(within(sidebar).getByRole('button', { name: 'Opciones de Segunda' }));
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Eliminar' })); });
  expect(remove).toHaveBeenCalledExactlyOnceWith('s2');
  expect(within(sidebar).queryByRole('button', { name: 'Segunda' })).not.toBeInTheDocument();
});

it('fija, agrupa, oculta y renombra conversaciones desde el menú contextual', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const profile = { id: 'revisor', name: 'Revisor', description: '', instructions: '', starter: '', tools: null, created_at: 1, updated_at: 1 };
  const first = { ...session, profile };
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [profile] });
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [first, { ...first, id: 's2', title: 'Segunda' }] });
  const rename = vi.spyOn(agentApi, 'agentSessionRename').mockResolvedValue({ session: { ...session, id: 's2', title: 'Marzo' } });
  render(<AgentView />);
  const sidebar = screen.getByRole('complementary', { name: 'Bots' });
  await openBotHistory(profile.name);

  fireEvent.contextMenu(within(sidebar).getByRole('button', { name: 'Segunda' }));
  const menu = within(screen.getByRole('menu', { name: 'Opciones de Segunda' }));
  expect(menu.getAllByRole('menuitem').map((item) => item.textContent?.trim())).toEqual([
    'Cambiar nombre', 'Copiar ID de la conversación', 'Marcar como no leído', 'Organizar', 'Eliminar',
  ]);
  const renameItem = menu.getByRole('menuitem', { name: 'Cambiar nombre' });
  expect(renameItem).toHaveFocus();
  fireEvent.keyDown(renameItem, { key: 'ArrowDown' });
  expect(menu.getByRole('menuitem', { name: 'Copiar ID de la conversación' })).toHaveFocus();

  const organize = menu.getByRole('menuitem', { name: 'Organizar' });
  fireEvent.click(organize);
  const back = menu.getByRole('menuitem', { name: 'Volver' });
  expect(back).toHaveFocus();
  fireEvent.keyDown(back, { key: 'Escape' });
  expect(menu.getByRole('menuitem', { name: 'Cambiar nombre' })).toHaveFocus();
  fireEvent.click(menu.getByRole('menuitem', { name: 'Organizar' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fijar' }));
  expect(within(within(sidebar).getByRole('region', { name: 'Fijados' })).getByRole('button', { name: 'Segunda' })).toBeInTheDocument();

  fireEvent.click(within(sidebar).getByRole('button', { name: 'Opciones de Primera' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Organizar' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Mover a nueva sección' }));
  fireEvent.change(screen.getByLabelText('Nombre de la sección'), { target: { value: 'Clientes' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  expect(within(within(sidebar).getByRole('region', { name: 'Clientes' })).getByRole('button', { name: 'Primera' })).toBeInTheDocument();

  fireEvent.click(within(sidebar).getByRole('button', { name: 'Opciones de Primera' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Organizar' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Ocultar de la barra lateral' }));
  expect(within(sidebar).queryByRole('button', { name: 'Primera' })).not.toBeInTheDocument();
  fireEvent.click(within(sidebar).getByRole('button', { name: 'Ocultos (1)' }));
  expect(within(sidebar).getByRole('button', { name: 'Primera' })).toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem('antares-agent-sidebar') ?? '{}')).toMatchObject({ pinned: ['s2'], hidden: ['s1'], sections: { s1: 'Clientes' } });

  fireEvent.click(within(sidebar).getByRole('button', { name: 'Opciones de Segunda' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Cambiar nombre' }));
  fireEvent.change(screen.getByLabelText('Cambiar nombre'), { target: { value: '  Marzo ' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(rename).toHaveBeenCalledExactlyOnceWith('s2', 'Marzo');
});

it('muestra los bots fuera del límite y los chats plegados al abrir Ocultos', async () => {
  const profiles = Array.from({ length: 7 }, (_, index) => ({
    id: `bot-${index}`, name: `Bot ${index}`, description: '', instructions: 'x', starter: '', tools: null,
    created_at: 1, updated_at: 1,
  }));
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles });
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({
    sessions: [{ ...session, title: 'Chat oculto', profile: profiles[0] }],
  });
  localStorage.setItem('antares-agent-sidebar', JSON.stringify({ hidden: ['bot-6', session.id] }));
  const view = render(<AgentView />);

  const sidebar = within(screen.getByRole('complementary', { name: 'Bots' }));
  const toggle = await sidebar.findByRole('button', { name: 'Ocultos (2)' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(sidebar.queryByLabelText('Abrir conversación con Bot 6')).not.toBeInTheDocument();
  expect(sidebar.queryByRole('button', { name: 'Chat oculto' })).not.toBeInTheDocument();
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const hidden = within(sidebar.getByRole('group', { name: 'Elementos ocultos' }));
  expect(hidden.getByLabelText('Abrir conversación con Bot 6')).toBeVisible();
  expect(hidden.getByRole('button', { name: 'Chat oculto' })).toBeVisible();
  expect(sidebar.queryByRole('button', { name: /^Ver \d+ más$/ })).not.toBeInTheDocument();

  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(sidebar.queryByRole('group', { name: 'Elementos ocultos' })).not.toBeInTheDocument();
  expect(sidebar.queryByLabelText('Abrir conversación con Bot 6')).not.toBeInTheDocument();

  fireEvent.click(toggle);
  fireEvent.click(hidden.getByRole('button', { name: 'Opciones de Bot 6' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Organizar' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Mostrar en la barra lateral' }));
  expect(sidebar.getByRole('button', { name: 'Ocultos (1)' })).toHaveAttribute('aria-expanded', 'true');
  expect(hidden.queryByLabelText('Abrir conversación con Bot 6')).not.toBeInTheDocument();
  expect(sidebar.queryByRole('button', { name: /^Ver \d+ más$/ })).not.toBeInTheDocument();
  expect(sidebar.getByLabelText('Abrir conversación con Bot 6')).toBeVisible();

  view.unmount();
  render(<AgentView />);
  expect(await screen.findByRole('button', { name: 'Ocultos (1)' })).toHaveAttribute('aria-expanded', 'false');
});

it('filtra los no leídos, expande los chats fijados y restaura la lista al quitar el filtro', async () => {
  const profiles = ['Revisor', 'Editor', 'Lector'].map((name) => ({
    id: name, name, description: '', instructions: 'x', starter: '', tools: null, created_at: 1, updated_at: 1,
  }));
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [
    { ...session, id: 'pendiente', title: 'Entrega', profile: profiles[0] },
    { ...session, id: 'leido', title: 'Ayer', profile: profiles[0] },
    { ...session, id: 'oculto', title: 'Privado', profile: profiles[2] },
  ] });
  localStorage.setItem('antares-agent-sidebar', JSON.stringify({
    pinned: ['Revisor'], unread: ['pendiente', 'oculto', 'Editor'], hidden: ['oculto'],
  }));
  render(<AgentView />);
  const sidebar = within(screen.getByRole('complementary', { name: 'Bots' }));
  await sidebar.findByLabelText('Abrir conversación con Lector');
  fireEvent.click(sidebar.getByLabelText('Opciones de Bots'));
  fireEvent.click(await screen.findByLabelText('Solo no leídos'));
  fireEvent.click(sidebar.getByLabelText('Opciones de Bots'));
  expect(sidebar.getByLabelText('Abrir conversación con Editor')).toBeVisible();
  expect(sidebar.queryByLabelText('Abrir conversación con Lector')).toBeNull();
  expect(sidebar.queryByText('Privado')).toBeNull();
  expect(sidebar.queryByText('Ayer')).toBeNull();
  searchBots('Entrega');
  expect(sidebar.queryByLabelText('Abrir conversación con Editor')).toBeNull();
  await act(async () => { fireEvent.click(sidebar.getByRole('button', { name: 'Entrega' })); });
  expect(sidebar.queryByText('Entrega')).toBeNull();
  fireEvent.change(screen.getByRole('textbox', { name: 'Buscar en Bots' }), { target: { value: '' } });
  fireEvent.click(sidebar.getByLabelText('Opciones de Editor'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Marcar como leído' }));
  expect(sidebar.getByText('No hay elementos sin leer.')).toBeVisible();
  expect(sidebar.getByLabelText('Abrir conversación con Revisor')).toBeVisible();
  expect(sidebar.queryByLabelText('Abrir conversación con Editor')).toBeNull();
  fireEvent.click(sidebar.getByRole('button', { name: 'Quitar filtro de no leídos' }));
  expect(sidebar.getByLabelText('Abrir conversación con Lector')).toBeVisible();
  expect(sidebar.queryByText('Entrega')).toBeNull();
  expect(JSON.parse(localStorage.getItem('antares-agent-sidebar') ?? '{}').unread).toEqual(['oculto']);
});

it('marca como no leído y cambia el nombre del agente desde su menú', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const profile = { id: 'revisor', name: 'Revisor', color: '#0E7490', description: '', instructions: 'Revisa informes', starter: '', tools: null, created_at: 1, updated_at: 1 };
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [profile] });
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: { ...profile, name: 'Auditor' } });
  render(<AgentView />);
  const sidebar = screen.getByRole('complementary', { name: 'Bots' });
  fireEvent.click(await within(sidebar).findByRole('button', { name: 'Opciones de Revisor' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Marcar como no leído' }));
  fireEvent.click(within(sidebar).getByRole('button', { name: 'Opciones de Revisor' }));
  expect(screen.getByRole('menuitem', { name: 'Marcar como leído' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Renombrar' }));
  fireEvent.change(screen.getByLabelText('Cambiar nombre del agente'), { target: { value: 'Auditor' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Guardar' })); });
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'revisor', name: 'Auditor', instructions: 'Revisa informes', tools: null }));
  expect(within(sidebar).getByRole('button', { name: 'Opciones de Auditor' })).toBeInTheDocument();
});

it('abre el menú compacto del bot con clic derecho y permite editarlo con teclado', async () => {
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [
    { id: 'revisor', name: 'Revisor', description: '', instructions: 'Revisa informes', starter: '', tools: null, created_at: 1, updated_at: 1 },
  ] });
  render(<AgentView />);
  const row = await screen.findByLabelText('Abrir conversación con Revisor');
  fireEvent.contextMenu(row, { clientX: 210, clientY: 35 });
  const menu = within(screen.getByRole('menu', { name: 'Opciones de Revisor' }));
  expect(menu.getAllByRole('menuitem').map((item) => item.textContent?.trim())).toEqual([
    'Renombrar', 'Configurar bot', 'Nueva conversación', 'Copiar ID del agente',
    'Marcar como no leído', 'Organizar', 'Eliminar bot',
  ]);
  const rename = menu.getByRole('menuitem', { name: 'Renombrar' });
  const settings = menu.getByRole('menuitem', { name: 'Configurar bot' });
  expect(rename).toHaveFocus();
  fireEvent.keyDown(rename, { key: 'ArrowDown' });
  expect(settings).toHaveFocus();
  fireEvent.keyDown(settings, { key: 'Escape' });
  expect(screen.queryByRole('menu', { name: 'Opciones de Revisor' })).not.toBeInTheDocument();
  const trigger = screen.getByRole('button', { name: 'Opciones de Revisor' });
  expect(trigger).toHaveAttribute('data-reveal-on-hover', 'true');
  expect(trigger).toHaveFocus();

  fireEvent.contextMenu(row, { clientX: 210, clientY: 35 });
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Configurar bot' })); });
  const dialog = within(await screen.findByRole('dialog', { name: 'Editar agente Revisor' }));
  expect(dialog.getByLabelText('Nombre del agente')).toHaveValue('Revisor');
  fireEvent.click(dialog.getByRole('button', { name: 'Cancelar' }));
  expect(screen.queryByRole('dialog', { name: 'Editar agente Revisor' })).not.toBeInTheDocument();
});

it('oculta la fila de Antares y permite abrir sus chats desde la búsqueda', async () => {
  render(<AgentView onConfigureProvider={vi.fn()} />);
  const sidebar = screen.getByRole('complementary', { name: 'Bots' });
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  await waitFor(() => expect(agentApi.agentSessionsList).toHaveBeenCalled());
  expect(within(sidebar).queryByRole('button', { name: 'Proveedores' })).not.toBeInTheDocument();
  expect(within(sidebar).queryByText('Nuevo chat')).not.toBeInTheDocument();
  expect(within(sidebar).queryByRole('textbox')).not.toBeInTheDocument();
  expect(within(sidebar).queryByRole('region', { name: 'Conversaciones' })).not.toBeInTheDocument();
  expect(within(sidebar).queryByRole('button', { name: /conversación con Antares/ })).not.toBeInTheDocument();
  expect(within(sidebar).queryByRole('button', { name: 'Historial de Antares' })).not.toBeInTheDocument();
  expect(within(sidebar).queryByRole('button', { name: 'Primera' })).not.toBeInTheDocument();
  const bots = within(within(sidebar).getByRole('region', { name: 'Agentes' }));
  fireEvent.click(bots.getByRole('button', { name: 'Buscar en Bots' }));
  const search = within(sidebar).getByRole('textbox', { name: 'Buscar en Bots' });
  expect(search).toHaveFocus();
  expect(within(sidebar).queryByRole('button', { name: 'Primera' })).not.toBeInTheDocument();
  fireEvent.change(search, { target: { value: 'Sin resultados' } });
  expect(within(sidebar).getByText('Sin resultados para «Sin resultados».')).toBeInTheDocument();
  const chat = await findChat('Primera');
  expect(chat).toBeVisible();
  expect(within(sidebar).queryByRole('button', { name: /conversación con Antares/ })).not.toBeInTheDocument();
  await act(async () => { fireEvent.click(chat); });
  expect(list).toHaveBeenCalledWith(session.id);
  expect(chat).toHaveAttribute('aria-current', 'page');
  expect(within(sidebar).queryByRole('region', { name: /^(Hoy|Anteriores)$/ })).not.toBeInTheDocument();
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(within(sidebar).queryByRole('textbox')).not.toBeInTheDocument();
  expect(within(sidebar).queryByRole('button', { name: 'Primera' })).not.toBeInTheDocument();
});

it('encuentra un chat cuyo bot fue eliminado en una ventana estrecha', async () => {
  const orphan = { ...session, profile: { id: 'eliminado', name: 'Bot anterior' } };
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [orphan] });
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty,
    messages: [{ role: 'assistant', content: 'Historial conservado', ts: 1 }],
  });
  const create = vi.spyOn(agentApi, 'agentSessionCreate');
  vi.stubGlobal('innerWidth', 600);
  try {
    render(<AgentView />);
    expect(screen.queryByRole('complementary', { name: 'Bots' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar barra lateral' }));
    await clickChat('Primera');
    expect(await screen.findByText('Historial conservado')).toBeVisible();
    expect(screen.queryByRole('complementary', { name: 'Bots' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar barra lateral' }));
    expect(await findChat('Primera')).toHaveAttribute('aria-current', 'page');
    expect(create).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('avisa al fallar los perfiles y conserva los marcadores ilegibles de hilos', async () => {
  const key = 'antares.agent.threadReads.v1';
  localStorage.setItem(key, '{"s":"otro formato"}');
  vi.spyOn(agentApi, 'agentProfilesList').mockRejectedValue(new Error('IPC'));
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session] });
  render(<AgentView />);
  await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.objectContaining({
    message: 'No se pudieron cargar los perfiles de los Bots.',
  })));
  expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ message: 'No se pudieron leer los marcadores de los hilos.' }));
  expect(localStorage.getItem(key)).toBe('{"s":"otro formato"}');
  localStorage.removeItem(key);
});

it('cuenta cada hilo una vez, conserva la lectura al volver y permite marcar el Bot entero como leído', async () => {
  const profile = { id: 'a1', name: 'Kai', description: '', instructions: 'x', starter: '', tools: null, created_at: 1, updated_at: 1 };
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [profile] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const notify = agentUpdates();
  const chats = (at: number) => ['Uno', 'Dos', 'Oculto', 'Privado'].map((title) => ({
    ...session, id: title, title, profile, incognito: title === 'Privado', last_reply: { at, text: 'Mensaje' },
  }));
  localStorage.setItem('antares-agent-sidebar', JSON.stringify({ hidden: ['Oculto'] }));
  const list = vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: chats(10) });
  const view = render(<AgentView />);
  await screen.findByLabelText('Abrir conversación con Kai');
  expect(screen.queryByLabelText(/hilos sin leer/)).toBeNull();
  list.mockResolvedValue({ sessions: chats(20) });
  await act(async () => notify('agent.changed', { session_id: 'Dos' }));
  expect(await screen.findByLabelText('2 hilos sin leer de Kai')).toBeVisible();
  fireEvent.click(screen.getByLabelText('Opciones de Bots'));
  fireEvent.click(await screen.findByLabelText('Solo no leídos'));
  fireEvent.click(screen.getByLabelText('Opciones de Bots'));
  const sidebar = within(screen.getByRole('complementary', { name: 'Bots' }));
  await act(async () => { fireEvent.click(sidebar.getByRole('button', { name: 'Uno' })); });
  expect(screen.getByLabelText('1 hilo sin leer de Kai')).toBeVisible();
  expect(sidebar.queryByRole('button', { name: 'Uno' })).toBeNull();
  expect(sidebar.getByRole('button', { name: 'Dos' })).toBeVisible();
  view.unmount();
  render(<AgentView />);
  expect(await screen.findByLabelText('1 hilo sin leer de Kai')).toBeVisible();
  fireEvent.click(screen.getByLabelText('Opciones de Kai'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Marcar como leído' }));
  expect(screen.queryByLabelText('1 hilo sin leer de Kai')).toBeNull();
});

it('muestra la última respuesta y permite plegar y desplegar el historial de un bot', async () => {
  const profile = { id: 'a1', name: 'Kai', description: 'Informes', instructions: 'x', starter: '', tools: null, created_at: 1, updated_at: 1 };
  const reply = { text: '**Informe listo**\nRevisé los [anexos](https://example.org).', at: Date.now() - 45 * 60_000 };
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [profile] });
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [{ ...session, profile, last_reply: reply }] });
  render(<AgentView />);

  const bots = within(screen.getByRole('region', { name: 'Agentes' }));
  await bots.findByText('Informe listo Revisé los anexos.');
  expect(bots.getByText('45m')).toHaveAttribute('datetime', new Date(reply.at).toISOString());
  expect(agentApi.agentSessionsList).toHaveBeenCalledWith(true);
  expect(bots.queryByText('Informes')).not.toBeInTheDocument();
  const history = bots.getByRole('button', { name: 'Historial de Kai' });
  fireEvent.click(history);
  expect(history).toHaveAttribute('aria-expanded', 'true');
  const conversations = within(bots.getByRole('group', { name: 'Historial de Kai' }));
  expect(conversations.getByRole('button', { name: 'Primera' })).toBeVisible();
  expect(conversations.getByRole('button', { name: 'Opciones de Primera' })).toHaveAttribute('data-reveal-on-hover', 'true');
  fireEvent.click(history);
  expect(bots.queryByRole('group', { name: 'Historial de Kai' })).not.toBeInTheDocument();

  const header = bots.getByRole('button', { name: 'Bots' });
  fireEvent.click(header);
  expect(header).toHaveAttribute('aria-expanded', 'false');
  expect(bots.queryByRole('img', { name: 'Kai' })).not.toBeInTheDocument();
  fireEvent.click(header);
  expect(bots.getByRole('img', { name: 'Kai' })).toBeVisible();
});

it('ofrece crear un bot cuando no hay ninguno', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [] });
  render(<AgentView />);
  const agents = within(await screen.findByRole('region', { name: 'Agentes' }));
  expect(await agents.findByText(/Todavía no tienes bots/)).toBeVisible();
  expect(agents.getByRole('button', { name: 'Crear bot' })).toBeVisible();
});

it('no pliega si solo sobraría un agente', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: Array.from({ length: 7 }, (_, index) => ({
    id: `a${index}`, name: `Agente ${index}`, description: '', instructions: 'x', starter: '', tools: null, created_at: 1, updated_at: 1,
  })) });
  render(<AgentView />);
  const agents = within(await screen.findByRole('region', { name: 'Agentes' }));
  await agents.findByRole('img', { name: 'Agente 6' });
  expect(agents.getAllByRole('img')).toHaveLength(7);
  expect(agents.queryByRole('button', { name: /^Ver \d+ más$/ })).not.toBeInTheDocument();
});

function stubAgentListHeight(available: number) {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.querySelector('[data-agent-list-content]') ? available : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (!this.hasAttribute('data-agent-list-content')) return 0;
    const rows = this.querySelectorAll('[aria-label^="Abrir conversación con"]').length;
    return rows * 56 + (this.querySelector('[data-agent-toggle]') ? 32 : 0);
  });
}

it('muestra todos los agentes si caben en el alto disponible', async () => {
  stubAgentListHeight(8 * 56);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: Array.from({ length: 8 }, (_, index) => ({
    id: `a${index}`, name: `Agente ${index}`, description: '', instructions: 'x', starter: '', tools: null, created_at: 1, updated_at: 1,
  })) });
  render(<AgentView />);
  const agents = within(await screen.findByRole('region', { name: 'Agentes' }));
  await agents.findByRole('img', { name: 'Agente 7' });
  expect(agents.getAllByRole('img')).toHaveLength(8);
  expect(agents.queryByRole('button', { name: /^Ver \d+ más$/ })).not.toBeInTheDocument();
});

it('muestra los agentes que caben y despliega el resto con Ver más', async () => {
  stubAgentListHeight(6 * 56 + 32);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: Array.from({ length: 8 }, (_, index) => ({
    id: `a${index}`, name: `Agente ${index}`, description: '', instructions: 'x', starter: '', tools: null, created_at: 1, updated_at: 1,
  })) });
  render(<AgentView />);
  const agents = within(await screen.findByRole('region', { name: 'Agentes' }));
  await agents.findByRole('img', { name: 'Agente 0' });
  expect(agents.getAllByRole('img')).toHaveLength(6);
  expect(agents.queryByRole('img', { name: 'Agente 6' })).not.toBeInTheDocument();
  const more = agents.getByRole('button', { name: 'Ver 2 más' });
  expect(more).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(more);
  expect(agents.getAllByRole('img')).toHaveLength(8);
  fireEvent.click(agents.getByRole('button', { name: 'Ver menos' }));
  expect(agents.getAllByRole('img')).toHaveLength(6);
  fireEvent.click(screen.getByRole('button', { name: 'Buscar en Bots' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Buscar en Bots' }), { target: { value: 'Agente 7' } });
  expect(agents.getByRole('img', { name: 'Agente 7' })).toBeInTheDocument();
  expect(agents.queryByRole('button', { name: /^Ver \d+ más$/ })).not.toBeInTheDocument();
});

it('fija agentes en una cuadrícula y los desfija desde el menú', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [
    { id: 'a1', name: 'Kai', description: 'Informes', instructions: 'x', starter: '', tools: null, created_at: 1, updated_at: 1 },
    { id: 'a2', name: 'Shen', description: 'Fotos', instructions: 'x', starter: '', tools: null, created_at: 1, updated_at: 1 },
  ] });
  render(<AgentView />);
  const agents = within(await screen.findByRole('region', { name: 'Agentes' }));
  const mascot = (await agents.findByRole('img', { name: 'Kai' })).getAttribute('src');
  expect(mascot).toMatch(/orca-bot-mascots\/.*\.webp$/);
  expect(agents.queryByRole('group', { name: 'Agentes fijados' })).not.toBeInTheDocument();

  fireEvent.click(agents.getByRole('button', { name: 'Opciones de Kai' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Organizar' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fijar' }));
  const grid = within(agents.getByRole('group', { name: 'Agentes fijados' }));
  expect(grid.getByRole('img', { name: 'Kai' })).toHaveAttribute('src', mascot);
  expect(grid.queryByText('Informes')).not.toBeInTheDocument();
  expect(grid.queryByRole('img', { name: 'Shen' })).not.toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem('antares-agent-sidebar') ?? '{}')).toMatchObject({ pinned: ['a1'] });

  fireEvent.click(grid.getByRole('button', { name: 'Opciones de Kai' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Organizar' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Desfijar' }));
  expect(agents.queryByRole('group', { name: 'Agentes fijados' })).not.toBeInTheDocument();
});

it('oculta y muestra la barra lateral sin perder la conversación ni el borrador', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty,
    messages: [{ role: 'assistant', content: 'Respuesta conservada', ts: 1 }],
  });
  render(<AgentView />);
  await screen.findByText('Respuesta conservada');
  const composer = screen.getByRole('textbox', { name: 'Mensaje para el agente' });
  editComposer(composer, 'Borrador pendiente');
  fireEvent.click(screen.getByRole('button', { name: 'Ocultar barra lateral' }));
  expect(screen.queryByRole('complementary', { name: 'Bots' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Mostrar barra lateral' })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByText('Respuesta conservada')).toBeVisible();
  expect(composer.textContent).toBe('Borrador pendiente');
  fireEvent.click(screen.getByRole('button', { name: 'Mostrar barra lateral' }));
  expect(await findChat('Primera')).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('button', { name: 'Ocultar barra lateral' })).toHaveAttribute('aria-expanded', 'true');
  expect(composer.textContent).toBe('Borrador pendiente');
});

it('permite ocultar la barra sin conversación activa y Ctrl+K la recupera para buscar', async () => {
  render(<AgentView />);
  expect(await screen.findByLabelText('Bots')).toBeInTheDocument();
  await screen.findByRole('button', { name: 'Buscar en Bots' });
  fireEvent.click(screen.getByRole('button', { name: 'Ocultar barra lateral' }));
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('main'), { key: 'k', ctrlKey: true });
  const sidebar = screen.getByRole('complementary', { name: 'Bots' });
  expect(within(sidebar).getByRole('textbox', { name: 'Buscar en Bots' })).toHaveFocus();
  const hide = screen.getByRole('button', { name: 'Ocultar barra lateral' });
  hide.focus();
  fireEvent.click(hide);
  fireEvent.keyDown(screen.getByRole('main'), { key: 'k', ctrlKey: true });
  expect(within(sidebar).getByRole('textbox', { name: 'Buscar en Bots' })).toHaveFocus();
});

it('regula el razonamiento con los niveles del modelo y lo guarda al soltar', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const reasoning_levels = ['low', 'medium', 'high'] as const;
  const plain = { ...session, id: 's2', title: 'Segunda', reasoning_levels: [] };
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [{ ...session, reasoning_levels: [...reasoning_levels], reasoning_effort: 'xhigh' }, plain] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const save = vi.spyOn(agentApi, 'agentSessionReasoningSet')
    .mockResolvedValueOnce({ session: { ...session, reasoning_levels: [...reasoning_levels], reasoning_effort: 'medium' } });
  render(<AgentView />);
  await act(async () => {});
  openComposerOptions();
  fireEvent.click(screen.getByRole('button', { name: 'Razonamiento: Alto' }));
  const options = screen.getByRole('group', { name: 'Opciones del mensaje' });
  const reasoning = screen.getByRole('dialog', { name: 'Nivel de razonamiento' });
  expect(within(options).getByRole('button', { name: 'Razonamiento: Alto' })).toHaveAttribute('aria-controls', reasoning.id);
  expect(within(reasoning).getByText(session.model)).toBeVisible();
  const slider = within(reasoning).getByRole('slider', { name: 'Nivel de razonamiento' });
  fireEvent.pointerDown(slider);
  expect(options).toBeVisible();
  expect(slider).toHaveAttribute('max', '2');
  fireEvent.change(slider, { target: { value: '1' } });
  expect(slider).toHaveAttribute('aria-valuetext', 'Medio');
  expect(save).not.toHaveBeenCalled();
  await act(async () => { fireEvent.keyUp(slider, { key: 'ArrowLeft' }); });
  expect(save).toHaveBeenCalledWith(session.id, 'medium');
  expect(screen.getByRole('button', { name: 'Razonamiento: Medio' })).toBeEnabled();
  await clickChat('Segunda');
  expect(screen.queryByRole('button', { name: /^Razonamiento:/ })).not.toBeInTheDocument();
});

it('ofrece el nivel máximo cuando el modelo lo admite', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const reasoning_levels = ['high', 'xhigh', 'max'] as const;
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [{ ...session, reasoning_levels: [...reasoning_levels], reasoning_effort: 'high' }] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const save = vi.spyOn(agentApi, 'agentSessionReasoningSet')
    .mockResolvedValueOnce({ session: { ...session, reasoning_levels: [...reasoning_levels], reasoning_effort: 'max' } });
  render(<AgentView />);
  await act(async () => {});
  openComposerOptions();
  fireEvent.click(screen.getByRole('button', { name: 'Razonamiento: Alto' }));
  const slider = within(screen.getByRole('dialog', { name: 'Nivel de razonamiento' })).getByRole('slider', { name: 'Nivel de razonamiento' });
  fireEvent.change(slider, { target: { value: '2' } });
  expect(slider).toHaveAttribute('aria-valuetext', 'Máximo');
  await act(async () => { fireEvent.keyUp(slider, { key: 'ArrowRight' }); });
  expect(save).toHaveBeenCalledWith(session.id, 'max');
  expect(screen.getByRole('button', { name: 'Razonamiento: Máximo' })).toBeEnabled();
});

it('bloquea ambos selectores mientras guarda el esfuerzo y conserva el valor si falla', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  const reasoning_levels: AgentReasoningEffort[] = ['low', 'medium', 'high'];
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [{ ...session, reasoning_levels, reasoning_effort: 'low' }] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const saving = deferred<{ session: AgentSession }>();
  const save = vi.spyOn(agentApi, 'agentSessionReasoningSet').mockReturnValueOnce(saving.promise);
  render(<AgentView />);
  await act(async () => {});
  openComposerOptions();
  fireEvent.click(screen.getByRole('button', { name: 'Razonamiento: Bajo' }));
  const slider = screen.getByRole('slider');
  fireEvent.change(slider, { target: { value: '2' } });
  fireEvent.pointerUp(slider);
  expect(save).toHaveBeenCalledExactlyOnceWith(session.id, 'high');
  expect(screen.getByRole('button', { name: 'Razonamiento: Bajo' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Elegir proveedor y modelo' })).toBeDisabled();
  expect(screen.queryByRole('dialog', { name: 'Nivel de razonamiento' })).not.toBeInTheDocument();
  await act(async () => { saving.reject(new Error('No se pudo guardar el esfuerzo')); });
  expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ message: 'No se pudo guardar el esfuerzo', type: 'error' }));
  expect(screen.getByRole('button', { name: 'Elegir proveedor y modelo' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Razonamiento: Bajo' }));
  expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', 'Bajo');
});

it('cambia los permisos por conversación y conserva el modo si falla el guardado', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const second = { ...session, id: 's2', title: 'Segunda', permission_mode: 'ask' as const };
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session, second] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const saving = deferred<{ session: AgentSession }>();
  const save = vi.spyOn(agentApi, 'agentSessionPermissionsSet')
    .mockReturnValueOnce(saving.promise)
    .mockRejectedValueOnce(new Error('No se pudieron guardar los permisos'));
  render(<AgentView />);
  await act(async () => {});
  openComposerOptions();
  fireEvent.click(screen.getByRole('button', { name: 'Permisos: Aprobar por mí' }));
  const menu = screen.getByRole('menu', { name: 'Permisos del agente' });
  expect(within(menu).getByRole('menuitemradio', { name: /Aprobar por mí/ })).toHaveAttribute('aria-checked', 'true');
  expect(within(menu).queryByText('Permisos · esta conversación')).not.toBeInTheDocument();
  expect(within(menu).getByRole('menuitemradio', { name: 'Solicitar aprobación' })).toHaveAccessibleDescription('Pregunta antes de acciones sensibles y webs');
  expect(within(menu).getByRole('menuitemradio', { name: 'Aprobar por mí' })).toHaveAccessibleDescription(/la web va sola/);
  expect(within(menu).getByRole('menuitemradio', { name: 'Acceso completo' })).toHaveAccessibleDescription('Actúa sin preguntar y puede acceder a todo el equipo con PowerShell. Bloquea y explica lo que requiera confirmación.');
  expect(within(menu).queryByRole('combobox')).not.toBeInTheDocument();
  fireEvent.click(within(menu).getByRole('menuitemradio', { name: /Acceso completo/ }));
  expect(save).toHaveBeenLastCalledWith(session.id, 'full');
  expect(screen.getByRole('button', { name: 'Permisos: Aprobar por mí' })).toBeDisabled();
  await act(async () => { saving.resolve({ session: { ...session, permission_mode: 'full' } }); });
  expect(screen.getByRole('button', { name: 'Permisos: Acceso completo' })).toBeEnabled();
  await clickChat('Segunda');
  expect(screen.getByRole('button', { name: 'Permisos: Solicitar aprobación' })).toBeEnabled();
  await clickChat('Primera');
  fireEvent.click(screen.getByRole('button', { name: 'Permisos: Acceso completo' }));
  await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: /^Solicitar aprobación/ })); });
  expect(screen.getByRole('button', { name: 'Permisos: Acceso completo' })).toBeEnabled();
  expect(addToast).toHaveBeenCalledWith({ message: 'No se pudieron guardar los permisos', type: 'error' });
});

it('muestra la aprobación de archivos aislada y actualiza el chat tras la decisión de Electron', async () => {
  const api = window.electronAPI!;
  const previous = api.agentFileApprovalCardAvailable;
  api.agentFileApprovalCardAvailable = true;
  try {
    localStorage.setItem('antares-agent-session', session.id);
    const notify = agentUpdates();
    const pendingFile: AgentApproval = {
      id: 'file-approval', session_id: session.id, call_id: 'file-call', method: 'fs_write', channel: 'files',
      params: { path: 'nota.txt', content: 'Borrador' }, status: 'pending', created_at: 1, decided_at: null,
    };
    const messages = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, pending_approvals: [pendingFile] });
    const card = vi.spyOn(agentApi, 'agentFileApprovalCard').mockResolvedValue({ opened: true });
    const approve = vi.spyOn(agentApi, 'agentApprove');
    render(<AgentView />);
    expect(await screen.findByRole('button', { name: 'Revisar archivo' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Revisar cambios' })).toBeNull();
    const viewId = card.mock.calls.find(([action]) => action === 'open')?.[1];
    expect(card).toHaveBeenCalledWith('open', viewId, pendingFile.id, session.id);
    messages.mockResolvedValue(empty);
    await act(async () => { notify('agent.file_approval_card', { view_id: viewId }); });
    expect(screen.queryByRole('button', { name: 'Revisar archivo' })).toBeNull();
    expect(card).toHaveBeenCalledWith('close', viewId, pendingFile.id, session.id);
    expect(approve).not.toHaveBeenCalled();
  } finally {
    api.agentFileApprovalCardAvailable = previous;
  }
});

it('permite archivos para este chat y vuelve a preguntar sin cambiar las otras reglas', async () => {
  const rules = { cloud: 'deny' } as const;
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [{ ...session, approval_rules: rules }] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const save = vi.spyOn(agentApi, 'agentSessionRulesSet').mockImplementation(async (_id, next) => ({
    session: { ...session, approval_rules: next }, audit: [],
  }));
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  openComposerOptions();
  const openPermissions = () => fireEvent.click(screen.getByRole('button', { name: /^Permisos: Aprobar por mí/ }));
  openPermissions();
  const allow = screen.getByRole('menuitem', { name: 'Permitir archivos en este chat' });
  expect(allow).toHaveAccessibleDescription('Escritura y edición en ubicaciones autorizadas sin preguntar cada vez.');
  await act(async () => { fireEvent.click(allow); });
  expect(save).toHaveBeenLastCalledWith(session.id, { ...rules, files: 'allow' });
  openPermissions();
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Pedir aprobación para archivos' })); });
  expect(save).toHaveBeenLastCalledWith(session.id, { ...rules, files: 'ask' });
  openPermissions();
  expect(screen.getByRole('menuitem', { name: /^Permitir archivos en este chat/ })).toBeVisible();
});

it.each([
  { rule: 'allow', label: 'Permitir siempre este canal en esta conversación: Nube y conexiones', choice: 'allow' },
  { rule: 'deny', label: 'Bloquear este canal en esta conversación', choice: 'deny' },
] as const)('envía la regla rápida $rule junto con la decisión de la aprobación', async ({ rule, label, choice }) => {
  localStorage.setItem('antares-agent-session', session.id);
  const approval: AgentApproval = {
    id: 'a1', session_id: session.id, call_id: 'c1', method: 'gdrive_upload', params: {},
    status: 'pending', created_at: 1, decided_at: null, channel: 'cloud',
  };
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, pending_approvals: [approval] });
  const approve = vi.spyOn(agentApi, 'agentApprove')
    .mockResolvedValue({ approval: { ...approval, status: 'approved' } });
  const deny = vi.spyOn(agentApi, 'agentDeny')
    .mockResolvedValue({ approval: { ...approval, status: 'denied' } });
  render(<AgentView />);
  await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: label })); });
  const decided = choice === 'allow' ? approve : deny;
  expect(decided).toHaveBeenCalledExactlyOnceWith('a1', { channel: 'cloud', rule });
  expect(choice === 'allow' ? deny : approve).not.toHaveBeenCalled();
  openComposerOptions();
  expect(screen.getByRole('button', { name: /1 regla por canal/ })).toBeInTheDocument();
});

it('no decide la aprobación si falla la decisión con regla rápida', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const approval: AgentApproval = {
    id: 'a1', session_id: session.id, call_id: 'c1', method: 'gdrive_upload', params: {},
    status: 'pending', created_at: 1, decided_at: null, channel: 'cloud',
  };
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, pending_approvals: [approval] });
  const approve = vi.spyOn(agentApi, 'agentApprove');
  const deny = vi.spyOn(agentApi, 'agentDeny').mockRejectedValue(new Error('Sin conexión'));
  render(<AgentView />);
  await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bloquear este canal en esta conversación' })); });
  expect(approve).not.toHaveBeenCalled();
  expect(deny).toHaveBeenCalledWith('a1', { channel: 'cloud', rule: 'deny' });
  expect(addToast).toHaveBeenCalledWith({ message: 'Sin conexión', type: 'error' });
});

it('deshace una acción reversible y refresca su recibo', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const call = {
    id: 'c1', dispatch_id: 'c1@task:t1', name: 'fs_write', params: {}, gated: true, status: 'done' as const,
    result: '{"saved_path":"a.txt"}', channel: 'files' as const, approval_source: 'manual' as const,
    undo: { available: true, kind: 'delete' as const },
  };
  const list = vi.spyOn(agentApi, 'agentMessagesList')
    .mockResolvedValue({ ...empty, messages: [{ role: 'assistant', content: '', ts: 1, tool_calls: [call] }] });
  const undo = vi.spyOn(agentApi, 'agentEffectUndo')
    .mockResolvedValue({ undone: true, path: 'C:\\a.txt', call_id: call.dispatch_id });
  render(<AgentView />);
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'Opciones de la conversación' }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: /Detallado/ }));
  fireEvent.click(screen.getByRole('button', { name: /Deshacer/ }));
  await waitFor(() => expect(undo).toHaveBeenCalledWith(session.id, 'c1@task:t1'));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  expect(addToast).toHaveBeenCalledWith({ message: 'Acción deshecha.', type: 'success' });
});

it('permite navegar los permisos con el teclado y cierra con Escape o un clic fuera', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  render(<AgentView />);
  await act(async () => {});
  openComposerOptions();
  const trigger = screen.getByRole('button', { name: 'Permisos: Aprobar por mí' });
  fireEvent.keyDown(trigger, { key: 'ArrowUp' });
  const selected = screen.getByRole('menuitemradio', { name: /Aprobar por mí/ });
  expect(selected).toHaveFocus();
  fireEvent.keyDown(selected, { key: 'ArrowDown' });
  const full = screen.getByRole('menuitemradio', { name: /Acceso completo/ });
  expect(full).toHaveFocus();
  fireEvent.keyDown(full, { key: 'Escape' });
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.mouseDown(document.body);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it.each(['running', 'approval'])('impide cambiar permisos durante un turno en %s', async (state) => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty, running: state === 'running',
    pending_approvals: state === 'approval' ? [{ id: 'a1', session_id: session.id, call_id: 'c1', method: 'db_clear', params: {}, status: 'pending', created_at: 1, decided_at: null }] : [],
  });
  render(<AgentView />);
  await act(async () => {});
  openComposerOptions();
  const trigger = screen.getByRole('button', { name: 'Permisos: Aprobar por mí' });
  expect(trigger).toBeDisabled();
  fireEvent.click(trigger);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  if (state === 'approval') {
    expect(trigger).toHaveAccessibleDescription('1 por aprobar');
    expect(trigger).toHaveTextContent('1 por aprobar');
  }
});

it.each<{ mode: AgentPermissionMode; label: string }>([
  { mode: 'ask', label: 'Solicitar aprobación' },
  { mode: 'auto', label: 'Aprobar por mí' },
  { mode: 'full', label: 'Acceso completo' },
])('muestra la decisión pendiente del motor sin autoaprobarla en $mode', async ({ mode, label }) => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [{ ...session, permission_mode: mode }] });
  const approval: AgentApproval = {
    id: 'a1', session_id: session.id, call_id: 'c1', method: 'gdrive_upload',
    params: { draft: 'resumen.pdf', folder_id: 'Informes' }, status: 'pending', created_at: 1, decided_at: null,
    context: { account: 'ana@example.com' },
  };
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, pending_approvals: [approval] });
  const approve = vi.spyOn(agentApi, 'agentApprove');
  const deny = vi.spyOn(agentApi, 'agentDeny').mockResolvedValue({ approval: { ...approval, status: 'denied' } });
  const saveMode = vi.spyOn(agentApi, 'agentSessionPermissionsSet');
  render(<AgentView />);
  await act(async () => {});
  openComposerOptions();
  expect(screen.getByRole('button', { name: `Permisos: ${label}` })).toBeDisabled();
  const card = within(screen.getByRole('group', { name: 'Confirmación de acción' }));
  expect(card.getByText('Subir un borrador a Google Drive')).toBeInTheDocument();
  expect(card.getByText('Carpeta remota: Informes')).toBeInTheDocument();
  expect(card.getByText('Cuenta: ana@example.com')).toBeInTheDocument();
  expect(card.getByText('Borrador: resumen.pdf')).toBeInTheDocument();
  expect(approve).not.toHaveBeenCalled();
  expect(deny).not.toHaveBeenCalled();
  expect(saveMode).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(card.getByRole('button', { name: 'Rechazar esta acción' })); });
  expect(deny).toHaveBeenCalledExactlyOnceWith('a1');
  expect(approve).not.toHaveBeenCalled();
  expect(saveMode).not.toHaveBeenCalled();
});

it('guarda las herramientas de la conversación y conserva la selección si falla', async () => {
  vi.mocked(agentApi.agentToolsList).mockResolvedValue({ tools: availableTools });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const set = vi.spyOn(agentApi, 'agentToolsSet')
    .mockResolvedValueOnce({ tools: availableTools.map((tool) => ({ ...tool, enabled: tool.name !== 'db_clear' })) })
    .mockRejectedValueOnce(new Error('No se pudo guardar'))
    .mockResolvedValueOnce({ tools: availableTools });
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  expect(agentApi.agentToolsList).toHaveBeenLastCalledWith('s1');
  fireEvent.click(screen.getByLabelText('Herramientas del agente'));
  fireEvent.click(screen.getByText('Acciones sensibles', { selector: 'summary' }));
  await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Habilitar db_clear' })); });
  expect(set).toHaveBeenLastCalledWith('s1', ['flows_list']);
  expect(screen.getByRole('switch', { name: 'Habilitar db_clear' })).toHaveAttribute('aria-checked', 'false');
  await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Habilitar db_clear' })); });
  expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', message: 'No se pudo guardar' }));
  expect(screen.getByRole('switch', { name: 'Habilitar db_clear' })).toHaveAttribute('aria-checked', 'false');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Restablecer herramientas' })); });
  expect(set).toHaveBeenLastCalledWith('s1', null);
  expect(screen.getByRole('switch', { name: 'Habilitar db_clear' })).toHaveAttribute('aria-checked', 'true');
});

it('descarta una selección guardada tarde al cambiar de conversación', async () => {
  const second = { ...session, id: 's2', title: 'Segunda' };
  const save = deferred<{ tools: typeof availableTools }>();
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session, second] });
  vi.mocked(agentApi.agentToolsList).mockResolvedValue({ tools: availableTools });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentToolsSet').mockReturnValue(save.promise);
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  fireEvent.click(screen.getByLabelText('Herramientas del agente'));
  fireEvent.click(screen.getByText('Acciones sensibles', { selector: 'summary' }));
  fireEvent.click(screen.getByRole('switch', { name: 'Habilitar db_clear' }));
  expect(screen.getByRole('switch', { name: 'Habilitar db_clear' })).toBeDisabled();
  await clickChat('Segunda');
  await act(async () => { save.resolve({ tools: availableTools.map((tool) => ({ ...tool, enabled: false })) }); });
  expect(screen.getByRole('switch', { name: 'Habilitar db_clear' })).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByRole('switch', { name: 'Habilitar db_clear' })).not.toBeDisabled();
});

it('descarta la carga de herramientas de una conversación anterior', async () => {
  const first = deferred<{ tools: typeof availableTools }>();
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session, { ...session, id: 's2', title: 'Segunda' }] });
  vi.mocked(agentApi.agentToolsList).mockImplementation((id) => id === 's1' ? first.promise : Promise.resolve({ tools: availableTools }));
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  await clickChat('Segunda');
  await act(async () => { first.resolve({ tools: availableTools.map((tool) => ({ ...tool, enabled: false })) }); });
  fireEvent.click(screen.getByLabelText('Herramientas del agente'));
  fireEvent.click(screen.getByText('Acciones sensibles', { selector: 'summary' }));
  expect(screen.getByRole('switch', { name: 'Habilitar db_clear' })).toHaveAttribute('aria-checked', 'true');
});

it('descarta la lectura previa al envío y drena la actualización pendiente de la misma sesión', async () => {
  const initial = deferred<Snapshot>();
  const current = deferred<Snapshot>();
  const list = vi.spyOn(agentApi, 'agentMessagesList')
    .mockReturnValueOnce(initial.promise).mockReturnValueOnce(current.promise)
    .mockResolvedValue({ ...empty, messages: [{ role: 'assistant', content: 'Respuesta final', ts: 2 }] });
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  expect(list).toHaveBeenCalledTimes(1);
  vi.useFakeTimers();
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Mensaje nuevo');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledWith('s1', 'Mensaje nuevo', expect.any(String), []);
  await act(async () => { initial.resolve(empty); });
  expect(list).toHaveBeenCalledTimes(2);
  expect(within(screen.getByRole('status', { name: 'Avisos del agente' })).getByText('Trabajando en ello')).toBeInTheDocument();
  await act(async () => {
    current.resolve({ ...empty, running: true, messages: [{ role: 'user', content: 'Mensaje nuevo', ts: 1 }] });
  });
  expect(screen.getByText('Mensaje nuevo')).toBeInTheDocument();
  await act(async () => { vi.advanceTimersByTime(1500); });
  expect(list).toHaveBeenCalledTimes(3);
  expect(screen.getByText('Respuesta final')).toBeInTheDocument();
  expect(screen.queryByText('Trabajando en ello')).not.toBeInTheDocument();
});

it('restaura el historial mientras todavía se cargan los proveedores', async () => {
  const providers = deferred<{ providers: AiProviderSpec[] }>();
  vi.mocked(aiProvidersApi.aiProvidersList).mockReturnValue(providers.promise);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty, messages: [{ role: 'assistant', content: 'Historial restaurado', ts: 1 }],
  });
  localStorage.setItem('antares-agent-session', session.id);

  render(<AgentView />);
  expect(await screen.findByText('Historial restaurado')).toBeVisible();
  expect(screen.queryByText('Cargando conversación…')).not.toBeInTheDocument();
  await act(async () => { providers.resolve({ providers: [] }); });
});

it('vuelve a pedir la lista si la lectura que empezó al navegar falla durante el arranque', async () => {
  const initial = deferred<{ sessions: AgentSession[] }>();
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty, messages: [{ role: 'assistant', content: 'Historial recuperado', ts: 1 }],
  });
  localStorage.setItem('antares-agent-session', session.id);

  render(<AgentView getInitialSessions={() => initial.promise} />);
  expect(agentApi.agentSessionsList).not.toHaveBeenCalled();
  await act(async () => { initial.reject(new Error('El backend todavía se está iniciando')); });

  expect(await screen.findByText('Historial recuperado')).toBeVisible();
  expect(agentApi.agentSessionsList).toHaveBeenCalledExactlyOnceWith(true);
  expect(addToast).not.toHaveBeenCalled();
});

it('muestra el historial antes de cargar el navegador o los encargos programados', async () => {
  vi.spyOn(agentApi, 'agentFileInfo').mockResolvedValue({ files: [
    { resource: 'resumen.html', exists: true, name: 'resumen.html', size: 10, mtime_ms: 1 },
  ] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty, messages: [{ role: 'assistant', content: 'Historial restaurado\n\nAbrí **resumen.html**.', ts: 1 }],
  });
  vi.spyOn(agentApi, 'agentBrowser').mockResolvedValue({
    open: false, url: '', title: '', loading: false, can_go_back: false, can_go_forward: false,
    docked: true, user_control: false,
  });
  localStorage.setItem('antares-agent-session', session.id);

  render(<AgentView />);
  expect(await screen.findByText('Historial restaurado')).toBeVisible();
  expect(loadedPanels.size).toBe(0);

  fireEvent.click(screen.getByRole('button', { name: 'Navegador del agente' }));
  const browser = await screen.findByRole('complementary', { name: 'Navegador del agente' });
  const conversation = screen.getByRole('main', { name: 'Conversación del agente' });
  const browserContainer = browser.parentElement!;
  vi.spyOn(conversation, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 700));
  vi.spyOn(browserContainer, 'getBoundingClientRect').mockReturnValue(new DOMRect(800, 0, 600, 700));
  fireEvent.resize(window);
  await waitFor(() => expect(browserContainer.style.maxWidth).toBe('1080px'));
  fireEvent.click(within(browser).getByRole('button', { name: 'Cerrar el navegador' }));
  expect(browser).not.toBeInTheDocument();
  expect(loadedPanels.has('tasks')).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: 'Encargos programados' }));
  const tasks = await screen.findByRole('dialog', { name: 'Encargos programados' });
  fireEvent.click(within(tasks).getByRole('button', { name: 'Cerrar encargos programados' }));
  expect(tasks).not.toBeInTheDocument();
  expect(screen.getByText('Historial restaurado')).toBeVisible();

  const open = vi.spyOn(agentApi, 'agentFileOpenHtml').mockResolvedValueOnce({ opened: true })
    .mockRejectedValueOnce(new Error('El archivo ya no existe o no está autorizado'));
  const link = await screen.findByRole('button', { name: 'Abrir resumen.html en el navegador' });
  fireEvent.click(link);
  fireEvent.click(link);
  const panel = await screen.findByRole('complementary', { name: 'Navegador del agente' });
  expect(open).toHaveBeenCalledExactlyOnceWith(session.id, 'resumen.html');
  fireEvent.click(within(panel).getByRole('button', { name: 'Cerrar el navegador' }));
  expect(panel).not.toBeInTheDocument();
  fireEvent.click(link);
  await waitFor(() => expect(addToast).toHaveBeenCalledWith({ type: 'error', message: 'El archivo ya no existe o no está autorizado' }));
  expect(screen.queryByRole('complementary', { name: 'Navegador del agente' })).toBeNull();
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
});

it('abre otro chat sin esperar una lectura anterior y revalida el historial recordado al volver', async () => {
  const second = { ...session, id: 's2', title: 'Segunda' };
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session, second] });
  const first = deferred<Snapshot>();
  const next = deferred<Snapshot>();
  const fresh = deferred<Snapshot>();
  const snapshot = (content: string): Snapshot => ({
    ...empty, messages: [{ role: 'assistant', content, ts: 1 }],
  });
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockImplementation((id) =>
    id === session.id ? first.promise : next.promise,
  );
  render(<AgentView />);
  fireEvent.click(await findChat('Primera'));
  expect(screen.getByText('Cargando conversación…')).toBeVisible();
  fireEvent.click(await findChat('Segunda'));
  expect(list).toHaveBeenCalledWith(second.id);
  await act(async () => { next.resolve(snapshot('Historial de la segunda')); });
  expect(screen.getByText('Historial de la segunda')).toBeVisible();

  await act(async () => { first.resolve(snapshot('Respuesta tardía de la primera')); });
  expect(screen.queryByText('Respuesta tardía de la primera')).not.toBeInTheDocument();
  list.mockImplementation((id) =>
    id === session.id ? Promise.resolve(snapshot('Historial de la primera')) : fresh.promise,
  );
  fireEvent.click(await findChat('Primera'));
  expect(await screen.findByText('Historial de la primera')).toBeVisible();
  fireEvent.click(await findChat('Segunda'));
  expect(screen.getByText('Historial de la segunda')).toBeVisible();
  expect(screen.queryByText('Historial de la primera')).not.toBeInTheDocument();
  await act(async () => { fresh.resolve(snapshot('Historial actualizado')); });
  expect(screen.getByText('Historial actualizado')).toBeVisible();
});

it('muestra una línea de actividad sin trazas en Normal y permite volver desde Detallado', async () => {
  vi.useFakeTimers();
  const profile = { id: 'revisor', name: 'Revisor', color: '#0E7490', description: '', instructions: '', starter: '', tools: null, created_at: 1, updated_at: 1 };
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [profile] });
  vi.spyOn(agentApi, 'agentSessionsList').mockResolvedValue({ sessions: [{ ...session, profile: { id: profile.id, name: profile.name } }] });
  localStorage.setItem('antares-agent-session', session.id);
  const update = agentUpdates();
  const assistant = { role: 'assistant', content: '', ts: 1 } as const;
  const call = { id: 'c', status: 'running', gated: true } as const;
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true,
    messages: [{ ...assistant, reasoning: 'Cadena privada', partial: true }] });
  render(<AgentView />);
  await act(async () => {});
  const transcript = within(screen.getByRole('region', { name: 'Mensajes' }));
  const firstStatus = transcript.getByText('Trabajando en ello');
  expect(firstStatus).toBeVisible();
  expect(firstStatus).toHaveClass('agent-activity-label');
  const sidebarAvatar = within(screen.getByLabelText('Abrir conversación con Revisor')).getByRole('img', { name: 'Revisor' });
  const workingAvatar = transcript.getByAltText('Revisor');
  expect(workingAvatar).toHaveAttribute('src', sidebarAvatar.getAttribute('src'));
  expect(workingAvatar.style.backgroundColor).toBe(sidebarAvatar.style.backgroundColor);
  expect(workingAvatar).toHaveAttribute('data-working', 'true');
  expect(sidebarAvatar).not.toHaveAttribute('data-working', 'true');
  expect(screen.queryByText('Cadena privada')).not.toBeInTheDocument();

  list.mockResolvedValue({ ...empty, running: true, messages: [{ ...assistant,
    tool_calls: [{ ...call, name: 'fs_search', params: { query: 'informe.txt' } }],
  }] });
  await act(async () => { update(); });
  expect(transcript.getAllByText('Buscando el archivo')).toHaveLength(1);
  const searchStatus = transcript.getByText('Buscando el archivo');
  expect(firstStatus).not.toBeInTheDocument();
  expect(searchStatus).toHaveClass('agent-activity-label');
  expect(transcript.getByAltText('Revisor')).toBe(workingAvatar);
  expect(screen.queryByText('informe.txt')).not.toBeInTheDocument();
  await act(async () => { update(); });
  expect(transcript.getByText('Buscando el archivo')).toBe(searchStatus);

  list.mockResolvedValue({ ...empty, running: true, messages: [{ ...assistant,
    tool_calls: [{ ...call, name: 'shell_run', params: { command: 'npm test' }, result: '{"stdout":"Salida interna"}' }],
  }] });
  await act(async () => { update(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
  expect(transcript.getAllByText('Ejecutando algunos comandos')).toHaveLength(1);
  expect(screen.queryByText('npm test')).not.toBeInTheDocument();
  expect(screen.queryByText('Salida interna')).not.toBeInTheDocument();
  expect(screen.queryByRole('log')).not.toBeInTheDocument();

  const menu = screen.getByRole('button', { name: 'Opciones de la conversación' });
  fireEvent.click(menu);
  fireEvent.click(screen.getByRole('menuitemradio', { name: /Detallado/ }));
  const activity = transcript.getByRole('button', { name: /Ejecutando algunos comandos/ });
  expect(activity).toHaveAttribute('aria-expanded', 'false');
  expect(transcript.queryByText('npm test')).not.toBeInTheDocument();
  expect(transcript.queryByRole('log')).not.toBeInTheDocument();
  fireEvent.click(activity);
  expect(screen.getByRole('log', { name: 'Salida de npm test' })).toBeInTheDocument();
  fireEvent.click(activity);
  expect(screen.queryByRole('log')).not.toBeInTheDocument();
  expect(transcript.queryByText('Trabajando en ello')).not.toBeInTheDocument();
  fireEvent.click(menu);
  fireEvent.click(screen.getByRole('menuitemradio', { name: /Normal/ }));
  expect(screen.queryByRole('log')).not.toBeInTheDocument();
  expect(transcript.getByText('Ejecutando algunos comandos')).toBeVisible();

  list.mockResolvedValue({ ...empty, running: true, messages: [{ ...assistant, content: 'Encontré el informe', partial: true }] });
  await act(async () => { update(); });
  expect(transcript.getByText('Encontré el informe')).toBeVisible();
  expect(transcript.getByAltText('Revisor')).toHaveAttribute('data-working', 'true');
  list.mockResolvedValue({ ...empty, running: true, messages: [{ ...assistant, content: 'Encontré el informe',
    tool_calls: [{ ...call, name: 'fs_search', params: { query: 'anexo.txt' } }],
  }] });
  await act(async () => { update(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
  expect(transcript.getByText('Buscando el archivo')).toBeVisible();
  list.mockResolvedValue({ ...empty, messages: [{ ...assistant, content: 'El informe está en Documentos.' }] });
  await act(async () => { update(); });
  expect(transcript.getByText('El informe está en Documentos.')).toBeVisible();
  expect(transcript.queryByText('Trabajando en ello')).not.toBeInTheDocument();
  expect(transcript.queryByAltText('Revisor')).not.toBeInTheDocument();
});

it('anuncia qué espera el agente y recupera el estado de trabajo al reanudar', async () => {
  vi.useFakeTimers();
  localStorage.setItem('antares-agent-session', session.id);
  const update = agentUpdates();
  const runningCall = (name: string, params: Record<string, unknown>) => ({ ...empty, running: true, messages: [{
    role: 'assistant' as const, content: '', ts: 1, tool_calls: [{ id: name, name, params, gated: false, status: 'running' as const }],
  }] });
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(runningCall('wait_event', {
    kind: 'file', path: 'informe-privado.txt',
  }));
  render(<AgentView />);
  await act(async () => {});
  const transcript = within(screen.getByRole('region', { name: 'Mensajes' }));
  expect(transcript.getByText('Esperando un archivo')).toBeVisible();
  expect(screen.getByRole('status', { name: 'Avisos del agente' })).toHaveTextContent('Esperando un archivo');
  expect(screen.queryByText(/informe-privado/)).not.toBeInTheDocument();

  list.mockResolvedValue(runningCall('wait_event', { kind: '__proto__' }));
  await act(async () => { update(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
  expect(transcript.getByText('Esperando un evento')).toBeVisible();

  list.mockResolvedValue(runningCall('fs_read', {}));
  await act(async () => { update(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
  expect(transcript.getByText('Leyendo el archivo')).toBeVisible();
});

it('no aplica running=false de una lectura antigua mientras el envío sigue pendiente', async () => {
  const initial = deferred<Snapshot>();
  const send = deferred<{ accepted: boolean }>();
  vi.spyOn(agentApi, 'agentMessagesList').mockReturnValueOnce(initial.promise).mockResolvedValue({ ...empty, running: true });
  vi.mocked(agentApi.agentMessageSend).mockReturnValue(send.promise);
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Mensaje nuevo');
  fireEvent.click(screen.getByLabelText('Enviar'));
  await act(async () => { initial.resolve(empty); });
  expect(within(screen.getByRole('status', { name: 'Avisos del agente' })).getByText('Trabajando en ello')).toBeInTheDocument();
  await act(async () => { send.resolve({ accepted: true }); });
});

it('mantiene el turno activo cuando un sondeo termina antes de que se acepte el envío', async () => {
  const send = deferred<{ accepted: boolean }>();
  const poll = deferred<Snapshot>();
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValueOnce(empty)
    .mockReturnValueOnce(poll.promise).mockResolvedValue({ ...empty, running: true });
  vi.mocked(agentApi.agentMessageSend).mockReturnValue(send.promise);
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  vi.useFakeTimers();
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Mensaje nuevo');
  fireEvent.click(screen.getByLabelText('Enviar'));
  await act(async () => { vi.advanceTimersByTime(1500); });
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => { poll.resolve(empty); });
  expect(within(screen.getByRole('status', { name: 'Avisos del agente' })).getByText('Trabajando en ello')).toBeInTheDocument();
  await act(async () => { send.resolve({ accepted: true }); });
});

it('un envío pendiente en otra sesión no descarta los mensajes de la sesión seleccionada', async () => {
  const second = { ...session, id: 's2', title: 'Segunda' };
  const send = deferred<{ accepted: boolean }>();
  const snapshot = deferred<Snapshot>();
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session, second] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValueOnce(empty)
    .mockReturnValueOnce(snapshot.promise).mockResolvedValue(empty);
  vi.mocked(agentApi.agentMessageSend).mockReturnValue(send.promise);
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Mensaje nuevo');
  fireEvent.click(screen.getByLabelText('Enviar'));
  await clickChat('Segunda');
  await act(async () => { send.resolve({ accepted: true }); });
  await act(async () => {
    snapshot.resolve({ ...empty, messages: [{ role: 'assistant', content: 'Mensaje de segunda', ts: 1 }] });
  });
  expect(screen.getByText('Mensaje de segunda')).toBeInTheDocument();
});

it('aplica un tramo consecutivo en vivo y reconcilia al perder una revisión', async () => {
  const notify = agentUpdates();
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValueOnce({
    ...empty, revision: 10, running: true, messages: [{ id: 1, role: 'user', content: 'Hola', ts: 1 }],
  }).mockResolvedValue({
    ...empty, revision: 14, messages: [
      { id: 2, role: 'user', content: 'Hola', ts: 1 },
      { id: 3, role: 'assistant', content: 'Terminada', ts: 2 },
    ],
  });
  render(<AgentView />);
  await screen.findByText('Hola');
  const partial = { role: 'assistant', content: 'En vivo', partial: true, ts: 2 };
  await act(async () => notify('agent.changed', { session_id: session.id, revision: 11, partial }));
  expect(screen.getByText('En vivo')).toBeInTheDocument();
  await act(async () => notify('agent.changed', {
    session_id: session.id, revision: 12, partial: { ...partial, content: 'En vivo, actualizado' },
  }));
  expect(screen.getByText('En vivo, actualizado')).toBeInTheDocument();
  expect(screen.queryByText('En vivo')).not.toBeInTheDocument();
  expect(list).toHaveBeenCalledTimes(1);
  await act(async () => notify('agent.changed', { session_id: session.id, revision: 14, partial }));
  expect(await screen.findByText('Terminada')).toBeInTheDocument();
  expect(screen.queryByText('En vivo, actualizado')).not.toBeInTheDocument();
  expect(screen.getByText('Hola').closest('[data-entry-ids]')).toHaveAttribute('data-entry-ids', '2');
});

it.each([12, 13])('reconcilia el texto vivo recibido durante una lectura con la revisión %i', async (snapshotRevision) => {
  const notify = agentUpdates();
  const reading = deferred<Snapshot>();
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList')
    .mockResolvedValueOnce({ ...empty, revision: 10, running: true })
    .mockReturnValueOnce(reading.promise)
    .mockResolvedValue({ ...empty, revision: 14, messages: [{ role: 'assistant', content: 'Recuperado', ts: 2 }] });
  render(<AgentView />);
  await act(async () => {});
  await act(async () => notify('agent.changed', { session_id: session.id, revision: 11 }));
  const partial = { role: 'assistant', content: 'Texto en vivo', partial: true, ts: 2 };
  await act(async () => notify('agent.changed', { session_id: session.id, revision: 14, partial }));
  await act(async () => reading.resolve({ ...empty, revision: snapshotRevision, running: true }));
  if (snapshotRevision === 13) {
    expect(screen.getByText('Texto en vivo')).toBeVisible();
    expect(list).toHaveBeenCalledTimes(2);
  } else {
    expect(screen.getByText('Recuperado')).toBeVisible();
    expect(screen.queryByText('Texto en vivo')).not.toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(3);
  }
});

it('reutiliza la identidad de los mensajes que no cambian entre snapshots', () => {
  const before: AgentMessage[] = [
    { id: 1, role: 'user', content: 'Hola', ts: 1 },
    { id: 2, role: 'assistant', content: 'Respuesta', ts: 2 },
  ];
  const snapshot = (): AgentMessage[] => before.map((message) => ({ ...message }));
  expect(reuseMessages(before, snapshot())).toBe(before);
  const grown: AgentMessage[] = [...snapshot(), { id: 3, role: 'assistant', content: 'Nueva', ts: 3 }];
  const merged = reuseMessages(before, grown);
  expect(merged).not.toBe(before);
  expect(merged[0]).toBe(before[0]);
  expect(merged[1]).toBe(before[1]);
  expect(merged[2]).toBe(grown[2]);
  const edited = snapshot().map((message, index) => (index === 1 ? { ...message, content: 'Editada' } : message));
  const partial = reuseMessages(before, edited);
  expect(partial[0]).toBe(before[0]);
  expect(partial[1]).not.toBe(before[1]);
});

it('reutiliza un mensaje con el mismo relevo y lo reemplaza si cambia su estado', () => {
  const message: AgentMessage = {
    id: 1,
    role: 'assistant',
    content: 'Entrega',
    ts: 1,
    handoff: { task_id: 'task-1', peer_session_id: 's2', status: 'pending' },
  };
  const previous = [message];
  const copied: AgentMessage = {
    ...message,
    handoff: { task_id: 'task-1', peer_session_id: 's2', status: 'pending' },
  };
  expect(reuseMessages(previous, [copied])).toBe(previous);

  const updated: AgentMessage = {
    ...copied,
    handoff: { task_id: 'task-1', peer_session_id: 's2', status: 'delivered' },
  };
  expect(reuseMessages(previous, [updated])[0]).toBe(updated);
});

it('busca mensajes fuera de la última página, navega al resultado y vuelve', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty, before: 25, messages: [{ id: 25, role: 'user', content: 'Reciente', ts: 25 }],
  });
  const history = vi.spyOn(agentApi, 'agentMessagesAround').mockResolvedValue({
    before: null, messages: [{ id: 12, role: 'assistant', content: 'Respuesta antigua', ts: 12 }],
  });
  vi.spyOn(agentApi, 'agentMessagesSearch').mockResolvedValue({
    matches: [{ id: 12, ts: 12, text: 'Resultado de búsqueda' }], truncated: false,
  });
  render(<AgentView />);
  await screen.findByText('Reciente');
  expect(screen.queryByRole('button', { name: 'Buscar mensajes' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Opciones de la conversación' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Buscar mensajes' }));
  fireEvent.change(screen.getByLabelText('Texto que buscas'), { target: { value: 'antigua' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Resultado de búsqueda' }));
  expect(await screen.findByText('Respuesta antigua')).toBeInTheDocument();
  expect(history).toHaveBeenCalledWith('s1', 12);
  fireEvent.click(screen.getByRole('button', { name: 'Volver a mensajes recientes' }));
  expect(screen.getByText('Reciente')).toBeInTheDocument();
  expect(screen.queryByText('Respuesta antigua')).not.toBeInTheDocument();
});

it('al venir de una revisión abre el encargo exacto, no el chat restaurado por defecto', async () => {
  const sibling = { ...session, id: 'otro', title: 'Otro encargo' };
  localStorage.setItem('antares-agent-session', sibling.id);
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session, sibling] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty, before: 25, messages: [{ id: 25, role: 'user', content: 'Mensaje más reciente', ts: 25 }],
  });
  const origin = vi.spyOn(agentApi, 'agentMessageOrigin').mockResolvedValue({ id: 12 });
  const history = vi.spyOn(agentApi, 'agentMessagesAround').mockResolvedValue({
    before: null, messages: [{ id: 12, role: 'assistant', content: 'Entrega original', ts: 12 }],
  });
  render(<AgentView takeReviewSource={() => ({ sessionId: session.id, taskId: 'encargo-exacto', runId: 'recibo-1' })} />);
  expect(await screen.findByText('Entrega original')).toBeVisible();
  expect(origin).toHaveBeenCalledWith(session.id, 'task', 'encargo-exacto');
  expect(history).toHaveBeenCalledWith(session.id, 12);
});

it('abre y cierra Tareas de los Bots desde las opciones de la conversación', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ tasks: [], queues: [] });
  vi.spyOn(agentApi, 'agentRunGraph').mockResolvedValue({ nodes: [], roots: [] });
  render(<AgentView />);
  const options = await screen.findByRole('button', { name: 'Opciones de la conversación' });
  expect(screen.queryByRole('button', { name: 'Tareas de los Bots' })).not.toBeInTheDocument();
  fireEvent.click(options);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Tareas de los Bots' }));
  const inbox = screen.getByRole('dialog', { name: 'Tareas de los Bots' });
  expect(await within(inbox).findByText('No hay tareas de los Bots.')).toBeVisible();
  fireEvent.click(within(inbox).getByRole('button', { name: 'Cerrar Tareas de los Bots' }));
  expect(inbox).not.toBeInTheDocument();
});

it('muestra la campana y abre la decisión con el historial desplegado', async () => {
  const profile = { id: 'reports', name: 'Revisor', description: '', instructions: '', starter: '', tools: null, created_at: 1, updated_at: 1 };
  const chat = { ...session, id: 's2', title: 'Informe de campo', profile };
  let decisions: AgentInboxItem[] = [];
  const notify = agentUpdates();
  vi.spyOn(agentApi, 'agentInboxList').mockImplementation(async () => ({ needs_you: decisions, suggestions: [] }));
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [profile] });
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session, chat] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  localStorage.setItem('antares-agent-session', session.id);
  render(<AgentView />);
  const bots = await screen.findByRole('complementary', { name: 'Bots' });
  const row = await within(bots).findByRole('button', { name: 'Abrir conversación con Revisor' });
  decisions = [{
    id: 'w1', number: 1, title: 'Comprobar informe', ask: '¿Validas la ubicación?', session_id: 's2',
    owner_name: 'Revisor', options: ['Revisar'], recommended: 'Revisar',
  }];
  await act(async () => notify('agent.changed', { inbox: true }));
  const bell = await within(bots).findByRole('button', { name: 'Revisor · 1 decisión pendiente' });
  const toggle = within(bots).getByRole('button', { name: 'Historial de Revisor' });
  fireEvent.click(toggle);
  const history = within(bots).getByRole('group', { name: 'Historial de Revisor' });
  expect(within(history).getByRole('button', { name: 'Informe de campo' })).toBeVisible();
  expect(history).not.toContainElement(bell);
  expect(screen.queryByText('¿Validas la ubicación?')).not.toBeInTheDocument();
  fireEvent.click(bell);
  const messages = screen.getByRole('region', { name: 'Mensajes' });
  const question = await within(messages).findByText('¿Validas la ubicación?');
  expect(question).toBeVisible();
  expect(question.closest('li')).toHaveFocus();
  expect(within(bots).queryByRole('region', { name: 'Te necesita' })).not.toBeInTheDocument();
  expect(within(bots).getByRole('button', { name: 'Abrir conversación con Revisor' })).toBe(row);
  fireEvent.click(toggle);
  expect(history).not.toBeInTheDocument();
  expect(bell).toBeVisible();
  decisions = [];
  await act(async () => notify('agent.changed', { inbox: true }));
  await waitFor(() => expect(bell).not.toBeInTheDocument());
  expect(question).not.toBeInTheDocument();
});

it.each([false, true])('salta desde Entregables al turno que produjo el archivo (en la página: %s)', async (inPage) => {
  const produced = { id: 12, role: 'assistant' as const, content: 'Preparé la entrega', ts: 12 };
  const recent = Array.from({ length: 6 }, (_, index): AgentMessage => ({
    id: 25 + index, role: 'user', content: 'Turno ' + index, ts: 25 + index,
  }));
  if (inPage) vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty, before: inPage ? null : 25, messages: inPage ? [produced, ...recent] : recent,
    artifacts: [{
      id: 'r1', family: 'informe', template_id: 'i', template_revision: '1',
      files: [{ name: 'entrega.pdf', sha256: 'hash', pages: 1, mime: 'application/pdf', size: 99 }],
    }],
  });
  const origin = vi.spyOn(agentApi, 'agentMessageOrigin').mockResolvedValue({ id: 12 });
  const around = vi.spyOn(agentApi, 'agentMessagesAround').mockResolvedValue({ before: null, messages: [produced] });
  const page = deferred<Awaited<ReturnType<typeof agentApi.agentMessagesBefore>>>();
  const before = vi.spyOn(agentApi, 'agentMessagesBefore').mockReturnValue(page.promise);
  render(<AgentView />);
  await screen.findByText('Turno 5');
  if (inPage) expect(screen.queryByText(produced.content)).not.toBeInTheDocument();
  else await waitFor(() => expect(before).toHaveBeenCalledWith('s1', 25));
  fireEvent.click(await screen.findByRole('button', { name: 'Entregables' }));
  const shelf = screen.getByRole('dialog', { name: 'Entregables de la conversación' });
  fireEvent.click(within(shelf).getByRole('button', { name: 'entrega.pdf' }));
  await act(async () => page.resolve({ before: null, messages: [] }));
  if (!inPage) expect(around).toHaveBeenCalledWith('s1', 12);
  const message = await screen.findByText(produced.content);
  expect(message.closest('[data-entry-ids]')).toHaveFocus();
  expect(origin).toHaveBeenCalledWith('s1', 'artifact', 'r1');
  if (inPage) expect(around).not.toHaveBeenCalled();
});

it('aísla borrador y selector de archivos tardío al alternar conversaciones', async () => {
  const second = { ...session, id: 's2', title: 'Segunda' };
  const picked = deferred<Awaited<ReturnType<typeof agentApi.agentAttach>>>();
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session, second] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentAttach').mockReturnValue(picked.promise);
  const { unmount } = render(<AgentView />);
  const first = await findChat('Primera');
  await act(async () => { fireEvent.click(first); });
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Borrador de Primera');
  openComposerOptions();
  fireEvent.click(screen.getByLabelText('Adjuntar archivos'));
  await clickChat('Segunda');
  await act(async () => picked.resolve({ attachments: [{ id: 'a1', name: 'primera.pdf', kind: 'files' }] }));
  expect(screen.getByLabelText('Mensaje para el agente').textContent).toBe('');
  expect(screen.queryByText('primera.pdf')).not.toBeInTheDocument();
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Borrador de Segunda');
  await clickChat('Primera');
  expect(screen.getByLabelText('Mensaje para el agente').textContent).toBe('Borrador de Primera');
  expect(screen.getByText('primera.pdf')).toBeInTheDocument();
  unmount();
  render(<AgentView />);
  await waitFor(() => expect(screen.getByLabelText('Mensaje para el agente').textContent).toBe('Borrador de Primera'));
  expect(screen.queryByText('primera.pdf')).not.toBeInTheDocument();
  await clickChat('Segunda');
  expect(screen.getByLabelText('Mensaje para el agente').textContent).toBe('Borrador de Segunda');
});

it('activa la carpeta de trabajo antes de enviar y mantiene solo archivos en los adjuntos', async () => {
  const messages = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const select = vi.spyOn(agentApi, 'agentWorkspaceSelect').mockImplementation(async () => {
    messages.mockResolvedValue({ ...empty, context: { modules: [], accounts: [], files: [{ path: 'C:\\fotos', folder: true }], workspace: 'C:\\fotos' } });
    return { workspace: 'C:\\fotos' };
  });
  const attach = vi.spyOn(agentApi, 'agentAttach')
    .mockResolvedValueOnce({ attachments: [{ id: 'a1', name: 'clientes.xlsx', kind: 'files' }] });
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  openComposerOptions();
  await act(async () => { fireEvent.click(screen.getByLabelText('Adjuntar archivos')); });
  await act(async () => { fireEvent.click(screen.getByLabelText('Seleccionar carpeta de trabajo')); });
  expect(select).toHaveBeenCalledExactlyOnceWith('s1');
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  expect(attach.mock.calls).toEqual([['files']]);
  expect(screen.getByText('clientes.xlsx')).toBeInTheDocument();
  expect(screen.getByLabelText('Seleccionar carpeta de trabajo')).toHaveTextContent('fotos');
  const tiles = within(screen.getByLabelText('Adjuntos'));
  expect(tiles.getByRole('button', { name: 'Previsualizar clientes.xlsx' })).toHaveTextContent('clientes.xlsxHoja de cálculo');
  expect(tiles.queryByText('Carpeta')).not.toBeInTheDocument();
  expect(tiles.getByRole('button', { name: 'Quitar clientes.xlsx' }).parentElement).toHaveClass('absolute');
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Genera el informe');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledWith('s1', 'Genera el informe', expect.any(String), ['a1']);
  expect(screen.queryByText('clientes.xlsx')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Seleccionar carpeta de trabajo')).toHaveTextContent('fotos');
});

it('conserva la carpeta y el borrador al cancelar o fallar su selección', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty,
    context: { modules: [], accounts: [], files: [{ path: 'C:\\proyecto', folder: true }], workspace: 'C:\\proyecto' } });
  const select = vi.spyOn(agentApi, 'agentWorkspaceSelect').mockResolvedValueOnce({ workspace: 'C:\\proyecto' })
    .mockRejectedValueOnce(new Error('Carpeta no disponible'));
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Revisa el proyecto');
  openComposerOptions();
  await act(async () => { fireEvent.click(screen.getByLabelText('Seleccionar carpeta de trabajo')); });
  await act(async () => { fireEvent.click(screen.getByLabelText('Seleccionar carpeta de trabajo')); });
  expect(select).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText('Seleccionar carpeta de trabajo')).toHaveTextContent('proyecto');
  expect(screen.getByLabelText('Mensaje para el agente').textContent).toBe('Revisa el proyecto');
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  expect(addToast).toHaveBeenCalledWith({ message: 'Carpeta no disponible', type: 'error' });
});

it('adjunta archivos soltados por ruta y capturas pegadas por contenido', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const attach = vi.spyOn(agentApi, 'agentAttach')
    .mockResolvedValueOnce({ attachments: [{ id: 'a1', name: 'informe.pdf', kind: 'files' }] })
    .mockResolvedValueOnce({ attachments: [{ id: 'a2', name: 'x-captura.png', kind: 'files' }] });
  const previousApi = window.electronAPI;
  window.electronAPI = { ...window.electronAPI!, getPathForFile: (file: File) => (file.name === 'informe.pdf' ? 'C:\\docs\\informe.pdf' : '') };
  const createObjectURL = vi.fn(() => 'blob:captura');
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL }));
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  const pdf = new File(['%PDF'], 'informe.pdf', { type: 'application/pdf' });
  await act(async () => { fireEvent.drop(screen.getByRole('group', { name: 'Redactar mensaje' }), { dataTransfer: { files: [pdf], types: ['Files'] } }); });
  const shot = new File(['png'], 'captura.png', { type: 'image/png' });
  await act(async () => { fireEvent.paste(screen.getByLabelText('Mensaje para el agente'), { clipboardData: { files: [shot] } }); });
  await waitFor(() => expect(screen.getByText('x-captura.png')).toBeInTheDocument());
  expect(attach.mock.calls).toEqual([
    ['files', { paths: ['C:\\docs\\informe.pdf'], data: [] }],
    ['files', { paths: [], data: [{ name: 'captura.png', data: btoa('png') }] }],
  ]);
  expect(screen.getByText('informe.pdf')).toBeInTheDocument();
  expect(createObjectURL).toHaveBeenCalledWith(shot);
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Revisa');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledWith('s1', 'Revisa', expect.any(String), ['a1', 'a2']);
  window.electronAPI = previousApi;
  vi.unstubAllGlobals();
});

it('permite quitar y volver a adjuntar archivos antes de enviar el primer mensaje sin texto', async () => {
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const create = vi.spyOn(agentApi, 'agentSessionCreate').mockResolvedValue({ session });
  const pdf = { id: 'pdf', name: 'informe.pdf', kind: 'files' as const };
  const pending = deferred<{ attachments: typeof pdf[] }>();
  const attach = vi.spyOn(agentApi, 'agentAttach')
    .mockResolvedValueOnce({ attachments: [pdf] })
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ attachments: [{ ...pdf, id: 'png', name: 'captura.png' }] });
  const preview = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:captura');
  render(<AgentView />);
  const input = await screen.findByLabelText('Mensaje para el agente');
  fireEvent.click(screen.getByRole('button', { name: 'Opciones del mensaje' }));
  const picker = screen.getByRole('button', { name: 'Adjuntar archivos' });
  expect(picker).toBeEnabled();
  fireEvent.click(picker);
  await screen.findByText('informe.pdf');
  fireEvent.click(screen.getByRole('button', { name: 'Quitar informe.pdf' }));
  const send = screen.getByRole('button', { name: 'Enviar' });
  expect(send).toBeDisabled();
  const composer = screen.getByRole('group', { name: 'Redactar mensaje' });
  const file = new File(['%PDF'], 'informe.pdf', { type: 'application/pdf' });
  const dataTransfer = { files: [file], types: ['Files'] };
  expect(fireEvent.dragOver(composer, { dataTransfer })).toBe(false);
  fireEvent.drop(composer, { dataTransfer });
  editComposer(input, 'Espera el archivo');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(send).toBeDisabled();
  expect(create).not.toHaveBeenCalled();
  await waitFor(() => expect(attach).toHaveBeenCalledTimes(2));
  await act(async () => pending.resolve({ attachments: [pdf] }));
  editComposer(input, '');
  const shot = new File(['png'], 'captura.png', { type: 'image/png' });
  fireEvent.paste(input, { clipboardData: { files: [], items: [{ kind: 'file', getAsFile: () => shot }] } });
  await screen.findByText('captura.png');
  expect(attach).toHaveBeenLastCalledWith('files', { paths: [], data: [{ name: 'captura.png', data: btoa('png') }] });
  expect(create).not.toHaveBeenCalled();
  expect(send).toBeEnabled();
  await act(async () => { fireEvent.click(send); });
  expect(create).toHaveBeenCalledOnce();
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith('s1', '', expect.any(String), ['pdf', 'png']);
  expect(screen.queryByLabelText('Adjuntos')).not.toBeInTheDocument();
  preview.mockRestore();
});

it('avisa de las rutas escritas que no se autorizaron', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.mocked(agentApi.agentMessageSend).mockResolvedValue({
    accepted: true,
    files: { granted: [], rejected: [{ path: 'C:\datos', reason: 'una carpeta requiere seleccionar los archivos concretos' }] },
  });
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Usa C:\datos');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  expect(addToast).toHaveBeenCalledWith({
    message: 'No se autorizó C:\datos: una carpeta requiere seleccionar los archivos concretos',
    type: 'warning',
  });
});

it.each([false, true])('el reintento conserva la identidad solo con los mismos adjuntos: cambio=%s', async (changed) => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentAttach').mockResolvedValue({ attachments: [{ id: 'a1', name: 'datos.xlsx', kind: 'files' }] });
  vi.mocked(agentApi.agentMessageSend).mockRejectedValueOnce(new Error('Sin conexión')).mockResolvedValue({ accepted: true });
  localStorage.setItem('antares-agent-session', 's1');
  render(<AgentView />);
  await act(async () => {});
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Revisa los datos');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  expect(screen.getByLabelText('Mensaje para el agente').textContent).toBe('Revisa los datos');
  openComposerOptions();
  if (changed) await act(async () => { fireEvent.click(screen.getByLabelText('Adjuntar archivos')); });
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  const [first, second] = vi.mocked(agentApi.agentMessageSend).mock.calls;
  expect(second[3]).toEqual(changed ? ['a1'] : []);
  if (changed) expect(second[2]).not.toBe(first[2]);
  else expect(second[2]).toBe(first[2]);
});

it('un envío fallido conserva el borrador y termina el indicador de ejecución', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.mocked(agentApi.agentMessageSend).mockRejectedValue(new Error('Sin conexión'));
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Reintentar');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  expect(screen.getByLabelText('Mensaje para el agente').textContent).toBe('Reintentar');
  expect(screen.queryByText('Trabajando en ello')).not.toBeInTheDocument();
  expect(addToast).toHaveBeenCalledWith({ message: 'Sin conexión', type: 'error' });

  vi.mocked(agentApi.agentMessageSend).mockResolvedValue({ accepted: true });
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  const [first, second] = vi.mocked(agentApi.agentMessageSend).mock.calls;
  expect(second[2]).toBe(first[2]);
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Otro mensaje');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  expect(vi.mocked(agentApi.agentMessageSend).mock.calls[2][2]).not.toBe(first[2]);
});

it('envía indicaciones consecutivas por Intro y Enviar mientras el agente trabaja', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  const first = deferred<{ accepted: boolean }>();
  const send = vi.mocked(agentApi.agentMessageSend);
  const cancel = vi.spyOn(agentApi, 'agentTurnCancel').mockResolvedValue({ cancelled: true });
  send.mockReturnValueOnce(first.promise);
  render(<AgentView />);
  const stop = await screen.findByRole('button', { name: 'Detener' });
  const input = screen.getByRole('textbox', { name: 'Mensaje para el agente' });
  expect(screen.queryByRole('button', { name: 'Enviar' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Detener al terminar el paso actual' })).toBeNull();

  editComposer(input, '¿Cómo vas?');
  expect(screen.getByRole('button', { name: 'Enviar' })).toBe(stop);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(send).toHaveBeenCalledExactlyOnceWith('s1', '¿Cómo vas?', expect.any(String), [], false, undefined, 'steer');
  expect(input).toHaveTextContent('');

  editComposer(input, 'Incluye los anexos');
  const button = screen.getByRole('button', { name: 'Enviar' });
  expect(screen.queryByRole('button', { name: 'Detener' })).toBeNull();
  expect(button).toBeEnabled();
  fireEvent.click(button, { detail: 1 });
  expect(screen.getByRole('button', { name: 'Detener' })).toBe(button);
  await act(async () => { fireEvent.click(button, { detail: 2 }); });
  expect(cancel).not.toHaveBeenCalled();
  expect(input.textContent).toBe('');
  expect(send).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('region', { name: 'Mensajes en cola' })).not.toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Estado de los envíos' })).toHaveTextContent('Incluye los anexos');

  await act(async () => first.resolve({ accepted: false }));
  expect(send).toHaveBeenNthCalledWith(2, 's1', 'Incluye los anexos', expect.any(String), [], false, undefined, 'steer');
  expect(stop).toBeVisible();
  const original = send.mock.calls[0];
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Reintentar envío: ¿Cómo vas?' })));
  expect(send.mock.calls[2]).toEqual(original);
});

it('presenta la cola en orden y permite quitar un pendiente sin perder el borrador ni sus adjuntos', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  vi.spyOn(agentApi, 'agentAttach').mockResolvedValue({ attachments: [{ id: 'a1', name: 'informe.pdf', kind: 'files' }] });
  render(<AgentView />);
  await act(async () => {});
  const composer = within(screen.getByRole('group', { name: 'Redactar mensaje' }));
  const input = composer.getByRole('textbox', { name: 'Mensaje para el agente' });
  editComposer(input, 'Primero revisa las firmas');
  openComposerOptions();
  await act(async () => { fireEvent.click(composer.getByRole('button', { name: 'Dejar para después' })); });
  await act(async () => { fireEvent.click(composer.getByRole('button', { name: 'Adjuntar archivos' })); });
  editComposer(input, 'Después compara el informe');
  await act(async () => { fireEvent.click(composer.getByRole('button', { name: 'Dejar para después' })); });
  editComposer(input, 'Borrador que sigo escribiendo');
  await act(async () => { fireEvent.click(composer.getByRole('button', { name: 'Adjuntar archivos' })); });
  const queue = within(screen.getByRole('region', { name: 'Mensajes en cola' }));
  expect(queue.getByLabelText('2 mensajes pendientes')).toBeVisible();
  const items = within(queue.getByRole('list', { name: 'Orden de envío' })).getAllByRole('listitem');
  expect(within(items[0]).getByText('Primero revisa las firmas')).toBeVisible();
  expect(within(items[0]).getByText('A continuación')).toBeVisible();
  expect(within(items[1]).getByText('Después compara el informe')).toBeVisible();
  expect(within(items[1]).getByText('1 adjunto')).toBeVisible();
  fireEvent.click(within(items[0]).getByRole('button', { name: 'Quitar de la cola' }));
  expect(queue.getByLabelText('1 mensaje pendiente')).toBeVisible();
  expect(queue.queryByText('Primero revisa las firmas')).not.toBeInTheDocument();
  expect(queue.getByText('Después compara el informe')).toBeVisible();
  expect(queue.getByText('A continuación')).toBeVisible();
  expect(input.textContent).toBe('Borrador que sigo escribiendo');
  expect(composer.getByLabelText('Adjuntos')).toHaveTextContent('informe.pdf');
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
});

it('pausa y reordena la cola, cancela una edición y envía el texto guardado al reanudar', async () => {
  const notify = agentUpdates();
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  render(<AgentView />);
  openComposerOptions();
  const later = await screen.findByRole('button', { name: 'Dejar para después' });
  const input = screen.getByRole('textbox', { name: 'Mensaje para el agente' });
  for (const value of ['Primero', 'Segundo']) {
    editComposer(input, value);
    await act(async () => fireEvent.click(later));
  }
  fireEvent.click(screen.getByRole('button', { name: 'Pausar mensajes en cola' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Subir en la cola' })[1]);
  fireEvent.click(screen.getAllByRole('button', { name: 'Editar en cola' })[0]);
  fireEvent.change(screen.getByRole('textbox', { name: 'Editar mensaje en cola' }), { target: { value: 'Descartar' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar edición' }));
  expect(screen.getByText('Segundo')).toBeVisible();
  fireEvent.click(screen.getAllByRole('button', { name: 'Editar en cola' })[0]);
  fireEvent.change(screen.getByRole('textbox', { name: 'Editar mensaje en cola' }), { target: { value: 'Segundo editado' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar mensaje' }));
  list.mockResolvedValue(empty);
  await act(async () => notify());
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Reanudar mensajes en cola' }));
  await waitFor(() => expect(agentApi.agentMessageSend).toHaveBeenNthCalledWith(1, 's1', 'Segundo editado', expect.any(String), []));
});

it.each(['pregunta', 'panel'])('la cola espera mientras hay una %s y continúa cuando se resuelve', async (kind) => {
  const notify = agentUpdates();
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  render(<AgentView />);
  openComposerOptions();
  const later = await screen.findByRole('button', { name: 'Dejar para después' });
  editComposer(screen.getByRole('textbox', { name: 'Mensaje para el agente' }), 'Encargo en espera');
  await act(async () => fireEvent.click(later));

  list.mockResolvedValue(kind === 'pregunta' ? {
    ...empty, questions: [{ id: 'q1', session_id: session.id, questions: [{ id: 'format', prompt: '¿Qué formato?' }] }],
  } : {
    ...empty, messages: [{ role: 'assistant', content: 'Elige formato', ts: 1, tool_calls: [{
      id: 'show', name: 'show_panel', params: {}, gated: false, status: 'done',
    }] }], panels: [{ id: 'p1', session_id: session.id, call_id: 'show', type: 'choice',
      props: { prompt: '¿Qué formato?', options: ['PDF', 'Excel'] }, status: 'open', response: null, created_at: 2 }],
  });
  await act(async () => notify());
  expect(within(screen.getByRole('region', { name: 'Mensajes en cola' })).getByText('Espera tu respuesta')).toBeVisible();
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  list.mockResolvedValue(empty);
  await act(async () => notify());
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith(session.id, 'Encargo en espera', expect.any(String), []);
});

it('permite desplegar un mensaje largo en cola sin enviarlo ni alterar el borrador', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  render(<AgentView />);
  await act(async () => {});
  const text = 'Revisa el informe completo, conserva los nombres de archivo y compara cada tabla con su versión anterior.\nIncluye también los anexos y las observaciones de la última página.';
  const input = screen.getByRole('textbox', { name: 'Mensaje para el agente' });
  openComposerOptions();
  editComposer(input, text);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Dejar para después' })); });
  editComposer(input, 'Sigo escribiendo');
  const queue = within(screen.getByRole('region', { name: 'Mensajes en cola' }));
  const summary = queue.getByTitle('Ver mensaje completo');
  const details = summary.closest('details');
  expect(details).not.toHaveAttribute('open');
  fireEvent.click(summary);
  expect(details).toHaveAttribute('open');
  expect(summary).toHaveTextContent(text.replace('\n', ' '));
  fireEvent.click(summary);
  expect(details).not.toHaveAttribute('open');
  expect(input.textContent).toBe('Sigo escribiendo');
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
});

it('restaura la conversación y la cola sin enviar tareas automáticamente tras reiniciar', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  localStorage.setItem('antares-agent-queue', JSON.stringify([{ session: session.id, text: 'Tarea pendiente', requestId: 'req-guardado' }]));
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty, messages: [{ role: 'assistant', content: 'Progreso recuperado', ts: 2 }],
  });
  render(<AgentView />);
  await act(async () => {});
  expect(screen.getByText('Progreso recuperado')).toBeInTheDocument();
  expect(screen.getByText('Tarea pendiente')).toHaveAttribute('title', 'Reintentar el envío pendiente');
  expect(screen.getByText('Revisar envío')).toBeVisible();
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByText('Tarea pendiente')); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith(session.id, 'Tarea pendiente', 'req-guardado', []);
});

it('reconcilia al reiniciar solo los envíos admitidos con su identificador original', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  localStorage.setItem('antares-agent-queue', JSON.stringify([
    { session: session.id, text: 'Mensaje idéntico', requestId: 'guardado' },
    { session: session.id, text: 'Mensaje idéntico', requestId: 'sin-enviar' },
  ]));
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, messages: [
    { id: 1, role: 'user', content: 'Mensaje idéntico', ts: 1 },
  ] });
  vi.mocked(agentApi.agentMessageStatus).mockImplementation(async (_session, request) =>
    request === 'guardado' ? { status: 'done', entry_id: 1, answer_id: 2 } : { status: 'missing' },
  );
  render(<AgentView />);
  await act(async () => {});
  const queue = within(screen.getByRole('region', { name: 'Mensajes en cola' }));
  expect(queue.getByLabelText('1 mensaje pendiente')).toBeVisible();
  expect(JSON.parse(localStorage.getItem('antares-agent-queue') || '[]')).toMatchObject([{ requestId: 'sin-enviar' }]);
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
});

it('guarda el envío antes de invocar al agente y recupera un acuse perdido sin reenviarlo', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  let journalAtSend: unknown;
  vi.mocked(agentApi.agentMessageSend).mockImplementation(async () => {
    journalAtSend = JSON.parse(localStorage.getItem('antares-agent-queue') || '[]');
    list.mockResolvedValue({ ...empty, running: true, messages: [{ id: 4, role: 'user', content: 'Revisa el informe', ts: 1 }] });
    throw new Error('Se perdió el acuse');
  });
  vi.mocked(agentApi.agentMessageStatus).mockResolvedValue({ status: 'placed', entry_id: 4 });
  render(<AgentView />);
  await act(async () => {});
  editComposer(screen.getByRole('textbox', { name: 'Mensaje para el agente' }), 'Revisa el informe');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Enviar', exact: true })));
  const requestId = vi.mocked(agentApi.agentMessageSend).mock.calls[0][2];
  expect(journalAtSend).toMatchObject([{ requestId }]);
  expect(agentApi.agentMessageStatus).toHaveBeenCalledExactlyOnceWith(session.id, requestId);
  expect(agentApi.agentMessageSend).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Mensaje recibido.')).toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem('antares-agent-queue') || '[]')).toEqual([]);
});

it('vuelve a comprobar una transcripción inactiva cuando se restablece la conexión', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  render(<AgentView />);
  await act(async () => {});
  list.mockResolvedValue({ ...empty, messages: [{ role: 'assistant', content: 'Respuesta al reconectar', ts: 1 }] });
  await act(async () => window.dispatchEvent(new Event('online')));
  expect(await screen.findByText('Respuesta al reconectar')).toBeVisible();
});

it('muestra un turno admitido que terminó sin respuesta sin ofrecer un reenvío duplicado', async () => {
  const notify = agentUpdates();
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  vi.mocked(agentApi.agentMessageSend).mockResolvedValue({ accepted: true, receipt: { status: 'queued' } });
  vi.mocked(agentApi.agentMessageStatus).mockResolvedValue({ status: 'unanswered' });
  render(<AgentView />);
  await act(async () => {});
  editComposer(screen.getByRole('textbox', { name: 'Mensaje para el agente' }), 'Una indicación');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Enviar', exact: true })));
  list.mockResolvedValue(empty);
  await act(async () => notify());
  const receipt = within(screen.getByRole('region', { name: 'Estado de los envíos' }));
  expect(receipt.getByText('El turno terminó sin respuesta.')).toBeVisible();
  expect(receipt.queryByRole('button', { name: /Reintentar/ })).not.toBeInTheDocument();
});

it('muestra respuestas progresivas y estados de herramientas en Detallado durante el sondeo', async () => {
  vi.useFakeTimers();
  localStorage.setItem('antares-agent-session', session.id);
  localStorage.setItem('antares-agent-transcript-view', 'verbose');
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty, running: true, messages: [{ role: 'assistant', content: 'Progreso', partial: true, ts: 2 }],
  });
  render(<AgentView />);
  await act(async () => {});
  expect(screen.getByText('Progreso')).toBeInTheDocument();
  list.mockResolvedValue({ ...empty, running: true, messages: [{
    role: 'assistant', content: 'Progreso ampliado', ts: 2,
    tool_calls: [{ id: 'c1', name: 'flows_run', params: {}, gated: true, status: 'running' }],
  }] });
  await act(async () => { vi.advanceTimersByTime(1500); });
  expect(screen.getByText('Progreso ampliado')).toBeInTheDocument();
  expect(screen.getByText('ejecutando')).toBeInTheDocument();
  list.mockResolvedValue({ ...empty, messages: [{
    role: 'assistant', content: 'Turno interrumpido', ts: 2,
    tool_calls: [{ id: 'c1', name: 'flows_run', params: {}, gated: true, status: 'interrupted', result: 'Resultado incierto' }],
  }] });
  await act(async () => { vi.advanceTimersByTime(1500); });
  expect(screen.getByText('interrumpida · comprueba el resultado')).toBeInTheDocument();
  expect(screen.getByText('Resultado incierto')).toBeInTheDocument();
});

it('permite detener desde el menú sin enviar ni perder el borrador', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  const cancel = vi.spyOn(agentApi, 'agentTurnCancel').mockImplementation(async () => {
    list.mockResolvedValue(empty);
    return { cancelled: true };
  });
  render(<AgentView />);
  const action = await screen.findByRole('button', { name: 'Detener' });
  const input = screen.getByLabelText('Mensaje para el agente');
  editComposer(input, 'Otro encargo');
  expect(action).toHaveAccessibleName('Enviar');
  openComposerOptions();
  const options = screen.getByRole('group', { name: 'Opciones del mensaje' });
  await act(async () => { fireEvent.click(within(options).getByRole('button', { name: 'Detener ahora' })); });
  expect(cancel).toHaveBeenCalledExactlyOnceWith(session.id);
  expect(options).not.toBeVisible();
  expect(input).toHaveTextContent('Otro encargo');
  expect(input).toHaveFocus();
  expect(action).toHaveAccessibleName('Enviar');
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
});

it('detener al terminar el paso mantiene el estado hasta confirmar el cierre', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  let finish!: () => void;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  const stop = vi.spyOn(agentApi, 'agentTurnCancel').mockImplementation(async () => {
    await wait;
    list.mockResolvedValue({ ...empty, running: false });
    return { cancelled: true, stopping: false };
  });
  render(<AgentView />);
  const action = await screen.findByRole('button', { name: 'Detener' });
  openComposerOptions();
  const button = await screen.findByRole('button', { name: 'Detener al terminar el paso actual' });
  await act(async () => { fireEvent.click(button); });
  expect(stop).toHaveBeenCalledWith(session.id, 'graceful');
  expect(screen.getByText('Deteniendo…')).toBeVisible();
  expect(screen.getByTitle('Detener ahora')).toBeEnabled();
  await act(async () => { finish(); });
  expect(screen.queryByText('Deteniendo…')).toBeNull();
  expect(action).toHaveAccessibleName('Enviar');
  expect(action).toBeDisabled();
});

it('detener pausa la cola y conserva las tareas pendientes para un envío explícito', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  vi.spyOn(agentApi, 'agentTurnCancel').mockImplementation(async () => {
    list.mockResolvedValue({ ...empty, resumable: true });
    return { cancelled: true };
  });
  render(<AgentView />);
  await act(async () => {});
  openComposerOptions();
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Siguiente tarea');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Dejar para después' })); });
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  const composer = within(screen.getByRole('group', { name: 'Redactar mensaje' }));
  await act(async () => { fireEvent.click(composer.getByRole('button', { name: 'Detener' })); });
  expect(agentApi.agentTurnCancel).toHaveBeenCalledWith(session.id);
  expect(composer.queryByRole('button', { name: 'Detener' })).not.toBeInTheDocument();
  expect(composer.getByRole('button', { name: 'Enviar' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Reanudar', exact: true })).not.toBeInTheDocument();
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem('antares-agent-queue') || '[]')).toEqual([
    { session: session.id, text: 'Siguiente tarea', requestId: expect.any(String), attachments: [], failed: true },
  ]);
});

it('reanudar envía la continuación del encargo pendiente', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, can_resume: true });
  render(<AgentView />);
  const resume = await screen.findByRole('button', { name: 'Reanudar', exact: true });
  await act(async () => { fireEvent.click(resume); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith(
    session.id, 'Continúa el encargo pendiente', expect.any(String), [],
  );
});

it('reanudar reintenta solo el resumen cuando el modelo cambió', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty, can_resume: true, can_resume_summary: true,
  });
  const resume = vi.spyOn(agentApi, 'agentSummaryResume').mockResolvedValue({ resumed: true });
  render(<AgentView />);
  const button = await screen.findByRole('button', { name: 'Reanudar', exact: true });
  await act(async () => { fireEvent.click(button); });
  expect(resume).toHaveBeenCalledExactlyOnceWith(session.id);
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
});

it('muestra el progreso en vivo de subagentes y jobs y permite cancelarlos', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  const dispatchCancel = vi.spyOn(agentApi, 'agentDispatchCancel').mockResolvedValue({ cancelled: true });
  const jobId = 'a'.repeat(32);
  const jobCancel = vi.spyOn(agentApi, 'agentShellJobCancel').mockResolvedValue({
    job_id: jobId, cancelled: true, status: 'cancelling',
  });
  const update = agentUpdates();
  render(<AgentView />);
  await act(async () => {});
  await act(async () => {
    update('agent.progress', {
      session_id: 's2', source: 'subagent', event: 'start', id: 'ajeno', name: 'Ajeno', cancellable: true,
    });
  });
  expect(screen.queryByRole('region', { name: 'Progreso en vivo' })).toBeNull();
  await act(async () => {
    update('agent.progress', {
      session_id: session.id, source: 'subagent', event: 'start', id: 'call-1',
      name: 'Investigador', status: 'running', task: 'Busca datos', cancellable: true,
    });
  });
  expect(screen.queryByRole('region', { name: 'Progreso en vivo' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Opciones de la conversación' }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: /Detallado/ }));
  const panel = screen.getByRole('region', { name: 'Progreso en vivo' });
  expect(within(panel).getByText('Investigador')).toBeInTheDocument();
  expect(within(panel).getByText('inicio · Busca datos')).toBeInTheDocument();
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Cancelar Investigador' })); });
  await waitFor(() => expect(dispatchCancel).toHaveBeenCalledWith(session.id, 'call-1'));
  await waitFor(() => expect(within(panel).getByText('fin · cancelado · Cancelado')).toBeInTheDocument());
  await act(async () => {
    update('agent.progress', {
      session_id: session.id, source: 'shell_job', event: 'start', id: jobId,
      name: 'npm run build', status: 'running', cancellable: true,
    });
  });
  const job = within(panel).getByText(/Comando en segundo plano/);
  expect(job.closest('details')).not.toHaveAttribute('open');
  expect(within(panel).getByText('npm run build')).not.toBeVisible();
  await act(async () => {
    update('agent.progress', {
      session_id: session.id, source: 'shell_job', event: 'step', id: jobId,
      name: 'npm run build', status: 'running', stdout: 'Compilando…', cancellable: true,
    });
  });
  expect(job.closest('details')).not.toHaveAttribute('open');
  expect(within(panel).getByText('Compilando…')).not.toBeVisible();
  fireEvent.click(job);
  expect(within(panel).getByText('Compilando…')).toBeVisible();
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Cancelar npm run build' })); });
  await waitFor(() => expect(jobCancel).toHaveBeenCalledWith(session.id, jobId));
  expect(within(panel).getByText('paso · Deteniendo el comando')).toBeInTheDocument();
  await act(async () => {
    update('agent.progress', {
      session_id: session.id, source: 'shell_job', event: 'finish', id: jobId,
      name: 'npm run build', status: 'exited', detail: 'terminado', cancellable: false,
      stdout: 'Compilación terminada', stderr: 'Advertencia del compilador', exit_code: 0,
    });
  });
  expect(within(panel).queryByRole('button', { name: 'Cancelar npm run build' })).toBeNull();
  expect(within(panel).getByText('fin · completado · terminado')).toBeInTheDocument();
  expect(within(panel).getByRole('region', { name: 'Salida estándar' })).toHaveTextContent('Compilación terminada');
  expect(within(panel).getByRole('region', { name: 'Salida de error' })).toHaveTextContent('Advertencia del compilador');
  expect(within(panel).getByText('Código de salida 0')).toBeVisible();
  await act(async () => {
    update('agent.progress', {
      session_id: session.id, source: 'subagent', event: 'step', id: 'call-3',
      name: 'No cancelable', status: 'running', detail: 'trabajando', cancellable: false,
    });
  });
  expect(within(panel).queryByRole('button', { name: 'Cancelar No cancelable' })).toBeNull();
});

it('conserva el progreso de cada chat y descarta eventos activos tardíos de un comando finalizado', async () => {
  const other = { ...session, id: 's2', title: 'Segunda' };
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session, other] });
  localStorage.setItem('antares-agent-transcript-view', 'verbose');
  const update = agentUpdates();
  render(<AgentView />);
  await clickChat('Primera');

  const job = { source: 'shell_job', id: 'job-1', session_id: session.id, name: 'Compilar' };
  await act(async () => { update('agent.progress', { ...job, event: 'start', status: 'running' }); });
  expect(screen.getByRole('region', { name: 'Progreso en vivo' })).toHaveTextContent('1 en curso');
  await clickChat('Segunda');
  expect(screen.queryByRole('region', { name: 'Progreso en vivo' })).not.toBeInTheDocument();

  await act(async () => {
    update('agent.progress', { ...job, event: 'finish', status: 'exited' });
    update('agent.progress', { ...job, event: 'step', status: 'running' });
  });
  await clickChat('Primera');
  const progress = screen.getByRole('region', { name: 'Progreso en vivo' });
  expect(within(progress).getByText('Comando en segundo plano · completado')).toBeVisible();
  expect(within(progress).queryByRole('button', { name: 'Cancelar Compilar' })).not.toBeInTheDocument();
});

it('marca el progreso como finalizado si la cancelación llega tarde', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  localStorage.setItem('antares-agent-transcript-view', 'verbose');
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  vi.spyOn(agentApi, 'agentDispatchCancel').mockResolvedValue({ cancelled: false });
  const update = agentUpdates();
  render(<AgentView />);
  await act(async () => {});
  await act(async () => {
    update('agent.progress', {
      session_id: session.id, source: 'subagent', event: 'start', id: 'call-2',
      name: 'Investigador', status: 'running', task: 'Busca datos', cancellable: true,
    });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar Investigador' }));
  });
  expect(await screen.findByText('fin · finalizado · La ejecución ya había terminado')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Cancelar Investigador' })).toBeNull();
});

it('recupera una aprobación pendiente sin aprobarla al montar y permite detenerla', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const approval = {
    id: 'a1', session_id: session.id, call_id: 'c1', method: 'flows_run', params: {},
    status: 'pending' as const, created_at: 1, decided_at: null,
  };
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, pending_approvals: [approval] });
  const approve = vi.spyOn(agentApi, 'agentApprove');
  const deny = vi.spyOn(agentApi, 'agentDeny');
  vi.spyOn(agentApi, 'agentTurnCancel').mockImplementation(async () => {
    list.mockResolvedValue(empty);
    return { cancelled: true };
  });
  render(<AgentView />);
  await act(async () => {});
  expect(screen.getByRole('button', { name: 'Revisar y confirmar' })).toBeInTheDocument();
  expect(approve).not.toHaveBeenCalled();
  expect(deny).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByLabelText('Detener')); });
  expect(screen.queryByRole('button', { name: 'Revisar y confirmar' })).not.toBeInTheDocument();
  expect(approve).not.toHaveBeenCalled();
});

it.each([true, false])('muestra la decisión en curso y permite reintentar si falla: aprobar=%s', async (approved) => {
  localStorage.setItem('antares-agent-session', session.id);
  const approval = { id: 'a1', session_id: session.id, call_id: 'c1', method: 'shell_run', params: { command: 'npm test' },
    status: 'pending' as const, created_at: 1, decided_at: null };
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty,
    pending_approvals: [approval, { ...approval, id: 'a2', call_id: 'c2', method: 'shell_job_start' }] });
  const attempt = deferred<Awaited<ReturnType<typeof agentApi.agentApprove>>>();
  const approve = vi.spyOn(agentApi, 'agentApprove').mockReturnValue(attempt.promise);
  const deny = vi.spyOn(agentApi, 'agentDeny').mockReturnValue(attempt.promise);
  render(<AgentView />);
  await act(async () => {});
  const [card, other] = screen.getAllByRole('group', { name: 'Confirmación de acción' });
  expect(within(card).getByText('npm test', { exact: true })).toBeVisible();
  expect(within(other).getByText(/puede acceder al equipo completo/)).toBeVisible();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(approve).not.toHaveBeenCalled();
  expect(deny).not.toHaveBeenCalled();
  const review = within(card).getByRole('button', { name: 'Revisar comando de PowerShell' });
  expect(review).not.toHaveAttribute('aria-haspopup');
  const action = approved ? review : within(card).getByRole('button', { name: 'Rechazar esta acción' });
  await act(async () => { fireEvent.click(action); fireEvent.click(action); });
  expect(screen.getByRole('status', { name: 'Estado de la aprobación' })).toHaveTextContent(approved ? 'Esperando confirmación…' : 'Rechazando…');
  expect(approved ? approve : deny).toHaveBeenCalledTimes(1);
  expect(approved ? deny : approve).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(within(other).getByRole('button', { name: 'Revisar comando de PowerShell' })).toBeDisabled();
  await act(async () => { attempt.reject(new Error('Sin conexión')); });
  expect(review).toBeEnabled();
  expect(within(card).getByRole('button', { name: 'Rechazar esta acción' })).toBeEnabled();
  expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ message: 'Sin conexión', type: 'error' }));
  (approved ? approve : deny).mockResolvedValue({ approval: { ...approval, status: approved ? 'approved' : 'denied' } });
  list.mockResolvedValue(empty);
  await act(async () => { fireEvent.click(action); });
  expect(approved ? approve : deny).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('dialog', { name: 'Revisar comando de PowerShell' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Revisar comando de PowerShell' })).not.toBeInTheDocument();
});

it.each(['content', 'reasoning'] as const)('muestra un solo indicador en Detallado cuando ya transmite %s', async (field) => {
  localStorage.setItem('antares-agent-session', session.id);
  localStorage.setItem('antares-agent-transcript-view', 'verbose');
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true,
    messages: [{ role: 'assistant', content: '', [field]: 'Preparando el informe', partial: true, ts: 1 }] });
  render(<AgentView />);
  await act(async () => {});
  if (field === 'reasoning') {
    expect(screen.queryByText('Preparando el informe')).not.toBeInTheDocument();
    expect(screen.getAllByText(/Pensándolo bien|Dándole vueltas|Juntando las piezas/)).toHaveLength(1);
  } else {
    expect(screen.getByText('Preparando el informe')).toBeVisible();
  }
  expect(screen.queryByText('Trabajando en ello')).not.toBeInTheDocument();
});

it('envía un mensaje en cola como corrección del encargo en curso', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  openComposerOptions();
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Usa la plantilla B');
  fireEvent.click(screen.getByRole('button', { name: 'Dejar para después' }));
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar como corrección')); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith('s1', 'Usa la plantilla B', expect.any(String), [], true);
  expect(screen.queryByText('En cola')).not.toBeInTheDocument();
});

it('admite una indicación inmediata una sola vez y confirma recepción después de aceptarla', async () => {
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  const admitted = deferred<{ accepted: boolean }>();
  vi.mocked(agentApi.agentMessageSend).mockReturnValueOnce(admitted.promise);
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  openComposerOptions();
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Usa la plantilla B');
  const indicate = screen.getByRole('button', { name: 'Indicar ahora' });
  fireEvent.click(indicate);
  fireEvent.click(indicate);
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith('s1', 'Usa la plantilla B', expect.any(String), [], true);
  expect(screen.queryByText(/Indicación recibida/)).not.toBeInTheDocument();
  const refresh = deferred<Snapshot>();
  list.mockReturnValueOnce(refresh.promise);
  await act(async () => { admitted.resolve({ accepted: true }); });
  expect(screen.getByText('Indicación recibida.')).toHaveAttribute('role', 'status');
  expect(screen.queryByText('En cola')).not.toBeInTheDocument();
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Incluye el anexo');
  const next = screen.getByRole('button', { name: 'Indicar ahora' });
  expect(next).toBeEnabled();
  await act(async () => { fireEvent.click(next); });
  expect(agentApi.agentMessageSend).toHaveBeenLastCalledWith('s1', 'Incluye el anexo', expect.any(String), [], true);
  await act(async () => { refresh.resolve({ ...empty, running: true }); });
});

it.each(['rechazo', 'sin aceptación'])('una indicación con %s conserva borrador, adjuntos e identidad y mantiene el turno anterior', async (failure) => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  vi.spyOn(agentApi, 'agentAttach').mockResolvedValue({ attachments: [{ id: 'a1', name: 'plantilla.pdf', kind: 'files' }] });
  if (failure === 'rechazo') vi.mocked(agentApi.agentMessageSend).mockRejectedValueOnce(new Error('No se pudo registrar la indicación'));
  else vi.mocked(agentApi.agentMessageSend).mockResolvedValueOnce({ accepted: false });
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  openComposerOptions();
  await act(async () => { fireEvent.click(screen.getByLabelText('Adjuntar archivos')); });
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Usa esta plantilla');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Indicar ahora' })); });
  expect(screen.getByLabelText('Mensaje para el agente').textContent).toBe('Usa esta plantilla');
  expect(screen.getByText('plantilla.pdf')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Detener ahora' })).toBeEnabled();
  expect(screen.queryByText(/Indicación recibida/)).not.toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Indicar ahora' })); });
  const [first, retry] = vi.mocked(agentApi.agentMessageSend).mock.calls;
  expect(retry).toEqual(['s1', 'Usa esta plantilla', first[2], ['a1'], true]);
  expect(screen.getByText('Indicación recibida.')).toHaveAttribute('role', 'status');
});

it('muestra el contexto de la conversación y permite retirar un archivo concedido', async () => {
  const withContext = {
    ...empty,
    context: { modules: [{ id: 'sellador', label: 'Sellador' }], files: [{ path: 'C:\\docs\\informe.pdf', folder: false }], accounts: ['ana@example.com'] },
    usage: { input: 1500, output: 200 },
  };
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(withContext);
  const remove = vi.spyOn(agentApi, 'agentContextRemoveFile').mockResolvedValue({ removed: 1 });
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  expect(screen.queryByText('informe.pdf')).toBeNull();
  expect(screen.getByText('Sellador')).toBeInTheDocument();
  expect(screen.getByText('ana@example.com')).toBeInTheDocument();
  openComposerOptions();
  const options = screen.getByRole('group', { name: 'Opciones del mensaje' });
  const context = within(options).getByRole('button', { name: /Contexto/ });
  expect(within(options).queryByText('Entrada')).toBeNull();
  fireEvent.keyDown(context, { key: 'ArrowRight' });
  const dialog = screen.getByRole('dialog', { name: 'Opciones de contexto' });
  expect(dialog).toHaveFocus();
  const usage = within(dialog).getByRole('group', { name: 'Contexto usado' });
  expect(usage).toHaveTextContent('Entrada1,5 kSalida200');
  const compact = vi.spyOn(agentApi, 'agentCompact').mockResolvedValue({ status: 'not_needed' });
  await act(async () => { fireEvent.click(within(usage).getByRole('button', { name: 'Compactar contexto' })); });
  expect(compact).toHaveBeenCalledWith('s1');
  fireEvent.keyDown(dialog, { key: 'ArrowLeft' });
  expect(context).toHaveFocus();
  expect(dialog).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Archivos y accesos' }));
  expect(screen.getByText('informe.pdf')).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByLabelText('Retirar acceso a informe.pdf')); });
  expect(remove).toHaveBeenCalledWith('s1', 'C:\\docs\\informe.pdf');
});

it('permite quitar la carpeta de trabajo desde el compositor', async () => {
  let snapshot: Snapshot = {
    ...empty,
    context: { modules: [], accounts: [], files: [{ path: 'C:\\proyecto', folder: true }], workspace: 'C:\\proyecto' },
  };
  vi.spyOn(agentApi, 'agentMessagesList').mockImplementation(async () => snapshot);
  const remove = vi.spyOn(agentApi, 'agentContextRemoveFile').mockImplementation(async () => {
    snapshot = { ...empty, context: { modules: [], accounts: [], files: [], workspace: null } };
    return { removed: 1 };
  });
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  openComposerOptions();
  expect(screen.getByLabelText('Seleccionar carpeta de trabajo')).toHaveTextContent('proyecto');
  await act(async () => { fireEvent.click(screen.getByLabelText('Quitar la carpeta de trabajo')); });
  expect(remove).toHaveBeenCalledWith('s1', 'C:\\proyecto');
  expect(screen.getByLabelText('Seleccionar carpeta de trabajo')).toHaveAccessibleDescription('Sin seleccionar');
  expect(screen.queryByLabelText('Quitar la carpeta de trabajo')).toBeNull();
});

it('reutiliza la conversación desde la tarjeta fijada y su historial', async () => {
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  localStorage.setItem('antares-agent-sidebar', JSON.stringify({ pinned: ['p1'] }));
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [
    {
      id: 'p1', name: 'Informe mensual', description: 'Cortes del mes', instructions: 'x', starter: 'Prepara el informe',
      tools: null, created_at: 1, updated_at: 1,
    },
    {
      id: 'p2', name: 'Revisión', description: 'Revisión final', instructions: 'x', starter: 'Revisa el documento',
      tools: null, created_at: 1, updated_at: 1,
    },
  ] });
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [
    { ...session, id: 's8', title: 'Antigua', updated_at: 1, profile: { id: 'p1', name: 'Informe mensual' } },
    { ...session, id: 's9', title: 'Reciente', updated_at: 2, profile: { id: 'p1', name: 'Informe mensual' } },
  ] });
  const create = vi.spyOn(agentApi, 'agentSessionCreate').mockResolvedValue({
    session: { ...session, id: 's10', profile: { id: 'p2', name: 'Revisión' } },
  });
  render(<AgentView />);
  await act(async () => {});

  const tile = within(screen.getByRole('group', { name: 'Agentes fijados' })).getByLabelText(/conversación con Informe mensual/);
  await act(async () => { fireEvent.click(tile); });
  expect(create).not.toHaveBeenCalled();
  await waitFor(() => expect(list).toHaveBeenCalledWith('s9'));
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Borrador en curso');
  await act(async () => { fireEvent.click(tile); });
  expect(screen.getByLabelText('Mensaje para el agente').textContent).toBe('Borrador en curso');
  expect(screen.queryByRole('button', { name: 'Historial de Informe mensual' })).not.toBeInTheDocument();
  searchBots('Antigua');
  const results = await screen.findByRole('group', { name: 'Historial de Informe mensual' });
  await act(async () => { fireEvent.click(within(results).getByRole('button', { name: 'Antigua' })); });
  fireEvent.change(screen.getByRole('textbox', { name: 'Buscar en Bots' }), { target: { value: '' } });
  await act(async () => { fireEvent.click(within(screen.getByRole('group', { name: 'Agentes fijados' })).getByLabelText(/conversación con Informe mensual/)); });
  expect(list).toHaveBeenLastCalledWith('s8');
  expect(create).not.toHaveBeenCalled();

  await act(async () => { fireEvent.click(screen.getByLabelText('Abrir conversación con Revisión')); });
  expect(create).toHaveBeenCalledExactlyOnceWith({ provider: 'local', model: 'prueba', profile_id: 'p2' });
  expect(screen.getByLabelText('Mensaje para el agente').textContent).toBe('Revisa el documento');
});

it('crea un solo primer chat ante clics rápidos y no cambia la selección al terminar tarde', async () => {
  const profile = {
    id: 'p1', name: 'Revisión', description: '', instructions: 'x', starter: 'Revisa el documento',
    tools: null, created_at: 1, updated_at: 1,
  };
  const first = { ...session, id: 's9', title: 'Revisión inicial', profile: { id: profile.id, name: profile.name } };
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [profile] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const creation = deferred<{ session: AgentSession }>();
  const create = vi.spyOn(agentApi, 'agentSessionCreate').mockReturnValue(creation.promise);
  render(<AgentView />);
  const profileButton = await screen.findByLabelText('Abrir conversación con Revisión');
  await act(async () => { fireEvent.click(profileButton); });
  await act(async () => { fireEvent.click(profileButton); });
  expect(create).toHaveBeenCalledExactlyOnceWith({ provider: 'local', model: 'prueba', profile_id: profile.id });
  await clickChat('Primera');
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [first, session] });
  await act(async () => { creation.resolve({ session: first }); });
  expect(await findChat('Primera')).toHaveAttribute('aria-current', 'page');
  expect(screen.getByLabelText('Mensaje para el agente').textContent).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar búsqueda' }));
  await act(async () => { fireEvent.click(screen.getByLabelText('Abrir conversación con Revisión')); });
  expect((await openBotHistory(profile.name)).getByRole('button', { name: first.title })).toHaveAttribute('aria-current', 'page');
  expect(create).toHaveBeenCalledTimes(1);
});

it.each([false, true])('permite crear otra conversación explícita con el agente (fijado: %s)', async (pinned) => {
  vi.spyOn(aiProvidersApi, 'aiProvidersList').mockResolvedValue({ providers: [
    { id: 'local', label: 'Local', configured: true, has_key: true, needs_key: false, default_model: 'prueba' },
  ] } as never);
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [{
    id: 'p1', name: 'Informe mensual', description: 'Cortes del mes', instructions: 'x', starter: 'Prepara el informe de este mes',
    tools: null, created_at: 1, updated_at: 1,
  }] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [{ ...session, id: 's9', profile: { id: 'p1', name: 'Informe mensual' } }] });
  const create = vi.spyOn(agentApi, 'agentSessionCreate').mockResolvedValue({ session: { ...session, id: 's9', profile: { id: 'p1', name: 'Informe mensual' } } });
  if (pinned) localStorage.setItem('antares-agent-sidebar', JSON.stringify({ pinned: ['p1'] }));
  render(<AgentView />);
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'Opciones de Informe mensual' }));
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Nueva conversación' })); });
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ profile_id: 'p1' }));
  expect(screen.getByLabelText('Mensaje para el agente').textContent).toBe('Prepara el informe de este mes');
});

it('muestra el alcance de memoria solo en Inicio del panel y conserva el modo al volver', async () => {
  const profile = { id: 'p1', name: 'Reportes', description: '', instructions: '', starter: '', tools: null };
  const chat = { ...session, profile: { id: profile.id, name: profile.name } };
  vi.mocked(agentApi.agentProfilesList).mockResolvedValue({ profiles: [profile] });
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [chat] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({ tasks: [], queues: [] });
  const save = vi.spyOn(agentApi, 'agentSessionIncognitoSet').mockResolvedValue({ session: { ...chat, memory_mode: 'own' } });
  localStorage.setItem('antares-agent-session', session.id);
  render(<AgentView />);
  const home = await screen.findByRole('tabpanel', { name: 'Inicio' });
  const select = within(home).getByLabelText('Alcance de memoria');
  expect(within(home).getByRole('button', { name: 'Memoria del agente' })).toBeVisible();
  expect(select).toHaveDisplayValue('Perfil y general compartida');
  expect(select).toHaveAccessibleDescription('Consulta ambas y guarda en el perfil.');
  expect(within(select).getByRole('option', { name: 'Ninguna' })).toHaveAccessibleDescription('No consulta ni guarda recuerdos.');
  expect(within(select).getByRole('option', { name: 'Incógnito' })).toHaveAccessibleDescription('Sin memoria ni borradores en disco.');
  fireEvent.pointerDown(select);
  expect(select).toHaveAttribute('data-pointer');
  fireEvent.keyDown(select, { key: 'Escape' });
  expect(select).not.toHaveAttribute('data-pointer');
  expect(save).not.toHaveBeenCalled();
  await act(async () => { fireEvent.change(select, { target: { value: 'own' } }); });
  expect(save).toHaveBeenCalledWith(session.id, false, 'own');
  fireEvent.click(screen.getByRole('tab', { name: 'Chats' }));
  expect(screen.queryByLabelText('Alcance de memoria')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Memoria del agente' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Inicio' }));
  expect(screen.getByLabelText('Alcance de memoria')).toHaveDisplayValue('Perfil actual');
  expect(screen.getByLabelText('Alcance de memoria')).toHaveAccessibleDescription('Usa solo los recuerdos de este perfil.');
});

it('aplica el alcance del chat antes de enviar y permite volver a la memoria general', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const saving = deferred<{ session: AgentSession }>();
  const save = vi.spyOn(agentApi, 'agentSessionIncognitoSet').mockReturnValueOnce(saving.promise)
    .mockResolvedValueOnce({ session });
  render(<AgentView />);
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'Panel del agente' }));
  const details = screen.getByLabelText('Detalles de la conversación');
  const select = within(details).getByLabelText('Alcance de memoria');
  const composer = screen.getByLabelText('Mensaje para el agente');
  editComposer(composer, 'Consulta');
  select.focus();
  fireEvent.change(select, { target: { value: 'read-only' } });
  expect(save).toHaveBeenCalledWith(session.id, false, 'read-only');
  expect(select).toBeDisabled();
  select.blur();
  fireEvent.keyDown(composer, { key: 'Enter' });
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  await act(async () => saving.resolve({ session: { ...session, memory_mode: 'read-only' } }));
  expect(select).toHaveFocus();
  expect(select).toHaveValue('read-only');
  await act(async () => { fireEvent.change(select, { target: { value: 'default' } }); });
  expect(select).toHaveValue('default');
  await act(async () => { fireEvent.keyDown(composer, { key: 'Enter' }); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledWith(session.id, 'Consulta', expect.any(String), []);
});

it('abre los recuerdos desde el panel de detalles sin cambiar el alcance del chat', async () => {
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentMemoryList').mockResolvedValue({ items: [] });
  render(<AgentView />);
  expect(screen.queryByRole('button', { name: 'Memoria del agente' })).toBeNull();
  await clickChat('Primera');
  expect(screen.queryByRole('button', { name: 'Memoria del agente' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Panel del agente' }));
  const details = within(screen.getByLabelText('Detalles de la conversación'));
  const button = details.getByRole('button', { name: 'Memoria del agente' });
  await act(async () => { fireEvent.click(button); });
  expect(screen.getByLabelText('Buscar recuerdos')).toBeVisible();
  fireEvent.click(button);
  expect(screen.queryByLabelText('Buscar recuerdos')).toBeNull();
  expect(details.getByLabelText('Alcance de memoria')).toHaveValue('default');
});

it('oculta el selector de memoria antes de crear el chat y envía el borrador con los ajustes predeterminados', async () => {
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const create = vi.spyOn(agentApi, 'agentSessionCreate').mockResolvedValue({ session });
  render(<AgentView />);
  await act(async () => {});
  const input = screen.getByLabelText('Mensaje para el agente');
  editComposer(input, 'Un encargo');
  expect(screen.queryByLabelText('Alcance de memoria')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Memoria del agente' })).toBeNull();
  expect(create).not.toHaveBeenCalled();
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0][0]).not.toHaveProperty('memory_mode');
  expect(create.mock.calls[0][0]).not.toHaveProperty('incognito');
  expect(agentApi.agentMessageSend).toHaveBeenCalledWith('s1', 'Un encargo', expect.any(String), []);
});

it('envía el primer texto una sola vez ante doble Enter y conserva lo escrito durante la creación', async () => {
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const created = deferred<{ session: AgentSession }>();
  const create = vi.spyOn(agentApi, 'agentSessionCreate').mockReturnValue(created.promise);
  render(<AgentView />);
  await act(async () => {});
  const input = screen.getByLabelText('Mensaje para el agente');
  expect(input).toBeEnabled();
  editComposer(input, 'Mi primer encargo');
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(create).toHaveBeenCalledExactlyOnceWith({ provider: 'local', model: 'prueba' });
  expect(input.textContent).toBe('Mi primer encargo');
  editComposer(input, 'El siguiente encargo');
  await act(async () => { created.resolve({ session }); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith('s1', 'Mi primer encargo', expect.any(String), []);
  expect(input.textContent).toBe('El siguiente encargo');
});

it('envía el primer mensaje mientras se actualiza el historial y conserva el chat ante una respuesta tardía', async () => {
  const previous = { ...session, id: 's2', title: 'Anterior' };
  const list = vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [previous] });
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  vi.spyOn(agentApi, 'agentSessionCreate').mockResolvedValue({ session });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const admission = deferred<{ accepted: boolean }>();
  vi.mocked(agentApi.agentMessageSend).mockReturnValue(admission.promise);
  render(<AgentView />);
  await act(async () => {});

  const slowHistory = deferred<{ sessions: AgentSession[] }>();
  list.mockResolvedValue({ sessions: [session, previous] }).mockReturnValueOnce(slowHistory.promise);
  const input = screen.getByLabelText('Mensaje para el agente');
  editComposer(input, 'Primer encargo');
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith(session.id, 'Primer encargo', expect.any(String), []);
  expect(await findChat(session.title)).toHaveAttribute('aria-current', 'page');

  await act(async () => { admission.resolve({ accepted: true }); });
  await act(async () => { slowHistory.resolve({ sessions: [previous] }); });
  expect(await findChat(session.title)).toHaveAttribute('aria-current', 'page');
});

it('mantiene activo el primer turno mientras espera la aceptación del mensaje', async () => {
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [] });
  vi.spyOn(agentApi, 'agentSessionCreate').mockResolvedValue({ session });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const send = deferred<{ accepted: boolean }>();
  vi.mocked(agentApi.agentMessageSend).mockReturnValue(send.promise);
  render(<AgentView />);
  await act(async () => {});
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Primer encargo');
  await act(async () => { fireEvent.keyDown(screen.getByLabelText('Mensaje para el agente'), { key: 'Enter' }); });
  expect(within(screen.getByRole('status', { name: 'Avisos del agente' })).getByText('Trabajando en ello')).toBeInTheDocument();
  await act(async () => { send.resolve({ accepted: true }); });
});

it('conserva el primer borrador sin proveedor y no crea ni envía una conversación', async () => {
  const create = vi.spyOn(agentApi, 'agentSessionCreate');
  render(<AgentView />);
  await act(async () => {});
  const input = screen.getByLabelText('Mensaje para el agente');
  editComposer(input, 'Encargo pendiente');
  expect(input).toBeEnabled();
  expect(screen.getByLabelText('Enviar')).toBeDisabled();
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
  expect(input.textContent).toBe('Encargo pendiente');
  expect(addToast).toHaveBeenCalledWith({ message: 'Elige un proveedor IA', type: 'error' });
  expect(create).not.toHaveBeenCalled();
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
});

it('conserva el primer borrador si falla la creación y permite volver a enviarlo', async () => {
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const create = vi.spyOn(agentApi, 'agentSessionCreate')
    .mockRejectedValueOnce(new Error('No se pudo crear')).mockResolvedValue({ session });
  render(<AgentView />);
  await act(async () => {});
  const input = screen.getByLabelText('Mensaje para el agente');
  editComposer(input, 'Primer encargo');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  expect(input.textContent).toBe('Primer encargo');
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  expect(addToast).toHaveBeenCalledWith({ message: 'No se pudo crear', type: 'error' });
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  expect(create).toHaveBeenCalledTimes(2);
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith('s1', 'Primer encargo', expect.any(String), []);
  expect(input.textContent).toBe('');
});

it('reintenta el texto con la misma identidad si se pierde la respuesta de aceptación', async () => {
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [] });
  const create = vi.spyOn(agentApi, 'agentSessionCreate').mockResolvedValue({ session });
  const accepted = new Set<string>();
  vi.mocked(agentApi.agentMessageSend).mockImplementation(async (_session, _content, requestId) => {
    if (accepted.has(requestId)) return { accepted: true, duplicate: true };
    accepted.add(requestId);
    throw new Error('Respuesta perdida');
  });
  localStorage.setItem('antares-agent-session', 's1');
  render(<AgentView />);
  await act(async () => {});
  const input = screen.getByLabelText('Mensaje para el agente');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (input.textContent !== 'Encargo aceptado') editComposer(input, 'Encargo aceptado');
    await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  }
  expect(agentApi.agentMessageSend).toHaveBeenCalledTimes(2);
  expect(create).toHaveBeenCalledTimes(1);
  expect(accepted.size).toBe(1);
});

it('marca el estado desactualizado si falla el sondeo y lo recupera sin perder el historial', async () => {
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true,
    messages: [{ role: 'assistant', content: 'Última respuesta recibida', ts: 1 }] });
  localStorage.setItem('antares-agent-session', 's1');
  vi.useFakeTimers();
  render(<AgentView />);
  await act(async () => {});
  expect(screen.getByText('Última respuesta recibida')).toBeVisible();
  list.mockRejectedValueOnce(new Error('Sin conexión'));
  await act(async () => { vi.advanceTimersByTime(1500); });
  expect(screen.getByRole('region', { name: 'Atención del agente' })).toHaveTextContent(/El estado mostrado puede estar desactualizado/);
  expect(screen.getByText('Última respuesta recibida')).toBeVisible();
  expect(screen.queryByText('Trabajando en ello')).not.toBeInTheDocument();
  list.mockResolvedValue({ ...empty, messages: [{ role: 'assistant', content: 'Respuesta confirmada', ts: 2 }] });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reintentar actualización' })); });
  expect(screen.queryByText(/El estado mostrado puede estar desactualizado/)).not.toBeInTheDocument();
  expect(screen.getByText('Respuesta confirmada')).toBeVisible();
});

it('muestra la bienvenida sin sugerencias de mensajes predefinidos', async () => {
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  render(<AgentView />);
  await act(async () => {});
  expect(screen.getByText(/^Puedo ayudarte a preparar informes/)).toBeVisible();
  const composer = screen.getByRole('textbox', { name: 'Mensaje para el agente' });
  expect(composer).toHaveAttribute('aria-placeholder', 'Escribe un mensaje…');
  expect(composer).toHaveAttribute('title', expect.stringContaining('@ para mencionar · / para usar una skill'));
  expect(screen.queryByRole('group', { name: 'Sugerencias' })).not.toBeInTheDocument();
});

it('crea la conversación con el modelo real elegido en el selector', async () => {
  vi.spyOn(aiProvidersApi, 'aiProvidersList').mockResolvedValue({ providers: [
    { id: 'local', label: 'Local', configured: true, has_key: true, needs_key: false, default_model: 'prueba' },
  ] } as never);
  const status = vi.spyOn(aiProvidersApi, 'aiProviderStatus').mockResolvedValue({ provider: {
    id: 'local', label: 'Local', description: '', docs: '', editable_base_url: false, default_base_url: '', default_model: 'prueba',
    provider: 'openai', configured: true, has_key: true, key_masked: null, base_url: '', needs_key: false,
    reachable: true, models_count: 2, models: ['prueba', 'otro-modelo'], error: null,
  } });
  vi.spyOn(agentApi, 'agentSessionsList').mockResolvedValue({ sessions: [] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const create = vi.spyOn(agentApi, 'agentSessionCreate').mockResolvedValue({ session: { ...session, id: 's8' } });
  render(<AgentView />);
  await act(async () => {});
  openComposerOptions();
  const trigger = screen.getByRole('button', { name: 'Elegir proveedor y modelo' });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: 'Modelos disponibles' });
  const options = within(within(dialog).getByRole('group', { name: 'Local' }));
  await options.findByRole('option', { name: 'otro-modelo' });
  expect(options.getByRole('option', { name: 'prueba' })).toHaveAttribute('aria-selected', 'true');
  expect(status).toHaveBeenCalledWith('local');
  fireEvent.change(within(dialog).getByRole('combobox', { name: 'Buscar modelo' }), { target: { value: 'OTRO' } });
  expect(options.queryByRole('option', { name: 'prueba' })).not.toBeInTheDocument();
  fireEvent.click(options.getByRole('option', { name: 'otro-modelo' }));
  expect(dialog).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  editComposer(screen.getByRole('textbox', { name: 'Mensaje para el agente' }), 'Primer mensaje');
  const send = screen.getByRole('button', { name: 'Enviar' });
  await act(async () => { fireEvent.click(send); });
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ provider: 'local', model: 'otro-modelo' }));
});

it('cambia de proveedor y modelo en el chat actual y conserva la selección si falla otro cambio', async () => {
  const provider = {
    id: 'local', label: 'Local', description: '', docs: '', editable_base_url: false, default_base_url: '', default_model: 'prueba',
    provider: 'openai', configured: true, has_key: true, key_masked: null, base_url: '', needs_key: false,
  };
  const remote = { ...provider, id: 'openai', label: 'OpenAI', default_model: 'gpt-4o' };
  vi.spyOn(aiProvidersApi, 'aiProvidersList').mockResolvedValue({ providers: [provider, remote] });
  const status = vi.spyOn(aiProvidersApi, 'aiProviderStatus').mockImplementation(async (id) => ({ provider: {
    ...(id === remote.id ? remote : provider), reachable: true, models_count: 2,
    models: id === remote.id ? ['gpt-4o', 'gpt-4.1'] : ['prueba', 'otro-modelo'], error: null,
  } }));
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty,
    messages: [{ role: 'assistant', content: 'Respuesta anterior', ts: 1 }],
  });
  const save = deferred<{ session: AgentSession }>();
  const set = vi.spyOn(agentApi, 'agentSessionModelSet').mockReturnValueOnce(save.promise).mockRejectedValueOnce(new Error('Proveedor no disponible'));
  const create = vi.spyOn(agentApi, 'agentSessionCreate');
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  openComposerOptions();
  const trigger = screen.getByRole('button', { name: 'Elegir proveedor y modelo' });
  fireEvent.click(trigger);
  const remoteOptions = within(await screen.findByRole('group', { name: 'OpenAI' }));
  const next = await remoteOptions.findByRole('option', { name: 'gpt-4.1' });
  await within(screen.getByRole('group', { name: 'Local' })).findByRole('option', { name: 'otro-modelo' });
  expect(status).toHaveBeenCalledWith('local');
  expect(status).toHaveBeenCalledWith('openai');
  fireEvent.click(next);
  expect(set).toHaveBeenCalledWith('s1', 'openai', 'gpt-4.1');
  expect(trigger).toBeDisabled();
  expect(screen.getByText('Respuesta anterior')).toBeVisible();
  await act(async () => { save.resolve({ session: { ...session, provider: 'openai', model: 'gpt-4.1' } }); });
  expect(trigger).toHaveTextContent('gpt-4.1');
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole('option', { name: /prueba/ }));
  expect(set).toHaveBeenLastCalledWith('s1', 'local', 'prueba');
  await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ message: 'Proveedor no disponible' })));
  expect(trigger).toHaveTextContent('gpt-4.1');
  expect(screen.getByText('Respuesta anterior')).toBeVisible();
  list.mockResolvedValue({ ...empty, running: true });
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Continúa');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  expect(trigger).toBeDisabled();
  expect(agentApi.agentMessageSend).toHaveBeenCalledWith('s1', 'Continúa', expect.any(String), []);
});

it('recarga la conversación en cuanto el motor avisa de un cambio, sin esperar al sondeo', async () => {
  let notify: ((method: string, params: unknown) => void) | null = null;
  vi.spyOn(window.electronAPI, 'onNotify').mockImplementation((cb) => { notify = cb; return () => { notify = null; }; });
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  localStorage.setItem('antares-agent-session', 's1');
  render(<AgentView />);
  await waitFor(() => expect(list).toHaveBeenCalled());
  const before = list.mock.calls.length;
  await act(async () => { notify?.('agent.changed', { session_id: 'otra' }); });
  expect(list.mock.calls.length).toBe(before);
  list.mockResolvedValue({ ...empty, messages: [{ role: 'assistant', content: 'Respuesta en vivo', ts: 2 }] });
  await act(async () => { notify?.('agent.changed', { session_id: 's1' }); });
  expect(await screen.findByText('Respuesta en vivo')).toBeInTheDocument();
});

it('prioriza la aprobación y la pregunta, y anuncia cada pregunta una sola vez', async () => {
  const update = agentUpdates();
  const question = { id: 'q1', session_id: 's1', questions: [{ id: 'name', prompt: '¿Qué nombre uso?' }] };
  const approval = { id: 'a1', session_id: 's1', call_id: 'c1', method: 'fs_write', params: {}, status: 'pending' as const, created_at: 1, decided_at: null };
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, questions: [question], pending_approvals: [approval] });
  localStorage.setItem('antares-agent-session', 's1');
  render(<AgentView />);
  await act(async () => {});
  expect(screen.queryByRole('region', { name: 'Atención del agente' })).not.toBeInTheDocument();
  expect(screen.queryByText('Hay una acción pendiente de tu aprobación.')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Revisar acción' })).not.toBeInTheDocument();
  list.mockResolvedValue({ ...empty, questions: [question] });
  await act(async () => { update(); });
  const attention = screen.getByRole('region', { name: 'Atención del agente' });
  expect(within(attention).getByRole('button', { name: 'Responder' })).toBeVisible();
  const announcement = screen.getByRole('status', { name: 'Avisos del agente' });
  expect(announcement).toHaveTextContent('El agente necesita tu respuesta para continuar.');
  const mutations = vi.fn();
  const observer = new MutationObserver(mutations);
  observer.observe(announcement, { childList: true, subtree: true, characterData: true });
  await act(async () => { update(); });
  expect(mutations).not.toHaveBeenCalled();
  list.mockResolvedValue({ ...empty, questions: [{ ...question, id: 'q2' }] });
  await act(async () => { update(); });
  expect(mutations).toHaveBeenCalledTimes(1);
  observer.disconnect();
});

it('conserva el foco al llegar una pregunta y lo lleva a la respuesta solo al elegir Responder', async () => {
  const update = agentUpdates();
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  localStorage.setItem('antares-agent-session', 's1');
  render(<AgentView />);
  await act(async () => {});
  const composer = screen.getByLabelText('Mensaje para el agente');
  composer.focus();
  list.mockResolvedValue({ ...empty, questions: [{ id: 'q1', session_id: 's1', questions: [{ id: 'name', prompt: 'Nombre del informe' }] }] });
  await act(async () => { update(); });
  expect(composer).toHaveFocus();
  fireEvent.click(within(screen.getByRole('region', { name: 'Atención del agente' })).getByRole('button', { name: 'Responder' }));
  expect(screen.getByLabelText('Nombre del informe')).toHaveFocus();
});

it('muestra la pregunta junto al mensaje del agente y conserva la respuesta al volver al chat', async () => {
  localStorage.setItem('antares-agent-session', 's1');
  const question = { id: 'q1', session_id: 's1', questions: [{ id: 'format', prompt: '¿Qué formato prefieres?', options: ['PDF', 'Excel'] }] };
  const call = { id: 'c1', name: 'ask_user', params: { questions: question.questions }, gated: false, status: 'running' as const };
  const asking = { role: 'assistant' as const, content: 'Puedo preparar el informe.', ts: 2, tool_calls: [call] };
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, messages: [asking], running: true, questions: [question] });
  const answer = vi.spyOn(agentApi, 'agentQuestionAnswer').mockImplementation(async () => {
    list.mockResolvedValue({ ...empty, messages: [
      { ...asking, tool_calls: [{ ...call, status: 'done', result: '{"answers":{"format":"Excel"}}' }] },
      { role: 'assistant', content: 'Prepararé la hoja de cálculo.', ts: 3 },
    ] });
    return { question };
  });
  const view = render(<AgentView />);
  const greeting = await screen.findByText('Puedo preparar el informe.');
  const form = screen.getByRole('form', { name: 'Pregunta del agente' });
  expect(greeting.closest('.agent-turn')).toContainElement(form);
  fireEvent.click(within(form).getByRole('button', { name: 'Excel' }));
  const receipt = await screen.findByRole('region', { name: 'Pregunta respondida' });
  expect(receipt).toHaveTextContent('Excel');
  expect(receipt.compareDocumentPosition(screen.getByText('Prepararé la hoja de cálculo.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(answer).toHaveBeenCalledExactlyOnceWith('s1', 'q1', { format: 'Excel' });
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  view.unmount();
  render(<AgentView />);
  expect(await screen.findByRole('region', { name: 'Pregunta respondida' })).toHaveTextContent('Excel');
  expect(screen.queryByRole('form', { name: 'Pregunta del agente' })).not.toBeInTheDocument();
});

it('permite cambiar una opción, escribir una respuesta propia y reintentar el envío', async () => {
  localStorage.setItem('antares-agent-session', 's1');
  const question = { id: 'q1', session_id: 's1', questions: [
    { id: 'format', prompt: 'Formato', options: ['PDF', 'Excel'] }, { id: 'title', prompt: 'Título' },
  ] };
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, questions: [question] });
  const answer = vi.spyOn(agentApi, 'agentQuestionAnswer').mockRejectedValueOnce(new Error('Prueba de desconexión')).mockImplementation(async () => {
    list.mockResolvedValue(empty);
    return { question };
  });
  render(<AgentView />);
  const form = within(await screen.findByRole('form', { name: 'Pregunta del agente' }));
  expect(form.getByRole('textbox', { name: 'Título' })).toBeVisible();
  expect(form.getByRole('textbox', { name: 'Formato' })).toBeVisible();
  fireEvent.click(form.getByRole('button', { name: 'PDF' }));
  expect(form.getByRole('button', { name: 'PDF' })).toHaveAttribute('aria-pressed', 'true');
  form.getByRole('button', { name: 'Excel' }).focus();
  fireEvent.keyDown(form.getByRole('button', { name: 'Excel' }), { key: 'b' });
  expect(form.getByRole('button', { name: 'Excel' })).toHaveAttribute('aria-pressed', 'true');
  expect(answer).not.toHaveBeenCalled();
  fireEvent.change(form.getByRole('textbox', { name: 'Formato' }), { target: { value: 'CSV' } });
  const submit = form.getByRole('button', { name: 'Responder', exact: true });
  expect(submit).toBeDisabled();
  fireEvent.change(form.getByRole('textbox', { name: 'Título' }), { target: { value: 'Entregas' } });
  fireEvent.click(submit);
  await waitFor(() => expect(addToast).toHaveBeenCalledWith({ message: 'Prueba de desconexión', type: 'error' }));
  expect(form.getByRole('textbox', { name: 'Título' })).toHaveValue('Entregas');
  fireEvent.click(submit);
  await waitFor(() => expect(screen.queryByRole('form', { name: 'Pregunta del agente' })).not.toBeInTheDocument());
  expect(answer).toHaveBeenCalledTimes(2);
  expect(answer).toHaveBeenLastCalledWith('s1', 'q1', { format: 'CSV', title: 'Entregas' });
});

it('responde preguntas multiSelect con encabezado y descripciones uniendo las opciones elegidas', async () => {
  localStorage.setItem('antares-agent-session', 's1');
  const question = { id: 'q1', session_id: 's1', questions: [
    { id: 'extras', prompt: '¿Qué incluyo?', header: 'Contenido', multiSelect: true,
      options: [{ label: 'Gráficos', description: 'Tendencias del trimestre' }, { label: 'Anexos' }, { label: 'Portada' }] },
  ] };
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, questions: [question] });
  const answer = vi.spyOn(agentApi, 'agentQuestionAnswer').mockImplementation(async () => {
    list.mockResolvedValue(empty);
    return { question };
  });
  render(<AgentView />);
  const form = within(await screen.findByRole('form', { name: 'Pregunta del agente' }));
  expect(form.getByText('Contenido')).toBeInTheDocument();
  expect(form.getByText('Tendencias del trimestre')).toBeInTheDocument();
  const submit = form.getByRole('button', { name: 'Responder', exact: true });
  expect(submit).toBeDisabled();
  fireEvent.click(form.getByRole('button', { name: /Gráficos/ }));
  fireEvent.click(form.getByRole('button', { name: 'Anexos' }));
  expect(form.getByRole('button', { name: /Gráficos/ })).toHaveAttribute('aria-pressed', 'true');
  expect(submit).not.toBeDisabled();
  fireEvent.click(form.getByRole('button', { name: /Gráficos/ }));
  expect(form.getByRole('button', { name: /Gráficos/ })).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(form.getByRole('button', { name: /Gráficos/ }));
  fireEvent.click(submit);
  await waitFor(() => expect(screen.queryByRole('form', { name: 'Pregunta del agente' })).not.toBeInTheDocument());
  expect(answer).toHaveBeenCalledExactlyOnceWith('s1', 'q1', { extras: 'Gráficos; Anexos' });
});

it.each([false, true])('muestra el resultado sin arrastrar el historial cuando se lee arriba: %s', async (readingAbove) => {
  const update = agentUpdates();
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty,
    messages: [{ role: 'assistant', content: 'Respuesta anterior', ts: 1 }] });
  localStorage.setItem('antares-agent-session', 's1');
  render(<AgentView />);
  await act(async () => {});
  const transcript = screen.getByRole('region', { name: 'Mensajes' });
  Object.defineProperties(transcript, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 200 } });
  transcript.scrollTop = readingAbove ? 0 : 800;
  fireEvent.scroll(transcript);
  vi.mocked(transcript.scrollTo).mockClear();
  list.mockResolvedValue({ ...empty, messages: [{ role: 'assistant', content: 'Respuesta anterior', ts: 1 }],
    artifacts: [{ id: 'result', family: 'canvas', template_id: 'doc', template_revision: 'r1',
      files: [{ name: 'informe.pdf', sha256: 'hash', pages: 1, mime: 'application/pdf', size: 20 }] }] });
  await act(async () => { update(); });
  expect(screen.queryByRole('region', { name: 'Atención del agente' })).not.toBeInTheDocument();
  if (readingAbove) {
    expect(transcript.scrollTo).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Ir al final/ })).toBeVisible();
  } else expect(transcript.scrollTo).toHaveBeenCalledWith({ top: 1000 });
  expect(screen.getByRole('region', { name: 'Documento informe.pdf' })).toBeInTheDocument();
});

it('explica la actividad sin anunciar de nuevo los segundos transcurridos', async () => {
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true,
    messages: [{ role: 'assistant', content: '', ts: 1, tool_calls: [{ id: 'read', name: 'fs_read', params: {}, gated: false, status: 'running' }] }] });
  localStorage.setItem('antares-agent-session', 's1');
  vi.useFakeTimers();
  render(<AgentView />);
  await act(async () => {});
  expect(screen.getByRole('status', { name: 'Avisos del agente' })).toHaveTextContent('Leyendo el archivo');
  const announcement = screen.getByRole('status', { name: 'Avisos del agente' });
  const mutations = vi.fn();
  const observer = new MutationObserver(mutations);
  observer.observe(announcement, { childList: true, subtree: true, characterData: true });
  await act(async () => { vi.advanceTimersByTime(3000); });
  expect(list).toHaveBeenCalled();
  expect(mutations).not.toHaveBeenCalled();
  observer.disconnect();
});

it('respeta movimiento reducido al ir al final del historial', async () => {
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: query === '(prefers-reduced-motion: reduce)', media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty,
    messages: [{ role: 'assistant', content: 'Respuesta larga', ts: 1 }],
  });
  localStorage.setItem('antares-agent-session', 's1');
  render(<AgentView />);
  await act(async () => {});
  const transcript = screen.getByRole('region', { name: 'Mensajes' });
  expect(screen.queryByRole('button', { name: /Ir al final/ })).not.toBeInTheDocument();
  Object.defineProperties(transcript, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 200 } });
  fireEvent.scroll(transcript);
  vi.mocked(transcript.scrollTo).mockClear();
  const jump = screen.getByRole('button', { name: /Ir al final/ });
  expect(transcript.nextElementSibling).toHaveClass('h-0', 'shrink-0');
  expect(transcript.nextElementSibling).toContainElement(jump);
  expect(jump).toHaveClass('absolute');
  fireEvent.click(jump);
  expect(transcript.scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'instant' });
  expect(jump).not.toBeInTheDocument();
});

it.each([false, true])('sigue el final cuando un turno crece sin mensajes nuevos salvo si se lee arriba: %s', async (readingAbove) => {
  const resized: ResizeObserverCallback[] = [];
  const observe = vi.fn<(element: Element) => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resized.push(callback); }
    observe = observe;
    disconnect() {}
  });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true,
    messages: [{ role: 'assistant', content: 'Respuesta parcial', partial: true, ts: 1 }] });
  localStorage.setItem('antares-agent-session', 's1');
  render(<AgentView />);
  await act(async () => {});
  const transcript = screen.getByRole('region', { name: 'Mensajes' });
  expect(observe).toHaveBeenCalledWith(transcript);
  expect(transcript.querySelector('.agent-transcript-turn')).toHaveTextContent('Respuesta parcial');
  Object.defineProperties(transcript, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 200 } });
  transcript.scrollTop = readingAbove ? 0 : 800;
  fireEvent.scroll(transcript);
  vi.mocked(transcript.scrollTo).mockClear();
  Object.defineProperty(transcript, 'scrollHeight', { configurable: true, value: 1400 });
  act(() => { for (const callback of resized) callback([], {} as ResizeObserver); });
  if (readingAbove) expect(transcript.scrollTo).not.toHaveBeenCalled();
  else expect(transcript.scrollTo).toHaveBeenCalledWith({ top: 1400 });
  vi.unstubAllGlobals();
});

it('deja la cadena fuera del chat cuando la respuesta progresiva termina', async () => {
  const update = agentUpdates();
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true,
    messages: [{ role: 'assistant', content: 'Respuesta parcial', reasoning: 'Comparando documentos', partial: true, ts: 1 }] });
  localStorage.setItem('antares-agent-session', 's1');
  render(<AgentView />);
  await act(async () => {});
  expect(screen.queryByText('Comparando documentos')).not.toBeInTheDocument();
  expect(screen.getByText('Respuesta parcial')).toBeVisible();
  list.mockResolvedValue({ ...empty, messages: [{ role: 'assistant', content: 'Respuesta final', reasoning: 'Comparando documentos', ts: 2 }] });
  await act(async () => { update(); });
  expect(screen.queryByText('Comparando documentos')).not.toBeInTheDocument();
  expect(screen.getByText('Respuesta final')).toBeVisible();
});

it('no anuncia una pregunta del chat anterior al cambiar de conversación', async () => {
  const second = { ...session, id: 's2', title: 'Segunda' };
  const loading = deferred<Snapshot>();
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session, second] });
  vi.spyOn(agentApi, 'agentMessagesList').mockImplementation((id) => id === 's2' ? loading.promise : Promise.resolve({
    ...empty, questions: [{ id: 'q1', session_id: 's1', questions: [{ id: 'name', prompt: 'Nombre' }] }],
  }));
  localStorage.setItem('antares-agent-session', 's1');
  render(<AgentView />);
  await act(async () => {});
  const announcements: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) announcements.push(node.textContent || '');
  });
  observer.observe(screen.getByRole('status', { name: 'Avisos del agente' }), { childList: true, subtree: true });
  await clickChat('Segunda');
  expect(announcements).not.toContain('El agente necesita tu respuesta para continuar.');
  expect(screen.queryByRole('region', { name: 'Atención del agente' })).not.toBeInTheDocument();
  observer.disconnect();
  await act(async () => { loading.resolve(empty); });
});

it('confirma la recepción solo tras la admisión y conserva ese recibo si falla el refresco', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const admitted = deferred<{ accepted: boolean }>();
  vi.mocked(agentApi.agentMessageSend).mockReturnValue(admitted.promise);
  render(<AgentView />);
  await act(async () => {});
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Prepara el informe');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  const receipts = within(screen.getByRole('region', { name: 'Estado de los envíos' }));
  expect(receipts.getByText('Enviando mensaje…')).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Mensajes en cola' })).not.toBeInTheDocument();
  expect(receipts.queryByText('Mensaje recibido.')).not.toBeInTheDocument();
  const transcript = within(screen.getByRole('region', { name: 'Mensajes' }));
  expect(transcript.getByText('Enviando tu mensaje')).toBeVisible();
  expect(transcript.getByText('Prepara el informe')).toBeVisible();
  expect(screen.getByRole('region', { name: 'Estado de los envíos' })).toHaveClass('sr-only');
  expect(transcript.queryByText('Trabajando en ello')).not.toBeInTheDocument();
  list.mockRejectedValue(new Error('No se pudo leer el historial'));
  await act(async () => { admitted.resolve({ accepted: true }); });
  expect(transcript.getByText('Prepara el informe')).toBeVisible();
  expect(receipts.getByText('Mensaje recibido.')).toBeVisible();
  expect(screen.getByRole('region', { name: 'Estado de los envíos' })).toHaveClass('sr-only');
  expect(within(screen.getByRole('region', { name: 'Atención del agente' })).getByText(/El estado mostrado puede estar desactualizado/)).toBeVisible();
});

it('retira el mensaje optimista cuando llega el historial o cuando el envío falla', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const admitted = deferred<{ accepted: boolean }>();
  vi.mocked(agentApi.agentMessageSend).mockReturnValueOnce(admitted.promise).mockRejectedValueOnce(new Error('Sin conexión'));
  render(<AgentView />);
  await act(async () => {});
  const transcript = within(screen.getByRole('region', { name: 'Mensajes' }));
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Primer encargo');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  expect(transcript.getAllByText('Primer encargo')).toHaveLength(1);
  list.mockResolvedValue({ ...empty, messages: [{ id: 1, role: 'user', content: 'Primer encargo', ts: 1 }] });
  await act(async () => { admitted.resolve({ accepted: true }); });
  expect(transcript.getAllByText('Primer encargo')).toHaveLength(1);
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Segundo encargo');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  expect(transcript.queryByText('Segundo encargo')).not.toBeInTheDocument();
  expect(screen.getByText('Recepción sin confirmar.')).toBeVisible();
});

it('pone el campo de escritura antes de los controles y despliega las opciones con el botón más', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(aiProvidersApi, 'aiProviderStatus').mockResolvedValue({
    provider: { ...suggestionProvider, reachable: true, models_count: 2, models: ['prueba', 'otro-modelo'], error: null },
  });
  const saveModel = vi.spyOn(agentApi, 'agentSessionModelSet')
    .mockResolvedValueOnce({ session: { ...session, model: 'otro-modelo' } })
    .mockResolvedValueOnce({ session });
  render(<AgentView />);
  await act(async () => {});
  const composer = within(screen.getByRole('group', { name: 'Redactar mensaje' }));
  const input = composer.getByRole('textbox', { name: 'Mensaje para el agente' });
  const trigger = composer.getByRole('button', { name: 'Opciones del mensaje' });
  expect(input.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(composer.queryByRole('button', { name: 'Elegir proveedor y modelo' })).not.toBeInTheDocument();
  expect(composer.getByRole('button', { name: 'Enviar' })).toBeVisible();
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(composer.queryByRole('button', { name: 'Adjuntar archivos' })).not.toBeInTheDocument();

  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const options = within(composer.getByRole('group', { name: 'Opciones del mensaje' }));
  const attach = options.getByRole('button', { name: 'Adjuntar archivos' });
  const model = options.getByRole('button', { name: 'Elegir proveedor y modelo' });
  expect(model).toBeVisible();
  expect(within(model).getByText('Modelo')).toBeVisible();
  expect(within(model).getByText(session.model)).toBeVisible();
  expect(attach).toBeVisible();
  expect(attach).toHaveAccessibleDescription('Solo lectura para el agente');
  expect(attach).toHaveFocus();
  expect(options.getByRole('button', { name: 'Seleccionar carpeta de trabajo' })).toHaveAccessibleDescription('Sin seleccionar');
  expect(options.getByRole('button', { name: 'Permisos: Aprobar por mí' })).toHaveTextContent('Aprobar por mí');
  fireEvent.keyDown(attach, { key: 'Escape' });
  expect(trigger).toHaveFocus();
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(composer.queryByRole('group', { name: 'Opciones del mensaje' })).not.toBeInTheDocument();
  expect(model).not.toBeVisible();
  expect(screen.queryByText('Mayús + Intro para una nueva línea')).not.toBeInTheDocument();

  fireEvent.click(trigger);
  const permissions = composer.getByRole('button', { name: 'Permisos: Aprobar por mí' });
  fireEvent.click(permissions);
  const permissionMenu = screen.getByRole('menu', { name: 'Permisos del agente' });
  fireEvent.pointerDown(within(permissionMenu).getByRole('menuitemradio', { name: /Aprobar por mí/ }));
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  fireEvent.pointerDown(input);
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(composer.queryByRole('group', { name: 'Opciones del mensaje' })).not.toBeInTheDocument();

  fireEvent.click(trigger);
  fireEvent.click(model);
  const other = await screen.findByRole('option', { name: 'otro-modelo' });
  fireEvent.pointerDown(other);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(other);
  await waitFor(() => expect(model).toHaveTextContent('otro-modelo'));
  expect(saveModel).toHaveBeenLastCalledWith(session.id, session.provider, 'otro-modelo');

  fireEvent.click(model);
  fireEvent.click(await screen.findByRole('option', { name: 'prueba' }));
  await waitFor(() => expect(model).toHaveTextContent('prueba'));
  expect(saveModel).toHaveBeenLastCalledWith(session.id, session.provider, 'prueba');
});

it('mantiene un único selector de permisos cuando también hay selector de razonamiento', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const approval: AgentApproval = {
    id: 'a1', session_id: session.id, call_id: 'c1', method: 'fs_write', params: {},
    status: 'pending', created_at: 1, decided_at: null, channel: 'files',
  };
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({
    sessions: [{ ...session, reasoning_levels: ['high', 'xhigh', 'max'], reasoning_effort: 'max' }],
  });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, pending_approvals: [approval] });
  render(<AgentView />);
  await act(async () => {});
  openComposerOptions();
  const options = within(screen.getByRole('group', { name: 'Opciones del mensaje' }));
  expect(options.getAllByRole('button', { name: /^Permisos:/ })).toHaveLength(1);
  expect(options.getByRole('button', { name: /^Razonamiento:/ })).toHaveTextContent('RazonamientoMáximo');
});

it('un mensaje sin aceptación conserva su borrador y ofrece recuperar la misma petición', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.mocked(agentApi.agentMessageSend).mockResolvedValueOnce({ accepted: false });
  render(<AgentView />);
  await act(async () => {});
  const input = screen.getByLabelText('Mensaje para el agente');
  editComposer(input, 'Ordena este informe');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  expect(input.textContent).toBe('Ordena este informe');
  expect(screen.getByText('Recepción sin confirmar.')).toBeVisible();
  const original = vi.mocked(agentApi.agentMessageSend).mock.calls[0];
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reintentar envío: Ordena este informe' })); });
  expect(vi.mocked(agentApi.agentMessageSend).mock.calls[1]).toEqual(original);
  expect(input.textContent).toBe('');
  expect(screen.getByText('Mensaje recibido.')).toBeVisible();
});

it('ignora Intro repetido y composición IME sin impedir Shift+Intro', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  render(<AgentView />);
  await act(async () => {});
  const input = screen.getByLabelText('Mensaje para el agente');
  editComposer(input, 'Un encargo');
  await act(async () => {
    fireEvent.keyDown(input, { key: 'Enter', repeat: true });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  });
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  expect(input.textContent).toBe('Un encargo');
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith('s1', 'Un encargo', expect.any(String), []);
});

it.each(['texto nuevo', 'texto idéntico editado', 'adjunto nuevo', 'adjunto quitado'])('recupera el payload original y conserva un borrador con %s', async (change) => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentAttach')
    .mockResolvedValueOnce({ attachments: [{ id: 'a1', name: 'original.pdf', kind: 'files' }] })
    .mockResolvedValueOnce({ attachments: [{ id: 'a2', name: 'nuevo.pdf', kind: 'files' }] });
  const admitted = deferred<{ accepted: boolean; duplicate: boolean }>();
  vi.mocked(agentApi.agentMessageSend).mockRejectedValueOnce(new Error('Respuesta perdida')).mockReturnValueOnce(admitted.promise);
  render(<AgentView />);
  await act(async () => {});
  openComposerOptions();
  await act(async () => { fireEvent.click(screen.getByLabelText('Adjuntar archivos')); });
  const input = screen.getByLabelText('Mensaje para el agente');
  editComposer(input, 'Encargo original');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  expect(input.textContent).toBe('Encargo original');
  if (change === 'adjunto nuevo') await act(async () => { fireEvent.click(screen.getByLabelText('Adjuntar archivos')); });
  else if (change === 'adjunto quitado') fireEvent.click(screen.getByLabelText('Quitar original.pdf'));
  else {
    editComposer(input, 'Borrador nuevo');
    if (change === 'texto idéntico editado') editComposer(input, 'Encargo original');
  }
  const original = vi.mocked(agentApi.agentMessageSend).mock.calls[0];
  const retry = screen.getByRole('button', { name: 'Reintentar envío: Encargo original' });
  await act(async () => { fireEvent.click(retry); fireEvent.click(retry); });
  expect(vi.mocked(agentApi.agentMessageSend).mock.calls).toEqual([original, original]);
  expect(screen.getByText('Enviando mensaje…')).toBeVisible();
  await act(async () => { admitted.resolve({ accepted: true, duplicate: true }); });
  expect(input.textContent).toBe(change === 'texto nuevo' ? 'Borrador nuevo' : 'Encargo original');
  expect(screen.queryByText('original.pdf')).not.toBeInTheDocument();
  if (change === 'adjunto nuevo') expect(screen.getByText('nuevo.pdf')).toBeVisible();
});

it.each(['aceptado', 'sin confirmar'])('conserva la edición y adjuntos hechos durante un envío %s', async (result) => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentAttach')
    .mockResolvedValueOnce({ attachments: [{ id: 'a1', name: 'original.pdf', kind: 'files' }] })
    .mockResolvedValueOnce({ attachments: [{ id: 'a2', name: 'nuevo.pdf', kind: 'files' }] });
  const admitted = deferred<{ accepted: boolean }>();
  vi.mocked(agentApi.agentMessageSend).mockReturnValue(admitted.promise);
  render(<AgentView />);
  await act(async () => {});
  openComposerOptions();
  await act(async () => { fireEvent.click(screen.getByLabelText('Adjuntar archivos')); });
  const input = screen.getByLabelText('Mensaje para el agente');
  editComposer(input, 'Primero');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  editComposer(input, 'Segundo');
  await act(async () => { fireEvent.click(screen.getByLabelText('Adjuntar archivos')); });
  await act(async () => { admitted.resolve({ accepted: result === 'aceptado' }); });
  expect(input.textContent).toBe('Segundo');
  expect(screen.getByText('nuevo.pdf')).toBeVisible();
  expect(vi.mocked(agentApi.agentMessageSend).mock.calls[0]).toEqual(['s1', 'Primero', expect.any(String), ['a1']]);
});

it('captura el mensaje antes de esperar a que se cree el primer chat', async () => {
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [suggestionProvider] });
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const creation = deferred<{ session: AgentSession }>();
  vi.spyOn(agentApi, 'agentSessionCreate').mockReturnValue(creation.promise);
  render(<AgentView />);
  await act(async () => {});
  const input = screen.getByLabelText('Mensaje para el agente');
  editComposer(input, 'Primer encargo');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  editComposer(input, 'Encargo siguiente');
  await act(async () => { creation.resolve({ session }); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith('s1', 'Primer encargo', expect.any(String), []);
  expect(input.textContent).toBe('Encargo siguiente');
});

it.each(['aceptado', 'sin confirmar'])('mantiene el recibo de un envío %s en su chat al navegar', async (result) => {
  const second = { ...session, id: 's2', title: 'Segunda' };
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({ sessions: [session, second] });
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const admitted = deferred<{ accepted: boolean }>();
  vi.mocked(agentApi.agentMessageSend).mockReturnValue(admitted.promise);
  vi.spyOn(agentApi, 'agentAttach')
    .mockResolvedValueOnce({ attachments: [{ id: 'a1', name: 'original.pdf', kind: 'files' }] })
    .mockResolvedValueOnce({ attachments: [{ id: 'a2', name: 'otro-chat.pdf', kind: 'files' }] });
  render(<AgentView />);
  await act(async () => {});
  const input = screen.getByLabelText('Mensaje para el agente');
  openComposerOptions();
  await act(async () => { fireEvent.click(screen.getByLabelText('Adjuntar archivos')); });
  editComposer(input, 'Encargo del primer chat');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  await clickChat('Segunda');
  editComposer(input, 'Borrador del segundo chat');
  await act(async () => { fireEvent.click(screen.getByLabelText('Adjuntar archivos')); });
  await act(async () => { admitted.resolve({ accepted: result === 'aceptado' }); });
  expect(input.textContent).toBe('Borrador del segundo chat');
  expect(screen.getByText('otro-chat.pdf')).toBeVisible();
  expect(screen.queryByText('original.pdf')).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Estado de los envíos' })).not.toBeInTheDocument();
  await clickChat('Primera');
  const receipts = screen.getByRole('region', { name: 'Estado de los envíos' });
  expect(receipts).toHaveTextContent('Encargo del primer chat');
  expect(receipts).toHaveTextContent(result === 'aceptado' ? 'Mensaje recibido.' : 'Recepción sin confirmar.');
  expect(input.textContent).toBe(result === 'aceptado' ? '' : 'Encargo del primer chat');
  expect(screen.queryByText('otro-chat.pdf')).not.toBeInTheDocument();
  await clickChat('Segunda');
  expect(input.textContent).toBe('Borrador del segundo chat');
  expect(screen.getByText('otro-chat.pdf')).toBeVisible();
});

it('conserva varios envíos no confirmados y muestra la recepción del que se acaba de recuperar', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.mocked(agentApi.agentMessageSend).mockRejectedValueOnce(new Error('Respuesta A perdida')).mockRejectedValueOnce(new Error('Respuesta B perdida'));
  render(<AgentView />);
  await act(async () => {});
  const input = screen.getByLabelText('Mensaje para el agente');
  for (const text of ['Encargo A', 'Encargo B']) {
    editComposer(input, text);
    await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  }
  const receipts = within(screen.getByRole('region', { name: 'Estado de los envíos' }));
  expect(receipts.getByRole('button', { name: 'Reintentar envío: Encargo A' })).toBeVisible();
  expect(receipts.getByRole('button', { name: 'Reintentar envío: Encargo B' })).toBeVisible();
  const original = vi.mocked(agentApi.agentMessageSend).mock.calls[0];
  await act(async () => { fireEvent.click(receipts.getByRole('button', { name: 'Reintentar envío: Encargo A' })); });
  expect(vi.mocked(agentApi.agentMessageSend).mock.calls[2]).toEqual(original);
  expect(receipts.getByText('Mensaje recibido.')).toHaveTextContent('Encargo A');
  expect(receipts.getByRole('button', { name: 'Reintentar envío: Encargo B' })).toBeVisible();
  expect(input.textContent).toBe('Encargo B');
});

it('conserva una indicación fallida de la cola y la recupera con su misma intención tras remontar', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  vi.mocked(agentApi.agentMessageSend).mockResolvedValueOnce({ accepted: false });
  const first = render(<AgentView />);
  await act(async () => {});
  openComposerOptions();
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Usa la plantilla B');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Dejar para después' })); });
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar como corrección')); });
  const original = vi.mocked(agentApi.agentMessageSend).mock.calls[0];
  expect(JSON.parse(localStorage.getItem('antares-agent-queue') || '[]')).toEqual([
    { session: 's1', text: 'Usa la plantilla B', requestId: original[2], attachments: [], failed: true, correction: true },
  ]);
  first.unmount();
  list.mockResolvedValue(empty);
  render(<AgentView />);
  await act(async () => {});
  expect(agentApi.agentMessageSend).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.click(screen.getByTitle('Reintentar el envío pendiente')); });
  expect(vi.mocked(agentApi.agentMessageSend).mock.calls[1]).toEqual(original);
  expect(screen.queryByText('En cola')).not.toBeInTheDocument();
  expect(screen.getByText('Indicación recibida.')).toBeVisible();
});

it.each([
  { correction: false, pending: false }, { correction: true, pending: false },
  { correction: false, pending: true }, { correction: true, pending: true },
])('recupera un envío directo tras remontar con correction=$correction y pending=$pending', async ({ correction, pending }) => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: correction });
  vi.spyOn(agentApi, 'agentAttach').mockResolvedValue({ attachments: [{ id: 'a1', name: 'original.pdf', kind: 'files' }] });
  const admitted = deferred<{ accepted: boolean }>();
  vi.mocked(agentApi.agentMessageSend).mockReturnValueOnce(admitted.promise);
  const first = render(<AgentView />);
  await act(async () => {});
  openComposerOptions();
  await act(async () => { fireEvent.click(screen.getByLabelText('Adjuntar archivos')); });
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Encargo original');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: correction ? 'Indicar ahora' : 'Enviar', exact: true })); });
  const original = vi.mocked(agentApi.agentMessageSend).mock.calls[0];
  expect(JSON.parse(localStorage.getItem('antares-agent-queue') || '[]')).toEqual([
    { session: 's1', text: 'Encargo original', requestId: original[2], attachments: ['a1'], failed: true, correction },
  ]);
  expect(screen.queryByLabelText('Quitar de la cola')).not.toBeInTheDocument();
  if (!pending) await act(async () => { admitted.resolve({ accepted: false }); });
  first.unmount();
  if (pending) await act(async () => { admitted.resolve({ accepted: false }); });
  render(<AgentView />);
  await act(async () => {});
  expect(agentApi.agentMessageSend).toHaveBeenCalledTimes(1);
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Borrador nuevo');
  await act(async () => { fireEvent.click(screen.getByTitle('Reintentar el envío pendiente')); });
  expect(vi.mocked(agentApi.agentMessageSend).mock.calls[1]).toEqual(original);
  expect(screen.getByLabelText('Mensaje para el agente').textContent).toBe('Borrador nuevo');
  expect(JSON.parse(localStorage.getItem('antares-agent-queue') || '[]')).toEqual([]);
  expect(screen.getByText(correction ? 'Indicación recibida.' : 'Mensaje recibido.')).toBeVisible();
});

it('no convierte un envío restaurado de intención desconocida en una indicación', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  localStorage.setItem('antares-agent-queue', JSON.stringify([{ session: 's1', text: 'Encargo anterior', requestId: 'previous' }]));
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true });
  render(<AgentView />);
  await act(async () => {});
  expect(screen.getByTitle('Reintentar el envío pendiente')).toBeVisible();
  expect(screen.queryByLabelText('Enviar como corrección')).not.toBeInTheDocument();
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
});

it.each(['web_open', 'web_read', 'web_click'])('muestra un estado breve durante %s', async (name) => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, running: true, messages: [{
    role: 'assistant', content: '', ts: 1, tool_calls: [{ id: 'c', name, params: {}, gated: name === 'web_click', status: 'running' }],
  }] });
  render(<AgentView />);
  await act(async () => {});
  expect(within(screen.getByRole('status', { name: 'Avisos del agente' })).getByText('Consultando información')).toBeInTheDocument();
  expect(within(screen.getByRole('region', { name: 'Mensajes' })).getByText('Consultando información')).toBeVisible();
});

it('un ACK anterior no sustituye el recibo de una indicación más reciente', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  localStorage.setItem('antares-agent-queue', JSON.stringify([{ session: 's1', text: 'Encargo A', requestId: 'queue-a' }]));
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const first = deferred<{ accepted: boolean }>();
  vi.mocked(agentApi.agentMessageSend).mockReturnValueOnce(first.promise);
  render(<AgentView />);
  await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByTitle('Reintentar el envío pendiente')); });
  expect(screen.getByText('Enviando mensaje…')).toBeVisible();
  list.mockResolvedValue({ ...empty, running: true });
  openComposerOptions();
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Indicación B');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Indicar ahora' })); });
  expect(screen.getByText('Indicación recibida.')).toBeVisible();
  await act(async () => { first.resolve({ accepted: true }); });
  expect(screen.getByText('Indicación recibida.')).toHaveTextContent('Indicación B');
  expect(screen.queryByText('Mensaje recibido.')).not.toBeInTheDocument();
});

it('el eco de un texto en el historial no confirma una respuesta de envío perdida', async () => {
  const update = agentUpdates();
  localStorage.setItem('antares-agent-session', session.id);
  const list = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.mocked(agentApi.agentMessageSend).mockRejectedValueOnce(new Error('Respuesta perdida'));
  render(<AgentView />);
  await act(async () => {});
  editComposer(screen.getByLabelText('Mensaje para el agente'), 'Texto repetido');
  await act(async () => { fireEvent.click(screen.getByLabelText('Enviar')); });
  list.mockResolvedValue({ ...empty, messages: [{ role: 'user', content: 'Texto repetido', ts: 1 }] });
  await act(async () => { update(); });
  expect(screen.getByRole('button', { name: 'Reintentar envío: Texto repetido' })).toBeVisible();
  expect(screen.getByText('Recepción sin confirmar.')).toBeVisible();
  expect(screen.queryByText('Mensaje recibido.')).not.toBeInTheDocument();
});

it('invoca una skill con «/»: filtra el catálogo, elige con el teclado y envía su skill_id', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [] });
  const catalog = vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({ skills: [
    { id: 'a'.repeat(24), name: 'pdf-review', description: 'Revisa PDFs' },
    { id: 'b'.repeat(24), name: 'informe-tecnico', description: 'Redacta informes' },
    { id: 'c'.repeat(24), name: 'firmas', description: 'Comprueba firmas' },
  ], library: '', warnings: [], truncated: false });
  render(<AgentView />);
  await act(async () => {});
  const box = screen.getByLabelText('Mensaje para el agente');
  editComposer(box, 'Abre C:/datos');
  expect(screen.queryByRole('listbox', { name: 'Skills disponibles' })).not.toBeInTheDocument();
  expect(catalog).toHaveBeenCalledOnce();
  let refresh!: (value: Awaited<ReturnType<typeof agentApi.agentSkillsList>>) => void;
  catalog.mockReturnValueOnce(new Promise((resolve) => { refresh = resolve; }));
  editComposer(box, 'Revisa /if');
  const listbox = screen.getByRole('listbox', { name: 'Skills disponibles' });
  expect(catalog).toHaveBeenCalledTimes(2);
  expect(within(listbox).getAllByRole('option').map((option) => option.textContent)).toEqual(['/informe-tecnicoRedacta informes']);
  await act(async () => { refresh(await agentApi.agentSkillsList()); });
  fireEvent.keyDown(box, { key: 'Escape' });
  expect(screen.queryByRole('listbox', { name: 'Skills disponibles' })).not.toBeInTheDocument();
  editComposer(box, 'Revisa /f');
  await act(async () => {});
  expect(within(screen.getByRole('listbox', { name: 'Skills disponibles' })).getAllByRole('option').map((option) => option.textContent?.split('/')[1]))
    .toEqual(['firmasComprueba firmas', 'pdf-reviewRevisa PDFs', 'informe-tecnicoRedacta informes', 'flujosImportar o exportar un flujo']);
  const options = screen.getByRole('listbox', { name: 'Skills disponibles' });
  Object.defineProperty(options, 'clientHeight', { configurable: true, value: 40 });
  within(options).getAllByRole('option').forEach((option, index) => {
    Object.defineProperty(option, 'offsetTop', { configurable: true, value: index * 36 });
    Object.defineProperty(option, 'offsetHeight', { configurable: true, value: 36 });
  });
  vi.mocked(HTMLElement.prototype.scrollIntoView).mockClear();
  fireEvent.keyDown(box, { key: 'ArrowDown' });
  expect(options.scrollTop).toBe(32);
  expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled();
  expect(screen.getByRole('option', { name: /pdf-review/ })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('option', { name: /pdf-review/ }).querySelector('kbd')).not.toBeNull();
  expect(screen.getByRole('option', { name: /firmas/ }).querySelector('kbd')).toBeNull();
  expect(screen.getByRole('listbox', { name: 'Skills disponibles' }).closest('.agent-command-palette')).toHaveClass('absolute', 'bottom-full');
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(screen.queryByRole('listbox', { name: 'Skills disponibles' })).not.toBeInTheDocument();
  expect(box.textContent).toBe('Revisa ');
  expect(within(screen.getByLabelText('Skill activa')).getByText('/pdf-review')).toBeVisible();
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  editComposer(box, 'Revisa el contrato');
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
  expect(agentApi.agentMessageSend).toHaveBeenCalledExactlyOnceWith(session.id, 'Revisa el contrato', expect.any(String), [], false, 'a'.repeat(24));
  expect(screen.queryByLabelText('Skill activa')).not.toBeInTheDocument();
});

it('entrega un panel en su conversación aunque se pierda la confirmación', async () => {
  const panel: AgentPanel = { id: 'p1', session_id: 's1', call_id: 'show', type: 'choice', props: { prompt: '¿Qué formato?', options: ['PDF', 'Excel'] },
    status: 'open', response: null, created_at: 1 };
  let saved: AgentPanel = panel;
  vi.spyOn(agentApi, 'agentMessagesList').mockImplementation(async () => ({ ...empty, panels: [saved], messages: [
    { role: 'user', content: 'Exporta el informe', ts: 1 },
    { role: 'assistant', content: '', ts: 2, tool_calls: [{ id: 'show', name: 'panel_show', params: {}, gated: false, status: 'done' }] },
  ] }));
  const respond = vi.spyOn(agentApi, 'agentPanelReply').mockImplementationOnce(async () => {
    saved = { ...panel, status: 'answered', response: { choice: 'Excel' }, delivery_pending: true };
    throw new Error('Se interrumpió la confirmación');
  }).mockImplementationOnce(async () => {
    saved = { ...saved, delivery_pending: false };
    return { panel: saved };
  });
  render(<AgentView />);
  await act(async () => {});
  await clickChat('Primera');
  const card = await screen.findByRole('region', { name: '¿Qué formato?' });
  const attention = screen.getByRole('region', { name: 'Atención del agente' });
  expect(attention).toHaveTextContent('El agente espera tu respuesta en el panel.');
  expect(within(attention).getByRole('button', { name: 'Responder' })).toHaveAttribute('aria-controls', 'agent-panel-p1');
  await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Excel' })); });
  expect(respond).toHaveBeenCalledExactlyOnceWith('s1', 'p1', { choice: 'Excel' });
  const retry = await screen.findByRole('button', { name: 'Reintentar entrega' });
  expect(screen.getByText('Entrega pendiente')).toBeVisible();
  expect(within(card).queryByRole('button', { name: 'PDF' })).toBeNull();
  await act(async () => { fireEvent.click(retry); });
  expect(respond).toHaveBeenNthCalledWith(2, 's1', 'p1', { choice: 'Excel' });
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
  expect(screen.getByRole('region', { name: '¿Qué formato?' })).toHaveAttribute('data-panel-state', 'answered');
  expect(screen.queryByRole('button', { name: 'Reintentar entrega' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Atención del agente' })).toBeNull();
});

it('ofrece reintentar una respuesta guardada aunque su mensaje ya no esté en la página del historial', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  const panel: AgentPanel = { id: 'fuera', session_id: session.id, call_id: 'otro-turno', type: 'choice',
    props: { prompt: '¿Adjuntar listado?', options: ['Sí', 'No'] }, status: 'dismissed', response: { dismissed: true },
    created_at: 1, delivery_pending: true };
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({ ...empty, panels: [panel], messages: [
    { role: 'user', id: 20, content: 'Otro mensaje', ts: 20 },
  ] });
  render(<AgentView />);
  const card = await screen.findByRole('region', { name: '¿Adjuntar listado?' });
  expect(within(card).getByRole('button', { name: 'Reintentar entrega' })).toBeVisible();
  expect(within(card).queryByRole('button', { name: /Omitir/ })).toBeNull();
});

it('fija una conversación sin barra lateral y sin cambiar la que Agentes recuerda', async () => {
  localStorage.setItem('antares-agent-session', 'otra');
  vi.spyOn(agentApi, 'agentSessionsList').mockResolvedValue({
    sessions: [session, { ...session, id: 'otra', title: 'Otra' }],
  });
  vi.spyOn(agentApi, 'agentMessagesList').mockImplementation(async (id: string) => ({
    ...empty,
    messages: [{ role: 'assistant', content: id === session.id ? 'Diseño listo' : 'Otra charla', ts: 1 }],
  }));
  render(<AgentView pinnedSessionId={session.id} />);
  expect(await screen.findByText('Diseño listo')).toBeVisible();
  expect(screen.queryByText('Otra charla')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Bots')).not.toBeInTheDocument();
  expect(localStorage.getItem('antares-agent-session')).toBe('otra');
});

it('carga la conversación fija sin esperar la lista de conversaciones', async () => {
  vi.spyOn(agentApi, 'agentSessionsList').mockReturnValue(new Promise(() => {}));
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
    ...empty,
    messages: [{ role: 'assistant', content: 'Diseño listo', ts: 1 }],
  });
  render(<AgentView pinnedSessionId={session.id} />);
  expect(await screen.findByText('Diseño listo')).toBeVisible();
});

it('tras la presentación da la bienvenida con el primer encargo en el cuadro de mensaje', async () => {
  const provider = {
    id: 'local', label: 'Local', description: '', docs: '', editable_base_url: false, default_base_url: '', default_model: 'prueba',
    provider: 'openai', configured: true, has_key: true, key_masked: null, base_url: '', needs_key: false,
  };
  vi.spyOn(aiProvidersApi, 'aiProvidersList').mockResolvedValue({ providers: [provider] });
  const profile = { id: 'reve', name: 'reve', description: '', instructions: '', starter: '', tools: null, created_at: 1, updated_at: 1 };
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [profile] });
  vi.spyOn(agentApi, 'agentSessionsList').mockResolvedValue({ sessions: [{ ...session, profile: { id: profile.id, name: profile.name } }] });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  const saved = { ...profile, onboarded_at: 2, identity: '- Rol: Asistente general', user: '- Propósito: Uso general' };
  vi.spyOn(agentApi, 'agentProfileOnboard').mockResolvedValue({ profile: saved });
  localStorage.setItem('antares-agent-session', 's1');
  render(<AgentView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Saltar y empezar a conversar' }));
  expect(await screen.findByRole('heading', { name: 'reve está listo' })).toHaveFocus();
  expect(screen.queryByRole('region', { name: 'Presentación de reve' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Escribir el primer encargo' }));
  expect(screen.getByRole('textbox', { name: 'Mensaje para el agente' })).toHaveFocus();
});

it('abre el panel del bot como un diálogo móvil y conserva la preferencia de escritorio al cerrarlo', async () => {
  const narrow = '(max-width: 1023px)';
  const matchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query === narrow ? { ...matchMedia(query), matches: true } : matchMedia(query));
  const profile = { id: 'p1', name: 'Reportes', description: '', instructions: '', starter: '', tools: null };
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [profile] });
  vi.mocked(agentApi.agentSessionsList).mockResolvedValue({
    sessions: [{ ...session, profile: { id: profile.id, name: profile.name } }],
  });
  vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue(empty);
  localStorage.setItem('antares-agent-session', session.id);
  localStorage.setItem('antares.agent.botPanel', '1');

  render(<AgentView onOpenModule={vi.fn()} />);
  const toggle = await screen.findByRole('button', { name: 'Panel del agente' });
  expect(screen.queryByRole('dialog', { name: 'Panel de Reportes' })).not.toBeInTheDocument();
  toggle.focus();
  fireEvent.click(toggle);
  const dialog = await screen.findByRole('dialog', { name: 'Panel de Reportes' });
  const close = within(dialog).getByRole('button', { name: 'Cerrar panel del agente' });
  expect(dialog).toHaveAttribute('aria-modal', 'true');
  expect(within(dialog).getByRole('tab', { name: 'Conectores' })).toBeInTheDocument();
  expect(close).toHaveFocus();
  const memory = within(dialog).getByLabelText('Alcance de memoria');
  expect(memory).toBeVisible();
  vi.spyOn(agentApi, 'agentMemoryList').mockResolvedValue({ items: [] });
  const memories = within(dialog).getByRole('button', { name: 'Memoria del agente' });
  memories.focus();
  await act(async () => { fireEvent.click(memories); });
  expect(within(dialog).getByRole('tab', { name: 'Recuerdos' })).toHaveFocus();
  fireEvent.keyDown(within(dialog).getByLabelText('Buscar recuerdos'), { key: 'Escape' });
  expect(screen.queryByLabelText('Buscar recuerdos')).toBeNull();
  expect(memories).toHaveFocus();
  expect(dialog).toBeVisible();
  fireEvent.keyDown(within(memory).getByRole('option', { name: 'Perfil actual' }), { key: 'Escape' });
  expect(dialog).toBeVisible();
  fireEvent.keyDown(close, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'Panel de Reportes' })).not.toBeInTheDocument();
  expect(toggle).toHaveFocus();
  expect(localStorage.getItem('antares.agent.botPanel')).toBe('1');
});

it('Probar prepara un ejemplo sin enviar ni tocar el borrador anterior', async () => {
  localStorage.setItem('antares-agent-session', session.id);
  localStorage.setItem('antares-agent-draft:' + session.id, 'Mi texto');
  const skill = { id: 'b'.repeat(24), name: 'resumir-documentos', description: 'Resume', example: 'Resume el adjunto.' };
  render(<AgentView trialSkill={skill} />);
  await act(async () => {});
  expect(screen.getByLabelText('Mensaje para el agente')).toHaveTextContent('Resume el adjunto.');
  expect(screen.getByLabelText('Skill activa')).toHaveTextContent('/resumir-documentos');
  expect(localStorage.getItem('antares-agent-draft:' + session.id)).toBe('Mi texto');
  expect(agentApi.agentMessageSend).not.toHaveBeenCalled();
});
