import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { aiProvidersApi, type AiProviderSpec } from '../../api/aiProvidersApi';
import ProvidersView from './ProvidersView';

const { addToast, confirm } = vi.hoisted(() => ({ addToast: vi.fn(), confirm: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm }) }));

const provider: AiProviderSpec = {
  id: 'anthropic', provider: 'anthropic', label: 'Anthropic', description: 'Messages', docs: '',
  editable_base_url: true, default_base_url: 'https://api.anthropic.com',
  base_url: 'https://proxy.example.com/anthropic/v1', default_model: 'custom-model',
  configured: true, has_key: true, key_masked: '••••1234', needs_key: true,
};

const customProvider: AiProviderSpec = {
  ...provider,
  id: 'custom-mi-gateway-1a2b3c', provider: 'custom-mi-gateway-1a2b3c', label: 'Mi gateway',
  description: 'Modelo personalizado · OpenAI compatible (Chat Completions)',
  custom: true, api: 'openai', base_url: 'https://gateway.example.com/v1',
  default_base_url: 'https://gateway.example.com/v1', default_model: 'mi-modelo',
  key_masked: '••••9876',
};

beforeEach(() => {
  vi.restoreAllMocks();
  addToast.mockClear();
  confirm.mockReset().mockResolvedValue(true);
  vi.spyOn(aiProvidersApi, 'aiProvidersList').mockResolvedValue({ providers: [provider] });
  vi.spyOn(aiProvidersApi, 'aiProviderSave').mockResolvedValue({ provider });
});

it('muestra el resumen de los proveedores y despliega solo la configuración elegida', async () => {
  const other = { ...provider, id: 'openai', provider: 'openai', label: 'OpenAI' };
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [provider, other] });
  render(<ProvidersView />);

  const anthropic = await screen.findByRole('button', { name: 'Configurar Anthropic' });
  const openai = screen.getByRole('button', { name: 'Configurar OpenAI' });
  expect(anthropic).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByLabelText('API key Anthropic')).not.toBeVisible();
  expect(screen.queryByRole('button', { name: 'Actualizar' })).not.toBeInTheDocument();

  fireEvent.click(anthropic);
  expect(anthropic).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByLabelText('API key Anthropic')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Modelo Anthropic'), { target: { value: 'borrador' } });
  fireEvent.click(openai);
  expect(anthropic).toHaveAttribute('aria-expanded', 'false');
  expect(openai).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByLabelText('API key Anthropic')).not.toBeVisible();
  expect(screen.getByLabelText('API key OpenAI')).toBeVisible();

  fireEvent.click(anthropic);
  expect(screen.getByLabelText('Modelo Anthropic')).toHaveValue('borrador');
  fireEvent.click(anthropic);
  expect(screen.getByLabelText('Modelo Anthropic')).not.toBeVisible();
  expect(aiProvidersApi.aiProviderSave).not.toHaveBeenCalled();
});

it('permite configurar un servicio local sin pedir clave de acceso', async () => {
  const local = {
    ...provider, id: 'ollama', provider: 'ollama', label: 'Ollama (local)',
    needs_key: false, has_key: false, configured: false, key_masked: null,
    base_url: 'http://127.0.0.1:11434', default_model: 'llama3.1',
  };
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [local] });
  render(<ProvidersView />);

  fireEvent.click(await screen.findByRole('button', { name: 'Configurar Ollama (local)' }));
  expect(screen.queryByLabelText('API key Ollama (local)')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Base URL Ollama (local)')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Probar' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  await waitFor(() => expect(aiProvidersApi.aiProviderSave).toHaveBeenCalledWith({
    provider: 'ollama', api_key: undefined, base_url: local.base_url, model: 'llama3.1',
  }));
});

it('muestra la dirección y el modelo guardados al volver a la configuración', async () => {
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Configurar Anthropic' }));
  expect(await screen.findByLabelText('Base URL Anthropic')).toHaveValue(provider.base_url);
  expect(screen.getByLabelText('Modelo Anthropic')).toHaveValue('custom-model');
});

it('conserva la dirección y el modelo personalizados al actualizar solo la clave', async () => {
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Configurar Anthropic' }));
  fireEvent.change(await screen.findByLabelText('API key Anthropic'), { target: { value: 'new-key' } });
  fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
  await waitFor(() => expect(aiProvidersApi.aiProviderSave).toHaveBeenCalledWith({
    provider: 'anthropic', api_key: 'new-key', base_url: provider.base_url, model: 'custom-model',
  }));
  expect(screen.getByLabelText('API key Anthropic')).toHaveValue('');
});

it('no retargetiza la dirección de un proveedor configurado sin confirmar la redirección', async () => {
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Configurar Anthropic' }));
  fireEvent.change(await screen.findByLabelText('Base URL Anthropic'), { target: { value: 'https://malo.example.com/v1' } });
  confirm.mockResolvedValueOnce(false);
  fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
    title: 'Cambiar la dirección del servicio',
  })));
  expect(aiProvidersApi.aiProviderSave).not.toHaveBeenCalled();
  expect(addToast).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));

  confirm.mockResolvedValueOnce(true);
  fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
  await waitFor(() => expect(aiProvidersApi.aiProviderSave).toHaveBeenCalledWith(expect.objectContaining({
    provider: 'anthropic', base_url: 'https://malo.example.com/v1',
  })));
});

it('permite volver a la dirección y al modelo predeterminados sin reemplazar la clave', async () => {
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Configurar Anthropic' }));
  fireEvent.change(await screen.findByLabelText('Base URL Anthropic'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Modelo Anthropic'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
  await waitFor(() => expect(aiProvidersApi.aiProviderSave).toHaveBeenCalledWith({
    provider: 'anthropic', api_key: undefined, base_url: '', model: '',
  }));
});

it('puede probar inmediatamente después de restaurar los valores predeterminados', async () => {
  const restored = { ...provider, base_url: provider.default_base_url, default_model: 'official-model' };
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValueOnce({ providers: [provider] }).mockResolvedValue({ providers: [restored] });
  vi.spyOn(aiProvidersApi, 'aiProviderStatus').mockResolvedValue({ provider: { ...restored, reachable: true, models_count: 1, error: null } });
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Configurar Anthropic' }));
  fireEvent.change(await screen.findByLabelText('Base URL Anthropic'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Modelo Anthropic'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Probar' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Probar' }));
  await waitFor(() => expect(aiProvidersApi.aiProviderStatus).toHaveBeenCalledOnce());
  expect(screen.getByLabelText('Base URL Anthropic')).toHaveValue(restored.base_url);
  expect(screen.getByLabelText('Modelo Anthropic')).toHaveValue(restored.default_model);
});

it('invalida el resultado de la prueba cuando cambian los ajustes y pide guardarlos antes de probar', async () => {
  vi.spyOn(aiProvidersApi, 'aiProviderStatus').mockResolvedValue({ provider: { ...provider, reachable: true, models_count: 2, error: null } });
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Configurar Anthropic' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Probar' }));
  expect(await screen.findByText('Disponible · 2 modelos')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Base URL Anthropic'), { target: { value: 'https://other.example.com/v1' } });
  expect(screen.queryByText('Disponible · 2 modelos')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Probar' }));
  expect(aiProvidersApi.aiProviderStatus).toHaveBeenCalledTimes(1);
  expect(addToast).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringMatching(/Guarda/) }));
});

it.each(['openai', 'anthropic'])('guarda, prueba y elimina la configuración de %s sin enviar la clave enmascarada', async (id) => {
  const current = { ...provider, id, provider: id, label: id };
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [current] });
  const probe = vi.spyOn(aiProvidersApi, 'aiProviderStatus').mockResolvedValue({ provider: { ...current, reachable: false, models_count: null, error: 'HTTP 401' } });
  const remove = vi.spyOn(aiProvidersApi, 'aiProviderDelete').mockResolvedValue({ deleted: true });
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: `Configurar ${id}` }));
  fireEvent.change(await screen.findByLabelText(`Modelo ${id}`), { target: { value: 'otro-modelo' } });
  fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
  await waitFor(() => expect(aiProvidersApi.aiProviderSave).toHaveBeenCalledWith({
    provider: id, api_key: undefined, base_url: current.base_url, model: 'otro-modelo',
  }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Probar' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Probar' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 401');
  expect(probe).toHaveBeenCalledWith(id);
  fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
  await waitFor(() => expect(remove).toHaveBeenCalledWith(id));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

function pick(name: string, steps: number) {
  const select = screen.getByRole('button', { name });
  for (let i = 0; i <= steps; i += 1) fireEvent.keyDown(select, { key: 'ArrowDown' });
  fireEvent.keyDown(select, { key: 'Enter' });
}

it('recorre y elige modelos desde el teclado sin salir del campo', async () => {
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Añadir modelo' }));
  const model = screen.getByRole('combobox', { name: 'Modelo personalizado' });
  fireEvent.focus(model);
  fireEvent.keyDown(model, { key: 'Escape' });
  expect(model).toHaveAttribute('aria-expanded', 'false');
  fireEvent.keyDown(model, { key: 'ArrowDown' });
  fireEvent.keyDown(model, { key: 'ArrowDown' });
  const option = screen.getAllByRole('option')[1];
  expect(option).toHaveAttribute('tabindex', '-1');
  expect(model).toHaveAttribute('aria-activedescendant', option.id);
  fireEvent.keyDown(model, { key: 'Enter' });
  expect(model).toHaveValue(option.firstElementChild?.textContent);
  expect(model).not.toHaveAttribute('aria-activedescendant');
});

it('añade un modelo de Anthropic con el endpoint del preset y el ID como nombre', async () => {
  const save = vi.spyOn(aiProvidersApi, 'aiProviderCustomSave').mockResolvedValue({ id: customProvider.id, provider: customProvider });
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Añadir modelo' }));
  const dialog = screen.getByRole('dialog', { name: 'Añadir modelo personalizado' });
  expect(within(dialog).getByText('https://api.anthropic.com/v1/messages')).toBeVisible();
  expect(within(dialog).queryByRole('group', { name: 'Formato de API del modelo personalizado' })).toBeNull();

  const model = within(dialog).getByRole('combobox', { name: 'Modelo personalizado' });
  fireEvent.focus(model);
  fireEvent.change(model, { target: { value: 'opus' } });
  fireEvent.mouseDown(within(dialog).getByRole('option', { name: /claude-opus-5-5/ }));
  expect(model).toHaveValue('claude-opus-5-5');
  fireEvent.change(within(dialog).getByLabelText('Clave del modelo personalizado'), { target: { value: 'sk-ant-1' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Añadir modelo' }));

  await waitFor(() => expect(save).toHaveBeenCalledWith({
    label: 'claude-opus-5-5',
    api: 'anthropic',
    base_url: 'https://api.anthropic.com',
    model: 'claude-opus-5-5',
    api_key: 'sk-ant-1',
  }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

it('valida el modelo y la clave antes de guardar', async () => {
  const save = vi.spyOn(aiProvidersApi, 'aiProviderCustomSave');
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Añadir modelo' }));
  const dialog = screen.getByRole('dialog', { name: 'Añadir modelo personalizado' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Añadir modelo' }));
  expect(within(dialog).getByText('Introduce el ID del modelo.')).toBeVisible();
  expect(within(dialog).getByText('Introduce una clave o elige otra forma de autenticación.')).toBeVisible();
  expect(save).not.toHaveBeenCalled();
});

it('añade un modelo de otro proveedor con formato, dirección, nombre y clave', async () => {
  const save = vi.spyOn(aiProvidersApi, 'aiProviderCustomSave').mockResolvedValue({ id: customProvider.id, provider: customProvider });
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Añadir modelo' }));
  const dialog = screen.getByRole('dialog', { name: 'Añadir modelo personalizado' });
  pick('Proveedor del modelo personalizado', 4);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Anthropic Messages' }));
  fireEvent.change(within(dialog).getByLabelText('Dirección base del modelo personalizado'), { target: { value: 'https://gateway.example.com/v1' } });
  fireEvent.change(within(dialog).getByRole('combobox', { name: 'Modelo personalizado' }), { target: { value: 'mi-modelo' } });
  fireEvent.change(within(dialog).getByLabelText('Clave del modelo personalizado'), { target: { value: 'sk-9876' } });
  fireEvent.change(within(dialog).getByLabelText('Nombre del modelo personalizado'), { target: { value: 'Mi gateway' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Añadir modelo' }));

  await waitFor(() => expect(save).toHaveBeenCalledWith({
    label: 'Mi gateway',
    api: 'anthropic',
    base_url: 'https://gateway.example.com/v1',
    model: 'mi-modelo',
    api_key: 'sk-9876',
  }));
  expect(addToast).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'success' }));
});

it('elige la API Responses, muestra su endpoint y la conserva al cambiar a OpenRouter', async () => {
  const save = vi.spyOn(aiProvidersApi, 'aiProviderCustomSave').mockResolvedValue({ id: customProvider.id, provider: customProvider });
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Añadir modelo' }));
  const dialog = screen.getByRole('dialog', { name: 'Añadir modelo personalizado' });
  pick('Proveedor del modelo personalizado', 1);
  const formats = within(dialog).getByRole('group', { name: 'Formato de API del modelo personalizado' });
  expect(within(formats).queryByRole('button', { name: 'Anthropic Messages' })).toBeNull();
  expect(within(dialog).getByText('https://api.openai.com/v1/chat/completions')).toBeVisible();
  fireEvent.click(within(formats).getByRole('button', { name: 'Responses' }));
  expect(within(dialog).getByText('https://api.openai.com/v1/responses')).toBeVisible();
  pick('Proveedor del modelo personalizado', 1);
  expect(within(formats).getByRole('button', { name: 'Responses' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.change(within(dialog).getByRole('combobox', { name: 'Modelo personalizado' }), { target: { value: 'gpt-5.5' } });
  fireEvent.change(within(dialog).getByLabelText('Clave del modelo personalizado'), { target: { value: 'sk-1' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Añadir modelo' }));

  await waitFor(() => expect(save).toHaveBeenCalledWith({
    label: 'gpt-5.5',
    api: 'openai-responses',
    base_url: 'https://openrouter.ai/api/v1',
    model: 'gpt-5.5',
    api_key: 'sk-1',
  }));
});

it('declara visión y ventana de contexto de un modelo local para el agente', async () => {
  const save = vi.spyOn(aiProvidersApi, 'aiProviderCustomSave').mockResolvedValue({ id: customProvider.id, provider: customProvider });
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Añadir modelo' }));
  const dialog = screen.getByRole('dialog', { name: 'Añadir modelo personalizado' });
  pick('Proveedor del modelo personalizado', 3);
  fireEvent.change(within(dialog).getByRole('combobox', { name: 'Modelo personalizado' }), { target: { value: 'qwen3:8b' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Opciones avanzadas' }));
  pick('Si el modelo acepta imágenes', 2);
  pick('Si el modelo admite razonamiento', 1);
  const context = within(dialog).getByLabelText('Ventana de contexto del modelo personalizado');
  fireEvent.change(context, { target: { value: '500' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Añadir modelo' }));
  expect(within(dialog).getByText(/Indica un número entero de tokens/)).toBeVisible();
  expect(save).not.toHaveBeenCalled();

  fireEvent.change(context, { target: { value: '32.768' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Añadir modelo' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
    base_url: 'http://localhost:11434/v1', model: 'qwen3:8b', vision: false, reasoning: true, context_window: 32768,
  })));
});

it('muestra el error del servicio dentro del editor sin cerrarlo', async () => {
  vi.spyOn(aiProvidersApi, 'aiProviderCustomSave').mockRejectedValue(new Error('base_url debe ser una URL http(s) válida'));
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Añadir modelo' }));
  const dialog = screen.getByRole('dialog', { name: 'Añadir modelo personalizado' });
  fireEvent.change(within(dialog).getByRole('combobox', { name: 'Modelo personalizado' }), { target: { value: 'x' } });
  fireEvent.change(within(dialog).getByLabelText('Clave del modelo personalizado'), { target: { value: 'k' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Añadir modelo' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('base_url debe ser una URL http(s) válida');
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

it('edita un modelo personalizado sin reemplazar la clave y permite probarlo y eliminarlo', async () => {
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [customProvider] });
  const save = vi.spyOn(aiProvidersApi, 'aiProviderCustomSave').mockResolvedValue({
    id: customProvider.id,
    provider: customProvider,
  });
  const probe = vi.spyOn(aiProvidersApi, 'aiProviderStatus').mockResolvedValue({
    provider: { ...customProvider, reachable: true, models_count: 3, models: ['mi-modelo', 'mi-modelo-2', 'otro'], error: null },
  });
  const remove = vi.spyOn(aiProvidersApi, 'aiProviderDelete').mockResolvedValue({ deleted: true });
  render(<ProvidersView />);

  expect(await screen.findByText('mi-modelo')).toBeVisible();
  expect(screen.getByText('Modelos personalizados · 1')).toBeVisible();
  expect(screen.getByText('••••9876')).toBeVisible();
  expect(screen.getByText('OpenAI compatible (Chat Completions)')).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: 'Probar Mi gateway' }));
  expect(await screen.findByText('Disponible · 3 modelos')).toBeVisible();
  expect(probe).toHaveBeenCalledWith(customProvider.id);

  fireEvent.click(screen.getByRole('button', { name: 'Editar Mi gateway' }));
  const dialog = screen.getByRole('dialog', { name: 'Editar modelo personalizado' });
  const model = within(dialog).getByRole('combobox', { name: 'Modelo personalizado' });
  expect(model).toHaveValue('mi-modelo');
  expect(within(dialog).getByLabelText('Dirección base del modelo personalizado')).toHaveValue('https://gateway.example.com/v1');
  fireEvent.focus(model);
  fireEvent.change(model, { target: { value: 'mi-modelo-' } });
  fireEvent.mouseDown(await within(dialog).findByRole('option', { name: 'mi-modelo-2' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }));

  await waitFor(() => expect(save).toHaveBeenCalledWith({
    id: customProvider.id,
    label: 'Mi gateway',
    api: 'openai',
    base_url: 'https://gateway.example.com/v1',
    model: 'mi-modelo-2',
  }));
  fireEvent.click(await screen.findByRole('button', { name: 'Eliminar Mi gateway' }));
  await waitFor(() => expect(remove).toHaveBeenCalledWith(customProvider.id));
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ type: 'destructive' }));
});

it('no elimina el modelo si se cancela la confirmación', async () => {
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [customProvider] });
  const remove = vi.spyOn(aiProvidersApi, 'aiProviderDelete');
  confirm.mockResolvedValue(false);
  render(<ProvidersView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Eliminar Mi gateway' }));
  await waitFor(() => expect(confirm).toHaveBeenCalled());
  expect(remove).not.toHaveBeenCalled();
});

it('permite quitar la clave guardada de un modelo personalizado', async () => {
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [customProvider] });
  vi.spyOn(aiProvidersApi, 'aiProviderStatus').mockResolvedValue({
    provider: { ...customProvider, reachable: false, models_count: null, models: [], error: 'x' },
  });
  const save = vi.spyOn(aiProvidersApi, 'aiProviderCustomSave').mockResolvedValue({
    id: customProvider.id,
    provider: customProvider,
  });
  render(<ProvidersView />);

  fireEvent.click(await screen.findByRole('button', { name: 'Editar Mi gateway' }));
  const dialog = screen.getByRole('dialog', { name: 'Editar modelo personalizado' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Sin clave' }));
  expect(within(dialog).getByText('Al guardar se eliminará la clave guardada.')).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }));

  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
    id: customProvider.id,
    remove_key: true,
  })));
  expect(save.mock.calls.at(-1)?.[0]).not.toHaveProperty('api_key');
});

it('muestra los modelos ilegibles con opción de eliminarlos', async () => {
  const invalidProvider: AiProviderSpec = {
    ...customProvider,
    id: 'custom-roto-aaaaaa',
    provider: 'custom-roto-aaaaaa',
    label: 'Modelo no válido',
    description: 'No se pudo leer su configuración guardada',
    api: '',
    invalid: true,
    configured: false,
    has_key: false,
    key_masked: null,
    base_url: '',
    default_base_url: '',
    default_model: '',
    needs_key: false,
  };
  vi.mocked(aiProvidersApi.aiProvidersList).mockResolvedValue({ providers: [invalidProvider] });
  const remove = vi.spyOn(aiProvidersApi, 'aiProviderDelete').mockResolvedValue({ deleted: true });
  render(<ProvidersView />);

  expect(await screen.findByText('Modelo no válido')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Probar Modelo no válido' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Eliminar custom-roto-aaaaaa' }));
  await waitFor(() => expect(remove).toHaveBeenCalledWith('custom-roto-aaaaaa'));
});

it('muestra un error con reintento si no puede cargar el listado', async () => {
  vi.mocked(aiProvidersApi.aiProvidersList)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ providers: [provider] });
  render(<ProvidersView />);

  expect(await screen.findByText('No se pudieron cargar los proveedores.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByLabelText('Base URL Anthropic')).toHaveValue(provider.base_url);
});
