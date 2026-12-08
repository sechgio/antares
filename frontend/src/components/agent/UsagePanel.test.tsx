import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentProfile } from '../../api/agentApi';
import * as downloads from '../../utils/pdfAssets';
import UsagePanel from './UsagePanel';

const profile: AgentProfile = {
  id: 'p1',
  name: 'Revisor',
  description: '',
  instructions: '',
  starter: '',
  tools: null,
  created_at: 1,
  updated_at: 1,
};

afterEach(() => vi.restoreAllMocks());

it('agrupa el uso por origen y por Bot, enfoca una serie y descarga solo esa', async () => {
  vi.spyOn(agentApi, 'agentUsageList').mockResolvedValue({
    rows: [
      { day: '2026-08-31', profile_id: 'p1', routine_id: 'r1', tokens: 80, unpriced_tokens: 0, cost_usd: 0.02 },
      { day: '2026-08-30', profile_id: 'p1', routine_id: '', tokens: 50, unpriced_tokens: 0, cost_usd: 0.01 },
      { day: '2026-08-30', profile_id: '', routine_id: '', tokens: 20, unpriced_tokens: 20, cost_usd: null },
    ],
  });
  const download = vi.spyOn(downloads, 'downloadBase64Blob').mockImplementation(() => {});
  const close = vi.fn();
  const configure = vi.fn();
  render(<UsagePanel profiles={[profile]} onClose={close} onConfigure={configure} />);

  expect(await screen.findByText('$0,0300')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Tú/ })).toHaveTextContent('$0,0100');
  expect(screen.getByRole('button', { name: /Rutinas/ })).toHaveTextContent('$0,0200');

  fireEvent.click(screen.getByRole('button', { name: 'Tokens' }));
  expect(screen.getByText('150 tokens')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Por Bot' }));
  fireEvent.click(screen.getByRole('button', { name: /Revisor/ }));
  expect(screen.getByText('130 tokens')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Configurar presupuesto' }));
  expect(configure).toHaveBeenCalledWith(profile);

  fireEvent.click(screen.getByRole('button', { name: 'Descargar CSV' }));
  expect(screen.getByRole('button', { name: 'CSV descargado' })).toBeInTheDocument();
  const chart = screen.getByRole('img', { name: /Uso diario/ });
  fireEvent.keyDown(chart, { key: 'ArrowLeft' });
  expect(within(screen.getByRole('status')).getByText('Sin uso')).toBeInTheDocument();
  const [csv, filename] = download.mock.calls[0];
  expect(filename).toBe('uso-bots.csv');
  expect(atob(csv)).toBe(
    'dia,bot_id,rutina_id,tokens,costo_usd,tokens_sin_tarifa\r\n' +
      '"2026-08-31","p1","r1","80","0.020000000","0"\r\n' +
      '"2026-08-30","p1","","50","0.010000000","0"',
  );
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
});
