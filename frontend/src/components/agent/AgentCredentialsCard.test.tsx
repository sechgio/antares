import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { AgentCredentialPass } from '../../api/agentApi';
import AgentCredentialsCard from './AgentCredentialsCard';

function fillForm() {
  fireEvent.change(screen.getByLabelText('Nombre del secreto'), { target: { value: 'mi-api' } });
  fireEvent.change(screen.getByLabelText('Hosts permitidos'), {
    target: { value: 'api.ejemplo.com, otro.ejemplo.com' },
  });
}

it('solo recoge el nombre y los hosts antes de abrir el diálogo nativo', async () => {
  const onSave = vi.fn(async () => true);
  const { container } = render(<AgentCredentialsCard passes={[]} open onClose={vi.fn()} onSave={onSave} onRevoke={vi.fn()} />);
  fillForm();
  expect(container.querySelector('input[type="password"]')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Introducir clave en Windows' }));
  expect(onSave).toHaveBeenCalledWith('mi-api', ['api.ejemplo.com', 'otro.ejemplo.com']);
  expect(await screen.findByRole('status')).toHaveTextContent('Se guardó el secreto');
});

it('mantiene el formulario al cancelar en Windows y permite cerrarlo', async () => {
  const onSave = vi.fn(async () => false);
  const onClose = vi.fn();
  render(<AgentCredentialsCard passes={[]} open onClose={onClose} onSave={onSave} onRevoke={vi.fn()} />);
  fillForm();
  fireEvent.click(screen.getByRole('button', { name: 'Introducir clave en Windows' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Cancelar' })).toBeEnabled());
  expect(screen.getByLabelText('Nombre del secreto')).toHaveValue('mi-api');
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(onClose).toHaveBeenCalled();
});

it('muestra el alcance y solo usa el id público para revocar', async () => {
  const onRevoke = vi.fn(async () => {});
  const pass: AgentCredentialPass = {
    id: 'id-publico',
    secret_name: 'mi-api',
    host: 'api.ejemplo.com',
    scope: 'alcance',
    expires_at: Date.now() + 30_000,
  };
  const { rerender } = render(<AgentCredentialsCard passes={[pass]} open={false} onClose={vi.fn()} onSave={vi.fn()} onRevoke={onRevoke} />);
  expect(screen.getByText('alcance')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Revocar pase/ }));
  expect(onRevoke).toHaveBeenCalledWith('id-publico');
  await waitFor(() => expect(screen.getByRole('button', { name: /Revocar pase/ })).toBeEnabled());
  rerender(<AgentCredentialsCard passes={[]} open={false} onClose={vi.fn()} onSave={vi.fn()} onRevoke={onRevoke} />);
  expect(screen.queryByRole('button', { name: /Revocar pase/ })).toBeNull();
});
