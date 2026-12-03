import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ConnectionProviderSpec } from '../../api/connectionsApi';
import ConnectionDetail from './ConnectionDetail';

vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast: vi.fn() }) }));

const google: ConnectionProviderSpec = {
  id: 'google', provider: 'google', label: 'Google', description: 'Drive y Sheets', docs: 'https://console.cloud.google.com',
  auth_type: 'oauth_secret', requires_client_secret: true, scopes: ['openid'], redirect_hint: 'http://127.0.0.1:42846/callback',
  configured: true, connected: false, state: 'disconnected', status_message: 'Cuenta desconectada',
};

function renderDetail(provider: ConnectionProviderSpec, onConnect = vi.fn(), onSaveCreds = vi.fn()) {
  render(<ConnectionDetail provider={provider} connecting={false} onConnect={onConnect} onCancel={vi.fn()} onDisconnect={vi.fn()}
    onSaveCreds={onSaveCreds} onClose={vi.fn()} />);
  return onConnect;
}

it('con la app pública de Antares conecta directo sin pedir Client ID', () => {
  const onConnect = renderDetail({ ...google, public_app: true });
  expect(screen.queryByLabelText('Client ID de Google')).not.toBeInTheDocument();
  expect(screen.queryByText('2. Registra la dirección de retorno')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Conectar con Google'));
  expect(onConnect).toHaveBeenCalledOnce();
});

it('sin credenciales pide las de una app propia y no conecta hasta tener Client ID', () => {
  renderDetail({ ...google, configured: false });
  expect(screen.getByLabelText('Client ID de Google')).toBeInTheDocument();
  expect(screen.getByText('Dirección de retorno (Redirect URI)')).toBeInTheDocument();
  expect(screen.queryByText('Conectar con Google')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Guardar y conectar' })).toBeDisabled();
});

it('guarda las credenciales y conecta con un solo clic, sin conectar si el guardado falla', async () => {
  const p = { ...google, configured: false };
  const onConnect = vi.fn();
  const onSaveCreds = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  renderDetail(p, onConnect, onSaveCreds);
  fireEvent.change(screen.getByLabelText('Client ID de Google'), { target: { value: 'id-123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar y conectar' }));
  await waitFor(() => expect(onSaveCreds).toHaveBeenCalledTimes(1));
  expect(onConnect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Guardar y conectar' }));
  await waitFor(() => expect(onConnect).toHaveBeenCalledWith(p));
  expect(onSaveCreds).toHaveBeenLastCalledWith(p, { clientId: 'id-123', clientSecret: '' });
});
