import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { saved, openTab } from './__tests__/agentEditorSetup';
import { agentApi } from '../../api/agentApi';
import AgentEditor from './AgentEditor';

it('configura y desactiva la búsqueda semántica sin manejar la clave en el editor', async () => {
  const local = { enabled: false, provider: 'local' as const, url: '', model: '', has_key: false };
  vi.spyOn(agentApi, 'agentEmbeddingsGet').mockResolvedValue(local);
  const save = vi
    .spyOn(agentApi, 'agentEmbeddingsSet')
    .mockImplementation(async (input) => ({ ...input, has_key: true }));
  await act(async () => {
    render(<AgentEditor profile={saved} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />);
  });
  await act(async () => openTab('Memoria'));
  const toggle = screen.getByRole('switch', { name: 'Búsqueda semántica de memoria' });
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole('button', { name: 'Remoto' }));
  fireEvent.change(screen.getByLabelText('URL de embeddings'), {
    target: { value: 'https://example.org/v1/embeddings' },
  });
  fireEvent.change(screen.getByLabelText('Modelo de embeddings'), { target: { value: 'embed' } });
  fireEvent.change(screen.getByLabelText('Clave del proveedor'), { target: { value: 'replace' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar búsqueda' }));
  });
  expect(save).toHaveBeenCalledWith({
    enabled: true,
    provider: 'remote',
    url: 'https://example.org/v1/embeddings',
    model: 'embed',
    key_action: 'replace',
  });
  expect(toggle).toBeChecked();
  fireEvent.click(toggle);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar búsqueda' }));
  });
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false, key_action: 'keep' }));
  expect(toggle).not.toBeChecked();
});

it('elige el alcance de memoria del agente y conserva el guardado', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => {
    render(
      <AgentEditor
        profile={{ ...saved, memory_scope: 'own' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
        onDeleted={vi.fn()}
      />,
    );
  });
  openTab('Memoria');
  expect(screen.getByText('Usa solo su propia memoria.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Ninguna' }));
  expect(screen.getByText('Sin memoria.')).toBeVisible();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  });
  expect(save.mock.calls[0][0]).toMatchObject({ id: saved.id, memory_scope: 'none' });
});

it('activa y desactiva la consolidación nocturna de memoria del agente', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => {
    render(<AgentEditor profile={saved} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />);
  });
  openTab('Memoria');
  const toggle = screen.getByRole('switch', { name: 'Consolidar el diario cada noche' });
  expect(toggle).not.toBeChecked();
  fireEvent.click(toggle);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  });
  expect(save.mock.calls[0][0]).toMatchObject({ dreaming: true, recency_half_life_days: 14 });
  fireEvent.change(screen.getByLabelText('Vida media de recencia en días'), { target: { value: '21' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  });
  expect(save.mock.calls[1][0]).toMatchObject({ dreaming: true, recency_half_life_days: 21 });
  fireEvent.click(screen.getByRole('switch', { name: 'Consolidar el diario cada noche' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  });
  expect(save.mock.calls[2][0]).toMatchObject({ dreaming: false });
  fireEvent.click(screen.getByRole('button', { name: 'Ninguna' }));
  expect(screen.getByRole('switch', { name: 'Consolidar el diario cada noche' })).toBeDisabled();
});

it('marca el Bot principal y comparte sus chats con otros Bots solo al activarlo', async () => {
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => {
    render(<AgentEditor profile={saved} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />);
  });
  openTab('Memoria');
  expect(screen.getByRole('switch', { name: 'Compartir sus chats con otros Bots' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('switch', { name: 'Bot principal' }));
  fireEvent.click(screen.getByRole('switch', { name: 'Compartir sus chats con otros Bots' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  });
  expect(save.mock.calls[0][0]).toMatchObject({ primary: true, share_chats: true });
});
