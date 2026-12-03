import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import { mcpApi } from '../../api/mcpApi';
import McpServersView from './McpServersView';

const { addToast, dialogConfirm } = vi.hoisted(() => ({ addToast: vi.fn(), dialogConfirm: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm: dialogConfirm }) }));

beforeEach(() => {
  vi.restoreAllMocks(); addToast.mockClear();
  dialogConfirm.mockReset().mockResolvedValue(true);
  vi.spyOn(mcpApi, 'mcpServersList').mockResolvedValue({ servers: [{ id: 's1', name: 'Servidor local', transport: 'stdio',
    url: '', command: 'python', args: ['mcp.py'], secret_keys: ['API_KEY'], tools_count: 1 }] });
  vi.spyOn(mcpApi, 'mcpServerTools').mockResolvedValue({ tools: [{ name: 'search', description: 'Buscar', enabled: true }] });
  vi.spyOn(agentApi, 'agentPolicyGet').mockResolvedValue({ rules: {}, scoped_rules: [], audit: [] });
});

it('revierte la selección si falla su persistencia y muestra sólo las claves públicas', async () => {
  const toggle = vi.spyOn(mcpApi, 'mcpServerToolSet').mockRejectedValue(new Error('Disco no disponible'));
  render(<McpServersView />);
  fireEvent.click(await screen.findByRole('button', { name: /1 herramientas/ }));
  const group = await screen.findByRole('group', { name: 'Permiso de search' });
  fireEvent.click(within(group).getByRole('button', { name: 'Bloquear' }));
  await waitFor(() => expect(toggle).toHaveBeenCalledWith('s1', 'search', false));
  await waitFor(() => expect(within(group).getByRole('button', { name: 'Preguntar' })).toHaveAttribute('aria-pressed', 'true'));
  expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  expect(screen.getByText('Claves: API_KEY')).toBeInTheDocument();
});

it('el JSON conserva argumentos con espacios y separa los secretos', async () => {
  const add = vi.spyOn(mcpApi, 'mcpServerAdd').mockResolvedValue({ server: { id: 's2', name: 'Otro', transport: 'stdio', url: '', command: 'python', args: [], secret_keys: [], tools_count: null } });
  render(<McpServersView />);
  fireEvent.click(screen.getByRole('button', { name: 'Añadir servidor' }));
  fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Configuración JSON del servidor' }), { target: { value: JSON.stringify({ name: 'Otro', transport: 'stdio', command: 'python', args: ['archivo con espacios.py'] }) } });
  fireEvent.click(screen.getByRole('button', { name: 'Formulario' }));
  expect(screen.getByRole('textbox', { name: 'Nombre del servidor' })).toHaveValue('Otro');
  fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
  expect(JSON.parse((screen.getByRole('textbox', { name: 'Configuración JSON del servidor' }) as HTMLTextAreaElement).value).args).toEqual(['archivo con espacios.py']);
  fireEvent.change(screen.getByRole('textbox', { name: 'Secretos del servidor' }), { target: { value: 'API_KEY=secret' } });
  fireEvent.click(screen.getByRole('button', { name: 'Registrar servidor' }));
  await waitFor(() => expect(dialogConfirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Ejecución nativa en tu equipo' })));
  await waitFor(() => expect(add).toHaveBeenCalledWith(expect.objectContaining({ args: ['archivo con espacios.py'], secrets: { env: { API_KEY: 'secret' } } })));
});

it('no registra un servidor stdio si se rechaza la confirmación de ejecución nativa', async () => {
  const add = vi.spyOn(mcpApi, 'mcpServerAdd').mockResolvedValue({ server: { id: 's3', name: 'Local', transport: 'stdio', url: '', command: 'python', args: [], secret_keys: [], tools_count: null } });
  dialogConfirm.mockResolvedValueOnce(false);
  render(<McpServersView />);
  fireEvent.click(screen.getByRole('button', { name: 'Añadir servidor' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Nombre del servidor' }), { target: { value: 'Local' } });
  fireEvent.click(screen.getByRole('button', { name: 'Registrar servidor' }));
  await waitFor(() => expect(dialogConfirm).toHaveBeenCalled());
  expect(add).not.toHaveBeenCalled();
  expect(addToast).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
});

it('«Permitir» guarda una regla con alcance mcp y la marca de escritura se ve', async () => {
  vi.mocked(mcpApi.mcpServerTools).mockResolvedValue({ tools: [
    { name: 'search', description: 'Buscar', enabled: true, read_only: true },
    { name: 'create', description: 'Crear', enabled: true },
  ] });
  const set = vi.spyOn(agentApi, 'agentPolicyScopedRulesSet').mockImplementation(async (scoped_rules) => ({ rules: {}, scoped_rules, audit: [] }));
  const toggle = vi.spyOn(mcpApi, 'mcpServerToolSet');
  render(<McpServersView />);
  fireEvent.click(await screen.findByRole('button', { name: /1 herramientas/ }));
  const group = await screen.findByRole('group', { name: 'Permiso de create' });
  expect(screen.getByText('Lectura')).toBeInTheDocument();
  expect(screen.getByText('Escritura')).toBeInTheDocument();
  fireEvent.click(within(group).getByRole('button', { name: 'Permitir' }));
  await waitFor(() => expect(set).toHaveBeenCalledWith([{ scope: 'mcp', value: 's1/create', decision: 'allow' }]));
  expect(toggle).not.toHaveBeenCalled();
  await waitFor(() => expect(within(group).getByRole('button', { name: 'Permitir' })).toHaveAttribute('aria-pressed', 'true'));
});
