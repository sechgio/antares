import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentTask } from '../../api/agentApi';
import PortableWorkflowDraft from './PortableWorkflowDraft';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));

const trial: AgentTask = {
  id: 'trial',
  session_id: 'chat',
  kind: 'queue',
  content: 'Ensayo local',
  status: 'delivered',
  created_at: 1,
  updated_at: 1,
  due_at: 0,
  interval_ms: 0,
  procedure_trial: { id: 'proc', version: 2, title: 'Proveedor local 482' },
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  addToast.mockClear();
});

it('prepara campos vacíos y solo copia una plantilla portable válida', async () => {
  vi.spyOn(agentApi, 'agentMemoryList').mockResolvedValue({
    items: [
      {
        id: 'proc',
        kind: 'procedure',
        status: 'active',
        reason: null,
        version: 2,
        updated_at: 1,
        title: 'Proveedor local 482',
        steps: [{ tool: 'file_read', purpose: 'Conciliar proveedor local 482' }],
        source: { kind: 'user' },
        versions: [],
      },
    ],
  });
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  render(<PortableWorkflowDraft trial={trial} disabled={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Preparar plantilla portable' }));
  const draft = await screen.findByRole('textbox', { name: 'Borrador de flujo portable' });
  expect(draft).toHaveValue(
    JSON.stringify(
      {
        format: 'antares-agent-template/v3',
        name: '',
        workflow: { title: '', version: 2, dependencies: [], steps: [''], sample: '', criterion: '' },
      },
      null,
      2,
    ),
  );

  const copy = screen.getByRole('button', { name: 'Copiar borrador revisado' });
  const workflow = {
    title: 'Conciliar entradas',
    version: 2,
    dependencies: [],
    steps: ['Compara las entradas.'],
    sample: 'Entrada ficticia',
    criterion: 'Informa las diferencias.',
  };
  const template = { format: 'antares-agent-template/v3', name: 'Revisor portable', workflow };
  fireEvent.change(draft, {
    target: {
      value: JSON.stringify({
        ...template,
        workflow: {
          ...workflow,
          criterion: ['Bearer', 'ejemplo'.repeat(4)].join(' '),
        },
      }),
    },
  });
  fireEvent.click(copy);
  expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  expect(writeText).not.toHaveBeenCalled();

  fireEvent.change(draft, { target: { value: JSON.stringify(template) } });
  fireEvent.click(copy);
  await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(JSON.stringify(template, null, 2)));
});
