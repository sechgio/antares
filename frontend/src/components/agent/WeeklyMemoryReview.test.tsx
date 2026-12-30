import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentProfile, type Consolidation } from '../../api/agentApi';
import WeeklyMemoryReview from './WeeklyMemoryReview';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast }) }));

const profile = { id: 'enabled', name: 'Reportes', dreaming: true } as AgentProfile;
const week = 7 * 24 * 60 * 60 * 1000;

beforeEach(() => {
  localStorage.clear();
  addToast.mockReset();
  vi.useFakeTimers({ now: new Date('2026-12-29T12:00:00Z') });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('resume únicamente los perfiles habilitados, abre Cambios y respeta una semana entre avisos sin escribir memoria', async () => {
  const event: Consolidation = {
    id: 'one',
    profile_id: profile.id,
    at: Date.now() - 86_400_000,
    counts: { promoted: 1, rejected: 2 },
    actions: [{ action: 'lesson', state: 'pending', title: 'Verificar los totales', evidence: [] }],
  };
  const events = [
    event,
    {
      ...event,
      id: 'past',
      at: Date.now() - week,
      actions: [{ ...event.actions[0], state: 'dismissed' as const, decided_at: Date.now() - 1000 }],
    },
    { ...event, id: 'disabled', profile_id: 'disabled' },
  ];
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({
    profiles: [profile, { ...profile, id: 'disabled', dreaming: false }],
  });
  const history = vi.spyOn(agentApi, 'agentMemoryConsolidations').mockResolvedValue({ events });
  vi.spyOn(agentApi, 'agentMemoryList').mockResolvedValue({ items: [] });
  const decide = vi.spyOn(agentApi, 'agentMemoryDecide');
  const update = vi.spyOn(agentApi, 'agentMemoryUpdate');
  const deleteMemory = vi.spyOn(agentApi, 'agentMemoryDelete');
  const before = structuredClone(events);

  const mounted = render(<WeeklyMemoryReview />);
  await act(async () => {});
  expect(addToast).toHaveBeenCalledWith(
    expect.objectContaining({
      message: 'Memoria esta semana · Aprendidos o actualizados 1 · Propuestas 1 · Descartados 3',
      action: expect.objectContaining({ label: 'Ver cambios' }),
    }),
  );
  await act(async () => addToast.mock.calls[0][0].action.onClick());
  expect(screen.getByRole('dialog', { name: 'Cambios de memoria' })).toBeVisible();
  expect(screen.getAllByRole('heading', { name: 'Lección · Verificar los totales' })).toHaveLength(3);
  expect(screen.getByText('Descartaste la propuesta')).toBeVisible();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();

  mounted.unmount();
  render(<WeeklyMemoryReview />);
  await act(async () => vi.advanceTimersByTimeAsync(week - 15 * 60 * 1000));
  expect(addToast).toHaveBeenCalledTimes(1);
  expect(history).toHaveBeenCalledTimes(2);
  await act(async () => vi.advanceTimersByTimeAsync(15 * 60 * 1000));
  expect(addToast).toHaveBeenCalledTimes(2);
  expect(events).toEqual(before);
  expect(decide).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  expect(deleteMemory).not.toHaveBeenCalled();
});

it('omite el resumen cuando todos los perfiles tienen desactivada la consolidación o la memoria', async () => {
  vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({
    profiles: [
      { ...profile, dreaming: false },
      { ...profile, id: 'none', memory_scope: 'none' },
    ],
  });
  const history = vi.spyOn(agentApi, 'agentMemoryConsolidations');
  render(<WeeklyMemoryReview />);
  await act(async () => {});
  expect(history).not.toHaveBeenCalled();
  expect(addToast).not.toHaveBeenCalled();
});
