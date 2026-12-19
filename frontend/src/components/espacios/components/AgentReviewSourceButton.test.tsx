import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentSession } from '../../../api/agentApi';
import { useAppNavigation } from '../../../hooks/useAppNavigation';
import { restoreAgentReviewSource } from '../../agent/restoreAgentReviewSource';
import { saveAgentReviewSource } from '../utils/agentReviewSource';
import AgentReviewSourceButton from './AgentReviewSourceButton';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it('abre el encargo exacto solo desde la tarea y la cuenta que lo enviaron', () => {
  vi.spyOn(agentApi, 'agentSessionsList').mockResolvedValue({ sessions: [] });
  const original = { sessionId: 'chat', taskId: 'encargo-2', runId: 'corrida-3' };
  saveAgentReviewSource('owner', 'espacios-9', original);
  const { result } = renderHook(() => useAppNavigation('owner'));
  const { rerender } = render(<AgentReviewSourceButton userId="other" taskId="espacios-9" />);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  rerender(<AgentReviewSourceButton userId="owner" taskId="espacios-9" />);
  fireEvent.click(screen.getByRole('button', { name: 'Abrir encargo de origen' }));
  expect(result.current.activeTab).toBe('agent');
  expect(result.current.takeAgentReviewSource()).toEqual(original);
  expect(result.current.takeAgentReviewSource()).toBeUndefined();
});

it('no restaura el origen si pasó por incógnito o dejó de existir', () => {
  const session: AgentSession = {
    id: 'chat',
    title: 'Sesión',
    provider: 'local',
    model: 'm',
    created_at: 1,
    updated_at: 1,
    last_error: null,
  };
  const source = { sessionId: session.id, taskId: 'encargo-2' };
  const callbacks = { onOpen: vi.fn(), onUnavailable: vi.fn(), onRestore: vi.fn() };
  restoreAgentReviewSource({
    source,
    sessions: [{ ...session, incognito_periods: [[5, 6]] }],
    saved: null,
    ...callbacks,
  });
  restoreAgentReviewSource({ source, sessions: [], saved: null, ...callbacks });
  expect(callbacks.onOpen).not.toHaveBeenCalled();
  expect(callbacks.onUnavailable).toHaveBeenCalledTimes(2);
  restoreAgentReviewSource({ source, sessions: [session], saved: null, ...callbacks });
  expect(callbacks.onOpen).toHaveBeenCalledExactlyOnceWith(source);
});
