import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { aiProvidersApi, type AiProviderSpec, type AiProviderStatus } from '../../api/aiProvidersApi';
import ModelPicker from './ModelPicker';

const providers: AiProviderSpec[] = [
  { id: 'local', label: 'Local', description: '', docs: '', editable_base_url: false, default_base_url: '', default_model: 'llama3.1', provider: 'openai', configured: true, has_key: true, key_masked: null, base_url: '', needs_key: false },
  { id: 'openai', label: 'OpenAI', description: '', docs: '', editable_base_url: false, default_base_url: '', default_model: 'gpt-4o', provider: 'openai', configured: true, has_key: true, key_masked: null, base_url: '', needs_key: false },
];

function status(id: string, models: string[], error: string | null = null): { provider: AiProviderStatus } {
  const spec = providers.find((item) => item.id === id)!;
  return { provider: { ...spec, reachable: error === null, models_count: models.length, models, error } };
}

function mockStatus(local: string[]) {
  return vi.spyOn(aiProvidersApi, 'aiProviderStatus').mockImplementation(async (id: string) => (
    id === 'openai' ? status('openai', ['gpt-4o', 'gpt-4.1']) : status('local', local)
  ));
}

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it('reserva filas con la misma tipografía y espaciado que las opciones de cada proveedor', async () => {
  const fresh = providers.map((item) => ({ ...item, id: 'new-' + item.id }));
  vi.spyOn(aiProvidersApi, 'aiProviderStatus').mockResolvedValue(status('local', ['uno', 'dos']));
  render(<ModelPicker providers={fresh} value={{ provider: fresh[0].id, model: 'uno' }} onChange={vi.fn()} />);
  fireEvent.click(screen.getByLabelText('Elegir proveedor y modelo'));
  const dialog = screen.getByRole('dialog', { name: 'Modelos disponibles' });
  const skeletons = dialog.querySelectorAll('[role="group"] [aria-hidden="true"] > div');
  expect(skeletons).toHaveLength(4);
  for (const row of skeletons) expect(row).toHaveClass('py-1.5', 'pl-2', 'pr-7', 'text-sm');
  const options = await within(dialog).findAllByRole('option');
  expect(options).toHaveLength(skeletons.length);
  for (const option of options) expect(option).toHaveClass('py-1.5', 'pl-2', 'pr-7', 'text-sm');
  expect(skeletons[0]).not.toBeInTheDocument();
});

it('permite introducir un modelo manual con el catálogo disponible o caído', async () => {
  const list = mockStatus(['llama3.1', 'qwen2.5']);
  const change = vi.fn();
  render(<ModelPicker providers={providers} value={{ provider: 'local', model: 'llama3.1' }} onChange={change} />);
  const trigger = screen.getByLabelText('Elegir proveedor y modelo');
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: 'Modelos disponibles' });
  await within(dialog).findByRole('option', { name: 'qwen2.5' });
  fireEvent.change(within(dialog).getByLabelText('Buscar modelo'), { target: { value: 'modelo-propio' } });
  fireEvent.click(within(dialog).getByRole('option', { name: 'Usar «modelo-propio»' }));

  list.mockImplementation(async (id) => id === 'local'
    ? status(id, [], 'El proveedor no responde')
    : status(id, ['gpt-4o', 'gpt-4.1']));
  fireEvent.click(trigger);
  const offline = within(screen.getByRole('dialog', { name: 'Modelos disponibles' }));
  expect(await offline.findByText('El proveedor no responde')).toBeInTheDocument();
  expect(offline.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  fireEvent.change(offline.getByLabelText('Buscar modelo'), { target: { value: 'manual-1' } });
  fireEvent.click(offline.getByRole('option', { name: 'Usar «manual-1»' }));
  expect(change.mock.calls).toEqual([
    [{ provider: 'local', model: 'modelo-propio' }],
    [{ provider: 'local', model: 'manual-1' }],
  ]);
});

it('permite recorrer la lista con teclado y señala la selección actual', async () => {
  mockStatus(['llama3.1', 'qwen2.5']);
  const change = vi.fn();
  render(<ModelPicker providers={providers} value={{ provider: 'local', model: 'llama3.1' }} onChange={change} />);
  const trigger = screen.getByLabelText('Elegir proveedor y modelo');
  fireEvent.click(trigger);
  const search = await screen.findByRole('combobox', { name: 'Buscar modelo' });
  await screen.findByRole('option', { name: /qwen2.5/ });
  expect(screen.getByRole('option', { name: /llama3.1/ })).toHaveAttribute('aria-selected', 'true');
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  expect(search).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: /qwen2.5/ }).id);
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(change).toHaveBeenCalledWith({ provider: 'local', model: 'qwen2.5' });
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.keyDown(await screen.findByRole('combobox'), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});

it('muestra el nombre y modelo configurados de los proveedores personalizados sin consultar su servicio', async () => {
  const base = { ...providers[1], custom: true, api: 'openai', base_url: 'https://api.inferencia.test/v1' };
  const first: AiProviderSpec = { ...base, id: 'custom-glm', label: 'zai-org/GLM-5.3-Flash', default_model: 'zai-org/GLM-5.3-Flash' };
  const second: AiProviderSpec = { ...base, id: 'custom-qwen', label: 'Qwen', default_model: 'qwen/qwen3' };
  const list = mockStatus(['llama3.1']);
  const change = vi.fn();
  const configuredProviders = [...providers, first, second];
  const { rerender } = render(<ModelPicker providers={configuredProviders} value={{ provider: first.id, model: first.default_model }} onChange={change} />);
  const trigger = screen.getByLabelText('Elegir proveedor y modelo');
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: 'Modelos disponibles' });
  const configured = within(within(dialog).getByRole('group', { name: 'Personalizados' })).getAllByRole('option');
  expect(configured).toHaveLength(2);
  expect(configured[0]).toHaveTextContent(/^zai-org\/GLM-5.3-Flash$/);
  expect(configured[0]).toHaveAttribute('aria-selected', 'true');
  expect(configured[1]).toHaveTextContent('qwen/qwen3');
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  expect(list).not.toHaveBeenCalledWith(first.id);
  expect(list).not.toHaveBeenCalledWith(second.id);
  expect(within(dialog).queryByRole('group', { name: 'api.inferencia.test' })).toBeNull();
  fireEvent.click(configured[1]);
  expect(change).toHaveBeenCalledWith({ provider: second.id, model: 'qwen/qwen3' });
  rerender(<ModelPicker providers={configuredProviders} value={{ provider: second.id, model: second.default_model }} onChange={change} />);
  expect(trigger).toHaveTextContent(/^Qwen$/);
});

it('acorta el identificador en el botón compacto y conserva el identificador completo al elegir', async () => {
  const id = 'equipo/modelo-largo';
  const custom = { ...providers[1], id: 'custom', custom: true, label: id, default_model: id };
  mockStatus(['llama3.1']);
  const change = vi.fn();
  render(<ModelPicker compact providers={[...providers, custom]} value={{ provider: custom.id, model: id }} onChange={change} />);
  const trigger = screen.getByRole('button', { name: 'Elegir proveedor y modelo' });
  expect(within(trigger).getByText('modelo-largo')).toBeVisible();
  expect(trigger).toHaveAttribute('title', id);
  expect(trigger).toHaveAccessibleDescription(id);
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole('option', { name: id }));
  expect(change).toHaveBeenCalledWith({ provider: custom.id, model: id });
});

it('cierra la lista y conserva el modelo visible si el proveedor deja de estar disponible', async () => {
  mockStatus(['llama3.1']);
  const props = { compact: true, value: { provider: 'local', model: 'llama3.1' }, onChange: vi.fn() };
  const { rerender } = render(<ModelPicker {...props} providers={providers} />);
  const trigger = screen.getByRole('button', { name: 'Elegir proveedor y modelo' });
  fireEvent.click(trigger);
  await screen.findByRole('option', { name: 'llama3.1' });
  rerender(<ModelPicker {...props} providers={[]} />);
  expect(screen.queryByRole('dialog', { name: 'Modelos disponibles' })).not.toBeInTheDocument();
  expect(trigger).toBeDisabled();
  expect(trigger).toHaveTextContent('llama3.1');
  rerender(<ModelPicker {...props} providers={providers} />);
  expect(trigger).toBeEnabled();
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
});

it('permite borrar la búsqueda del compositor y seguir usando el teclado', async () => {
  mockStatus(['llama3.1', 'qwen2.5']);
  const change = vi.fn();
  render(<ModelPicker compact providers={providers} value={{ provider: 'local', model: 'llama3.1' }} onChange={change} />);
  const trigger = screen.getByRole('button', { name: 'Elegir proveedor y modelo' });
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: 'Modelos disponibles' });
  expect(dialog).toHaveStyle({ width: '280px' });
  expect(trigger).toHaveAttribute('aria-controls', dialog.id);
  const search = within(dialog).getByRole('combobox', { name: 'Buscar modelo' });
  await within(dialog).findByRole('option', { name: 'qwen2.5' });
  fireEvent.change(search, { target: { value: 'qwen' } });
  expect(within(dialog).queryByRole('option', { name: 'llama3.1' })).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Borrar búsqueda' }));
  expect(search).toHaveValue('');
  expect(search).toHaveFocus();
  expect(within(dialog).getByRole('option', { name: 'llama3.1' })).toHaveAttribute('aria-selected', 'true');
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(change).toHaveBeenCalledExactlyOnceWith({ provider: 'local', model: 'qwen2.5' });
});

it('restablece el modelo predeterminado del proveedor seleccionado', async () => {
  mockStatus(['llama3.1']);
  const change = vi.fn();
  render(<ModelPicker providers={providers} value={{ provider: 'openai', model: 'gpt-4.1' }} onChange={change} />);
  const trigger = screen.getByRole('button', { name: 'Elegir proveedor y modelo' });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: 'Usar modelo predeterminado de OpenAI' }));
  expect(change).toHaveBeenCalledExactlyOnceWith({ provider: 'openai', model: 'gpt-4o' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});

it('inicia el recorrido en el modelo seleccionado y cierra al deshabilitarse', async () => {
  mockStatus(['llama3.1']);
  const change = vi.fn();
  const value = { provider: 'openai', model: 'gpt-4.1' };
  const { rerender } = render(<ModelPicker providers={providers} value={value} onChange={change} />);
  fireEvent.click(screen.getByRole('button', { name: 'Elegir proveedor y modelo' }));
  const selected = await screen.findByRole('option', { name: 'gpt-4.1' });
  const search = screen.getByRole('combobox', { name: 'Buscar modelo' });
  await waitFor(() => expect(search).toHaveAttribute('aria-activedescendant', selected.id));
  const other = screen.getByRole('option', { name: 'gpt-4o' });
  fireEvent.mouseEnter(other);
  expect(search).toHaveAttribute('aria-activedescendant', selected.id);
  fireEvent.mouseMove(other);
  expect(search).toHaveAttribute('aria-activedescendant', other.id);
  fireEvent.keyDown(search, { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: 'Elegir proveedor y modelo' }));
  const reopened = screen.getByRole('combobox', { name: 'Buscar modelo' });
  await waitFor(() => expect(reopened).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: 'gpt-4.1' }).id));
  fireEvent.keyDown(reopened, { key: 'ArrowUp' });
  fireEvent.keyDown(reopened, { key: 'Enter' });
  expect(change).toHaveBeenCalledWith({ provider: 'openai', model: 'gpt-4o' });
  fireEvent.click(screen.getByRole('button', { name: 'Elegir proveedor y modelo' }));
  rerender(<ModelPicker providers={providers} value={value} onChange={change} disabled />);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Elegir proveedor y modelo' })).toBeDisabled();
});
