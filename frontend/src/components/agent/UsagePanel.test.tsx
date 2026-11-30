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

it('suma el uso, filtra por Bot y rutina y exporta el subconjunto sin contenido', async () => {
  vi.spyOn(agentApi, 'agentUsageList').mockResolvedValue({
    rows: [
      { day: '2026-08-31', profile_id: 'p1', routine_id: 'r1', tokens: 80, unpriced_tokens: 0, cost_usd: 0.02 },
      { day: '2026-08-30', profile_id: 'p1', routine_id: '', tokens: 50, unpriced_tokens: 0, cost_usd: 0.01 },
      { day: '2026-08-30', profile_id: '', routine_id: '', tokens: 20, unpriced_tokens: 20, cost_usd: null },
    ],
  });
  vi.spyOn(agentApi, 'agentTasksList').mockResolvedValue({
    queues: [],
    tasks: [
      {
        id: 'r1',
        session_id: 's1',
        content: 'Resume el informe',
        due_at: 1,
        interval_ms: 60000,
        status: 'pending',
        created_at: 1,
      },
    ],
  });
  const download = vi.spyOn(downloads, 'downloadBase64Blob').mockImplementation(() => {});
  const close = vi.fn();
  const configure = vi.fn();
  render(<UsagePanel profiles={[profile]} onClose={close} onConfigure={configure} />);
  expect(await screen.findByText('150 tokens')).toBeInTheDocument();
  expect(screen.getByText('Sin tarifa')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Filtrar por Bot' }));
  fireEvent.click(screen.getByRole('option', { name: 'Revisor' }));
  expect(screen.getByText('130 tokens')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Configurar presupuesto' }));
  expect(configure).toHaveBeenCalledWith(profile);
  fireEvent.click(screen.getByRole('button', { name: 'Filtrar por rutina' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Resume el informe' }));
  expect(screen.getByText('80 tokens')).toBeInTheDocument();
  expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Exportar CSV' }));
  const [csv, filename] = download.mock.calls[0];
  expect(filename).toBe('uso-bots.csv');
  expect(atob(csv)).toBe(
    'dia,bot_id,rutina_id,tokens,costo_usd,tokens_sin_tarifa\r\n"2026-08-31","p1","r1","80","0.020000000","0"',
  );
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
});
