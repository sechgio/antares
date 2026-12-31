import { useState } from 'react';
import { agentApi } from '../../api/agentApi';

type StopMode = 'hard' | 'graceful';

export function useTurnStop(session: string, stoppingId: string) {
  const [active, setActive] = useState<{ session: string; mode: StopMode }>();
  const stopping = active?.session === session || Boolean(session && stoppingId === session);
  const hardStopping = active?.session === session && active.mode === 'hard';

  async function stop(
    mode: StopMode = 'hard',
    admission: Promise<unknown> | undefined,
    refresh: () => Promise<unknown>,
  ) {
    const request = { session, mode };
    setActive(request);
    try {
      try {
        await admission;
      } finally {
        if (mode === 'graceful') await agentApi.agentTurnCancel(session, mode);
        else await agentApi.agentTurnCancel(session);
        await refresh();
      }
    } finally {
      setActive((current) => (current === request ? undefined : current));
    }
  }
  return { stop, stopping, hardStopping };
}
