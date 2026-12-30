import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import AgentEditor from './AgentEditor';

vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast: vi.fn() }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm: vi.fn() }) }));

afterEach(() => {
  vi.restoreAllMocks();
});

const openTab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));

it('configura descripción, permisos y modelo antes de crear un agente', async () => {
  const saved = {
    id: 'p',
    name: 'Editor',
    description: '',
    instructions: '',
    starter: '',
    tools: null,
    created_at: 1,
    updated_at: 1,
  };
  vi.spyOn(agentApi, 'agentToolsList').mockResolvedValue({
    tools: [{ name: 'artifact_print', kind: 'backend', gated: true }],
  });
  const folder = { id: 'b'.repeat(18), kind: 'folder' as const, name: 'Informes' };
  vi.spyOn(agentApi, 'agentAttach').mockResolvedValue({ attachments: [folder] });
  vi.spyOn(agentApi, 'agentSkillsList').mockResolvedValue({ skills: [], library: '', warnings: [], truncated: false });
  const save = vi.spyOn(agentApi, 'agentProfileSave').mockResolvedValue({ profile: saved });
  await act(async () => {
    render(<AgentEditor profile={null} onClose={vi.fn()} onSaved={vi.fn()} onDeleted={vi.fn()} />);
  });
  fireEvent.change(screen.getByLabelText('Nombre del agente'), { target: { value: 'Editor' } });
  fireEvent.click(screen.getByRole('button', { name: 'Configurar agente' }));
  expect(screen.getByLabelText('Indicaciones del agente')).toHaveAttribute('maxlength', '16000');
  fireEvent.change(screen.getByLabelText('Descripción del agente'), { target: { value: 'Prepara informes' } });
  fireEvent.change(screen.getByLabelText('Inicio de cada conversación'), { target: { value: 'Busca entradas' } });
  fireEvent.change(screen.getByLabelText('Cierre de cada turno con herramientas'), {
    target: { value: 'Coteja las cifras' },
  });
  openTab('Modelo');
  expect(screen.getByLabelText('Usar un modelo propio del agente')).toBeVisible();
  openTab('Permisos');
  fireEvent.click(screen.getByRole('button', { name: 'Añadir carpeta' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Quitar Informes' }));
  expect(screen.queryByText('Informes')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Añadir carpeta' }));
  await screen.findByText('Informes');
  fireEvent.click(screen.getByLabelText('Todas las skills disponibles'));
  fireEvent.click(screen.getByLabelText('Permitir artifact_print'));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Crear y chatear' }));
  });
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      description: 'Prepara informes',
      tools_deny: ['artifact_print'],
      start_step: 'Busca entradas',
      close_step: 'Coteja las cifras',
      folder_ids: [folder.id],
      skill_ids: [],
    }),
  );
});
