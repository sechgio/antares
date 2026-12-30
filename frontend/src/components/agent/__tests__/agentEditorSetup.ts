import { fireEvent, screen } from '@testing-library/react';
import { beforeEach, vi } from 'vitest';
import { agentApi, type AgentProfile } from '../../../api/agentApi';

const { addToast, confirm } = vi.hoisted(() => ({ addToast: vi.fn(), confirm: vi.fn() }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));
vi.mock('../../../hooks/useDialog', () => ({ useDialog: () => ({ confirm }) }));

const saved: AgentProfile = {
  id: 'p1',
  name: 'Informe mensual',
  description: 'Cortes',
  instructions: 'Usa la plantilla de cortes',
  starter: 'Prepara el informe',
  tools: ['templates_catalog'],
  created_at: 1,
  updated_at: 1,
};

const openTab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));

beforeEach(() => {
  vi.restoreAllMocks();
  confirm.mockReset();
  vi.spyOn(agentApi, 'agentToolsList').mockResolvedValue({
    tools: [
      { name: 'templates_catalog', kind: 'backend', gated: false },
      { name: 'artifact_print', kind: 'backend', gated: true },
    ],
  });
});

export { addToast, confirm, saved, openTab };
