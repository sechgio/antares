import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { connectionsApi, type ConnectionProviderSpec } from '../../../api/connectionsApi';
import { mcpApi } from '../../../api/mcpApi';
import ConnectionsView from '../ConnectionsView';

const { addToast, confirm } = vi.hoisted(() => ({ addToast: vi.fn(), confirm: vi.fn() }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));
vi.mock('../../../hooks/useDialog', () => ({ useDialog: () => ({ confirm }) }));
vi.mock('../../../api', () => ({ onNotify: () => () => {} }));

const spec = (over: Partial<ConnectionProviderSpec> = {}): ConnectionProviderSpec => ({
  id: 'github', label: 'GitHub', description: 'Repos de GitHub', docs: '', auth_type: 'oauth_secret',
  requires_client_secret: true, scopes: ['repo', 'read:user'], redirect_hint: 'http://127.0.0.1:42831/callback',
  provider: 'github', category: 'desarrollo', configured: true, connected: false, ...over,
});

function Harness() {
  const [detailId, setDetailId] = useState<string | null>(null);
  return <ConnectionsView detailId={detailId} onDetailChange={setDetailId} />;
}

function renderView() {
  return render(<Harness />);
}

async function connectFromRow() {
  renderView();
  fireEvent.click(await screen.findByRole('button', { name: 'Conectar GitHub' }));
}

beforeEach(() => {
  vi.restoreAllMocks();
  addToast.mockClear();
  confirm.mockReset();
  vi.spyOn(mcpApi, 'mcpServersList').mockResolvedValue({ servers: [] });
  vi.spyOn(connectionsApi, 'connectionsProviders').mockResolvedValue({
    providers: [spec()], categories: [{ id: 'desarrollo', label: 'Desarrollo' }],
  });
});

it('«Conectar» en la fila abre el navegador sin diálogo y el panel muestra la espera', async () => {
  const connect = vi.spyOn(connectionsApi, 'connectionsConnect').mockResolvedValue({
    url: 'https://github.com/login/oauth/authorize', redirect_uri: 'x', opened: true,
  });
  await connectFromRow();
  await waitFor(() => expect(connect).toHaveBeenCalledWith('github'));
  expect(confirm).not.toHaveBeenCalled();
  const panel = await screen.findByRole('complementary', { name: 'Detalle de GitHub' });
  expect(await within(panel).findByText('Termina en el navegador')).toBeInTheDocument();
  expect(within(panel).getByRole('button', { name: 'Abrir de nuevo' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Cancelar conexión' })).toBeInTheDocument();
});

it('si el inicio falla, el panel lo explica y permite reintentar', async () => {
  const connect = vi.spyOn(connectionsApi, 'connectionsConnect').mockRejectedValueOnce(new Error('Puerto ocupado'))
    .mockResolvedValueOnce({ url: 'https://github.com', redirect_uri: 'x', opened: true });
  await connectFromRow();
  expect(await screen.findByText('No se pudo conectar GitHub')).toBeInTheDocument();
  expect(screen.getByText('Puerto ocupado')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  await waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
  const panel = screen.getByRole('complementary', { name: 'Detalle de GitHub' });
  expect(await within(panel).findByText('Termina en el navegador')).toBeInTheDocument();
});

it('una app sin credenciales abre su configuración en vez de conectar', async () => {
  vi.mocked(connectionsApi.connectionsProviders).mockResolvedValue({ providers: [spec({ configured: false })], categories: [] });
  const connect = vi.spyOn(connectionsApi, 'connectionsConnect');
  renderView();
  fireEvent.click(await screen.findByRole('button', { name: 'Configurar GitHub' }));
  expect(await screen.findByLabelText('Client ID de GitHub')).toBeInTheDocument();
  expect(connect).not.toHaveBeenCalled();
});

it('cancela el flujo en curso y oculta la espera', async () => {
  vi.spyOn(connectionsApi, 'connectionsConnect').mockResolvedValue({
    url: 'https://github.com/login/oauth/authorize', redirect_uri: 'x', opened: true,
  });
  const cancelApi = vi.spyOn(connectionsApi, 'connectionsCancel').mockResolvedValue({ success: true });
  await connectFromRow();
  fireEvent.click(await screen.findByRole('button', { name: 'Cancelar conexión' }));
  await waitFor(() => expect(cancelApi).toHaveBeenCalledWith('github'));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancelar conexión' })).not.toBeInTheDocument());
});

it('permite volver a autorizar una cuenta conectada y cancelar conservando la conexión', async () => {
  vi.mocked(connectionsApi.connectionsProviders).mockResolvedValue({ providers: [spec({ connected: true })], categories: [] });
  const connect = vi.spyOn(connectionsApi, 'connectionsConnect').mockResolvedValue({ url: 'https://github.com', redirect_uri: 'x', opened: true });
  const cancelApi = vi.spyOn(connectionsApi, 'connectionsCancel').mockResolvedValue({ success: true });
  const disconnect = vi.spyOn(connectionsApi, 'connectionsDisconnect');
  renderView();
  fireEvent.click(await screen.findByRole('button', { name: 'Gestionar GitHub' }));
  fireEvent.click(screen.getByRole('button', { name: 'Volver a autorizar' }));
  await waitFor(() => expect(connect).toHaveBeenCalledWith('github'));
  fireEvent.click(await screen.findByRole('button', { name: 'Cancelar conexión' }));
  await waitFor(() => expect(cancelApi).toHaveBeenCalledWith('github'));
  expect(screen.getByRole('button', { name: 'Desconectar' })).toBeVisible();
  expect(disconnect).not.toHaveBeenCalled();
});
