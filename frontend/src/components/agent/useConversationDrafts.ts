import { useEffect, useRef, useState } from 'react';
import type { AgentAttachment, AgentSession, AgentSkill } from '../../api/agentApi';
import type { useToast } from '../../hooks/useToast';
import type { MessageReply } from './messageReply';

type Draft = {
  text: string;
  attachments: (AgentAttachment & { preview?: string })[];
  skill: AgentSkill | null;
  reply: MessageReply | null;
  version: number;
};

const EMPTY: Draft = { text: '', attachments: [], skill: null, reply: null, version: 0 };
const storageKey = (id: string) => `antares-agent-draft:${id}`;

function storedText(id: string) {
  try {
    return localStorage.getItem(storageKey(id)) ?? '';
  } catch {
    throw new Error('No se pudo recuperar el borrador de la conversación.');
  }
}

export function useConversationDrafts(
  sessionId: string,
  sessions: AgentSession[],
  addToast: ReturnType<typeof useToast>['addToast'],
  trialSkill?: AgentSkill,
) {
  const failedWrites = useRef(new Set<string>());
  function reportWriteFailure(id: string, text: string) {
    const operation = text ? 'guardar' : 'eliminar';
    const failure = `${id}:${operation}`;
    if (failedWrites.current.has(failure)) return;
    failedWrites.current.add(failure);
    addToast({ message: `No se pudo ${operation} el borrador local del chat.`, type: 'error' });
  }
  function storeText(id: string, text: string) {
    try {
      if (text) localStorage.setItem(storageKey(id), text);
      else localStorage.removeItem(storageKey(id));
      failedWrites.current.delete(`${id}:guardar`);
      failedWrites.current.delete(`${id}:eliminar`);
    } catch {
      reportWriteFailure(id, text);
    }
  }
  const [snapshot, setSnapshot] = useState(() => {
    const initial = new Map<string, Draft>();
    if (trialSkill) initial.set('', {
      ...EMPTY, skill: trialSkill,
      text: trialSkill.example ?? `Enséñame cómo usar «${trialSkill.name}» con un ejemplo breve, sin modificar ni enviar nada.`,
    });
    return initial;
  });
  const drafts = useRef(snapshot);
  const privateSessions = useRef(new Set<string>());
  const removed = useRef(new Set<string>());

  const canPersist = (id: string) =>
    !!id && !privateSessions.current.has(id) && !sessions.some((session) => session.id === id && session.incognito);

  useEffect(() => {
    for (const session of sessions) {
      if (session.incognito) storeText(session.id, '');
    }
  }, [sessions]);

  const read = (map: Map<string, Draft>, id: string): Draft =>
    map.get(id) ?? (canPersist(id) ? { ...EMPTY, text: storedText(id) } : EMPTY);

  const publish = (next: Map<string, Draft>) => {
    drafts.current = next;
    setSnapshot(next);
  };

  const update = (id: string, change: (draft: Draft) => Partial<Draft>, edited = false) => {
    if (removed.current.has(id)) return;
    const current = read(drafts.current, id);
    const next = { ...current, ...change(current), version: current.version + Number(edited) };
    publish(new Map(drafts.current).set(id, next));
    if (next.text !== current.text && canPersist(id)) storeText(id, next.text);
  };

  return {
    current: read(snapshot, sessionId),
    version: (id: string) => read(drafts.current, id).version,
    update,
    adoptNew: (id: string) => {
      const next = new Map(drafts.current).set(id, read(drafts.current, ''));
      next.delete('');
      publish(next);
      if (canPersist(id)) storeText(id, next.get(id)?.text ?? '');
    },
    discard: (id: string) => {
      removed.current.add(id);
      const next = new Map(drafts.current);
      next.delete(id);
      publish(next);
      storeText(id, '');
    },
    setPrivate: (id: string, enabled: boolean) => {
      if (enabled) {
        const current = read(drafts.current, id);
        privateSessions.current.add(id);
        publish(new Map(drafts.current).set(id, current));
        storeText(id, '');
      } else {
        privateSessions.current.delete(id);
        storeText(id, read(drafts.current, id).text);
      }
    },
  };
}
