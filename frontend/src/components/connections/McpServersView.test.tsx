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
  fireEvent.click(await screen.findByRole('button', { name: /1 herramienta(?!s)/ }));
  const group = await screen.findByRole('group', { name: 'Permiso de search' });
  fireEvent.click(within(group).getByRole('button', { name: 'Bloquear' }));
  await waitFor(() => expect(toggle).toHaveBeenCalledWith('s1', 'search', false));
  await waitFor(() => expect(within(group).getByRole('button', { name: 'Preguntar' })).toHaveAttribute('aria-pressed', 'true'));
  expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  expect(screen.getByText('Claves: API_KEY')).toBeInTheDocument();
});

it('pegar un JSON mcpServers registra los servidores marcados con sus secretos cifrados aparte', async () => {
  const add = vi.spyOn(mcpApi, 'mcpServerAdd').mockResolvedValue({ server: { id: 's2', name: 'Otro', transport: 'stdio', url: '', command: 'python', args: [], secret_keys: [], tools_count: null } });
  render(<McpServersView />);
  fireEvent.click(screen.getByRole('button', { name: 'Añadir servidor' }));
  fireEvent.click(screen.getByRole('button', { name: 'Importar desde JSON' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Configuración del servidor' }), { target: { value: JSON.stringify({ mcpServers: {
    local: { command: 'python', args: ['archivo con espacios.py'], env: { API_KEY: 'secret' } },
    remoto: { url: 'https://mcp.example.com/mcp' },
  } }) } });
  const found = screen.getByRole('list', { name: 'Servidores encontrados' });
  fireEvent.click(within(found).getAllByRole('checkbox')[1]);
  fireEvent.click(screen.getByRole('button', { name: 'Añadir 1 conector' }));
  await waitFor(() => expect(dialogConfirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Ejecución nativa en tu equipo' })));
  await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
  expect(add).toHaveBeenCalledWith({ name: 'local', transport: 'stdio', command: 'python', args: ['archivo con espacios.py'], secrets: { env: { API_KEY: 'secret' } } });
});

it('una URL se registra como servidor remoto sin pedir confirmación de ejecución nativa', async () => {
  const add = vi.spyOn(mcpApi, 'mcpServerAdd').mockResolvedValue({ server: { id: 's4', name: 'Example', transport: 'http', url: 'https://mcp.example.com/mcp', command: '', args: [], secret_keys: [], tools_count: null } });
  render(<McpServersView />);
  fireEvent.click(screen.getByRole('button', { name: 'Añadir servidor' }));
  expect(screen.getByRole('button', { name: 'Añadir conector' })).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox', { name: 'URL del servidor' }), { target: { value: 'https://mcp.example.com/mcp' } });
  expect(screen.getByRole('textbox', { name: 'Nombre del conector' })).toHaveValue('Example');
  fireEvent.click(screen.getByRole('button', { name: 'Añadir conector' }));
  await waitFor(() => expect(add).toHaveBeenCalledWith({ name: 'Example', transport: 'http', url: 'https://mcp.example.com/mcp' }));
  expect(dialogConfirm).not.toHaveBeenCalled();
});

it('no registra un servidor stdio si se rechaza la confirmación de ejecución nativa', async () => {
  const add = vi.spyOn(mcpApi, 'mcpServerAdd');
  dialogConfirm.mockResolvedValueOnce(false);
  render(<McpServersView />);
  fireEvent.click(screen.getByRole('button', { name: 'Añadir servidor' }));
  fireEvent.click(screen.getByRole('button', { name: 'Importar desde JSON' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Configuración del servidor' }), { target: { value: 'python mcp.py' } });
  fireEvent.click(screen.getByRole('button', { name: 'Usar configuración' }));
  expect(screen.getByRole('textbox', { name: 'Comando' })).toHaveValue('python');
  fireEvent.click(screen.getByRole('button', { name: 'Añadir conector' }));
  await waitFor(() => expect(dialogConfirm).toHaveBeenCalled());
  expect(add).not.toHaveBeenCalled();
  expect(addToast).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
});

it('muestra por qué no reconoce lo pegado y no deja añadir', () => {
  render(<McpServersView />);
  fireEvent.click(screen.getByRole('button', { name: 'Añadir servidor' }));
  fireEvent.click(screen.getByRole('button', { name: 'Importar desde JSON' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Configuración del servidor' }), { target: { value: '{ roto' } });
  expect(screen.getByRole('alert')).toHaveTextContent('El JSON no es válido');
  expect(screen.getByRole('button', { name: 'Usar configuración' })).toBeDisabled();
});

it('«Permitir» guarda una regla con alcance mcp y la marca de escritura se ve', async () => {
  vi.mocked(mcpApi.mcpServerTools).mockResolvedValue({ tools: [
    { name: 'search', description: 'Buscar', enabled: true, read_only: true },
    { name: 'create', description: 'Crear', enabled: true },
  ] });
  const set = vi.spyOn(agentApi, 'agentPolicyScopedRulesSet').mockImplementation(async (scoped_rules) => ({ rules: {}, scoped_rules, audit: [] }));
  const toggle = vi.spyOn(mcpApi, 'mcpServerToolSet');
  render(<McpServersView />);
  fireEvent.click(await screen.findByRole('button', { name: /1 herramienta(?!s)/ }));
  const group = await screen.findByRole('group', { name: 'Permiso de create' });
  expect(screen.getByText('Lectura')).toBeInTheDocument();
  expect(screen.getByText('Escritura')).toBeInTheDocument();
  fireEvent.click(within(group).getByRole('button', { name: 'Permitir' }));
  await waitFor(() => expect(set).toHaveBeenCalledWith([{ scope: 'mcp', value: 's1/create', decision: 'allow' }]));
  expect(toggle).not.toHaveBeenCalled();
  await waitFor(() => expect(within(group).getByRole('button', { name: 'Permitir' })).toHaveAttribute('aria-pressed', 'true'));
});

it('filtra la lista por nombre o descripción cuando el servidor publica muchas herramientas', async () => {
  const tools = Array.from({ length: 9 }, (_, i) => ({ name: `tool_${i}`, description: i === 4 ? 'Borra una tabla' : 'Lee datos', enabled: true }));
  vi.spyOn(mcpApi, 'mcpServerTools').mockResolvedValue({ tools });
  render(<McpServersView />);
  fireEvent.click(await screen.findByRole('button', { name: /1 herramienta(?!s)/ }));
  const filter = await screen.findByRole('searchbox', { name: 'Filtrar herramientas' });
  fireEvent.change(filter, { target: { value: 'borra' } });
  expect(within(screen.getByRole('list', { name: 'Permisos de herramientas' })).getAllByRole('listitem')).toHaveLength(1);
  expect(screen.getByRole('group', { name: 'Permiso de tool_4' })).toBeInTheDocument();
  fireEvent.change(filter, { target: { value: 'nada' } });
  expect(screen.getByText('Ninguna herramienta coincide con «nada»')).toBeInTheDocument();
  fireEvent.change(filter, { target: { value: '' } });
  expect(within(screen.getByRole('list', { name: 'Permisos de herramientas' })).getAllByRole('listitem')).toHaveLength(9);
});

it('la inicial de un servidor que empieza con emoji no parte el carácter', async () => {
  vi.spyOn(mcpApi, 'mcpServersList').mockResolvedValue({ servers: [{ id: 's2', name: ' 🚀 Despliegues', transport: 'http',
    url: 'https://mcp.example.com', command: '', args: [], secret_keys: [], tools_count: 1 }] });
  render(<McpServersView />);
  expect(await screen.findByText('🚀')).toBeInTheDocument();
});
