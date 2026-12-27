import { useEffect, useState } from 'react';
import { agentApi } from '../../api/agentApi';
import { onNotify } from '../../api/core';
import { errorMessage } from '../../utils/errors';
import { isActiveProgress, mergeAgentProgress, parseAgentProgress, type AgentProgressItem } from './AgentProgress';

const RECENT_SESSIONS = 16;
const EMPTY_PROGRESS: AgentProgressItem[] = [];
type Cancellation = { session: string; key: string };

function progressForSession(progress: Map<string, AgentProgressItem[]>, session: string) {
  return progress.get(session) ?? EMPTY_PROGRESS;
}

function saveProgress(
  current: Map<string, AgentProgressItem[]>,
  session: string,
  items: AgentProgressItem[],
) {
  const updated = new Map(current);
  updated.delete(session);
  updated.set(session, items);
  const settled = [...updated].filter(([, progress]) => !progress.some(isActiveProgress));
  for (const [id] of settled.slice(0, Math.max(0, settled.length - RECENT_SESSIONS))) updated.delete(id);
  return updated;
}

function receiveProgress(current: Map<string, AgentProgressItem[]>, params: unknown) {
  if (!params || typeof params !== 'object' || !('session_id' in params)) return current;
  const session = params.session_id;
  if (typeof session !== 'string' || !session) return current;
  const item = parseAgentProgress(session, params);
  if (!item) return current;
  const previous = progressForSession(current, session);
  const items = mergeAgentProgress(previous, item);
  return items === previous ? current : saveProgress(current, session, items);
}

function recordCancellation(item: AgentProgressItem, key: string, status: string, detail: string): AgentProgressItem {
  if (item.key !== key || !isActiveProgress(item)) return item;
  return { ...item, event: status === 'cancelling' ? 'step' : 'finish', status, detail, cancellable: false };
}

function shellCancellation(result: { status: string; cancelled: boolean }): [string, string] {
  if (result.status === 'cancelling') return ['cancelling', 'Deteniendo el comando'];
  if (result.cancelled) return ['cancelled', 'Cancelado'];
  return [result.status || 'finalizado', 'La ejecución ya había terminado'];
}

function visibleCancellation(request: Cancellation | undefined, session: string) {
  return request?.session === session ? request.key : '';
}

export function useAgentProgress(
  sessionId: string,
  reload: (id: string) => Promise<void>,
  onError: (message: string) => void,
) {
  const [bySession, setBySession] = useState(() => new Map<string, AgentProgressItem[]>());
  const [cancelling, setCancelling] = useState<Cancellation>();

  useEffect(() => {
    return onNotify((method, params) => {
      if (method === 'agent.progress') setBySession((current) => receiveProgress(current, params));
    });
  }, []);

  const finish = (key: string, status: string, detail: string) => {
    setBySession((current) => {
      const items = current.get(sessionId);
      if (!items) return current;
      return saveProgress(current, sessionId, items.map((item) => recordCancellation(item, key, status, detail)));
    });
  };

  const cancel = async (item: AgentProgressItem) => {
    if (!sessionId) return;
    const request = { session: sessionId, key: item.key };
    setCancelling(request);
    try {
      if (item.source === 'shell_job') {
        const result = await agentApi.agentShellJobCancel(sessionId, item.id);
        finish(item.key, ...shellCancellation(result));
      } else {
        const result = await agentApi.agentDispatchCancel(sessionId, item.id);
        if (result.cancelled) finish(item.key, 'cancelled', 'Cancelado');
        else finish(item.key, 'finalizado', 'La ejecución ya había terminado');
      }
      await reload(sessionId);
    } catch (err) {
      onError(errorMessage(err, 'No se pudo cancelar el progreso'));
    } finally {
      setCancelling((current) => current === request ? undefined : current);
    }
  };

  return {
    items: progressForSession(bySession, sessionId),
    cancelling: visibleCancellation(cancelling, sessionId),
    cancel,
  };
}
