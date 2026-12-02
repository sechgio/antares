import { expect, it, vi } from 'vitest';

const pending: Array<() => void> = [];
const invoke = vi.fn((_method: string, _params?: unknown) => new Promise((resolve) => pending.push(() => resolve({}))));
vi.mock('./core', () => ({ _invoke: invoke, AntaresAPIError: Error }));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

it('limita las miniaturas concurrentes por debajo del cupo IPC por método sin bloquear acciones del usuario', async () => {
  const { agentApi } = await import('./agentApi');
  const previews = Array.from({ length: 12 }, (_, index) =>
    agentApi.agentArtifactAction({ session_id: 's', artifact_id: 'a', file_index: index, action: 'preview' }),
  );
  await flush();
  expect(invoke).toHaveBeenCalledTimes(4);

  void agentApi.agentArtifactAction({ session_id: 's', artifact_id: 'a', file_index: 0, action: 'save' });
  expect(invoke).toHaveBeenCalledTimes(5);

  while (pending.length) {
    pending.shift()!();
    await flush();
  }
  await Promise.all(previews);
  expect(invoke).toHaveBeenCalledTimes(13);
});
