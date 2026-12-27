import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { AgentMessage } from '../../api/agentApi';
import { useOptimisticMessages } from './useOptimisticMessages';

it('mide una vez la primera herramienta y el primer texto de la respuesta actual sin exponer contenido', () => {
  const measure = vi.fn();
  vi.stubGlobal('performance', { now: () => 25, measure, clearMeasures: vi.fn() });
  try {
    const { result, rerender } = renderHook(
      ({ session, messages }: { session: string; messages: AgentMessage[] }) =>
        useOptimisticMessages(session, messages),
      { initialProps: { session: 's', messages: [] as AgentMessage[] } },
    );
    act(() => result.current.showOptimistic('s', 'req', 'privado'));
    const ts = Date.now();
    const user: AgentMessage = { role: 'user', ts, content: 'privado' };
    const text: AgentMessage = { role: 'assistant', ts, content: 'respuesta' };
    const tool: AgentMessage = {
      role: 'assistant',
      ts,
      content: '',
      tool_calls: [{ id: 'a', name: 'leer', params: {}, gated: false, status: 'running' }],
    };
    const update = (...messages: AgentMessage[]) => rerender({ session: 's', messages });
    update({ ...user, ts: 0 }, text);
    update(user, { ...text, notice: true }, { ...text, content: ' ', reasoning: 'razonamiento' });
    expect(measure).not.toHaveBeenCalled();
    update(user, tool);
    update(user, tool, { ...text, partial: true });
    update(user, tool, text);
    expect(measure.mock.calls).toEqual([
      ['agent.first-tool-commit', { start: 25 }],
      ['agent.first-text-commit', { start: 25 }],
    ]);
    act(() => result.current.showOptimistic('s', 'error', 'privado'));
    act(() => result.current.dropOptimistic('error'));
    update({ ...user, ts: Date.now() }, text);
    act(() => result.current.showOptimistic('s', 'otro', 'privado'));
    rerender({ session: 'otra', messages: [{ ...user, ts: Date.now() }, tool] });
    expect(measure).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('retira la copia optimista solo al ver la entrada o la admisión que corresponde', () => {
  const { result, rerender } = renderHook((messages: AgentMessage[]) => useOptimisticMessages('s', messages), {
    initialProps: [] as AgentMessage[],
  });
  act(() => result.current.showOptimistic('s', 'placed', 'Texto repetido'));
  act(() => result.current.admitOptimistic('placed', { status: 'placed', entry_id: 2 }));
  const earlier: AgentMessage = { role: 'user', id: 1, content: 'Texto repetido', ts: 1 };
  rerender([earlier]);
  expect(result.current.optimisticHere).toHaveLength(1);
  rerender([earlier, { ...earlier, id: 2 }]);
  expect(result.current.optimisticHere).toHaveLength(0);
  act(() => result.current.clearAdmitted('s', [earlier, { ...earlier, id: 2 }], true));

  act(() => result.current.showOptimistic('s', 'queued', 'Texto repetido'));
  act(() => result.current.admitOptimistic('queued', { status: 'queued', submission_id: 4 }));
  rerender([earlier, { role: 'user', received: true, submission_id: 4, content: 'Texto repetido', ts: 1 }]);
  expect(result.current.optimisticHere).toHaveLength(0);
});
