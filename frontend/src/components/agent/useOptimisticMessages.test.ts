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
