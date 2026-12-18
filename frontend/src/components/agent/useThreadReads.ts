import { useEffect, useMemo, useState } from 'react';
import type { AgentSession } from '../../api/agentApi';
import type { SidebarPrefs } from './SidebarItemMenu';
import { useToast } from '../../hooks/useToast';
import { readProgress } from './readProgress';

const KEY = 'antares.agent.threadReads.v1';
type Reads = Record<string, number>;

function readTimestamps() {
  try {
    return { reads: readProgress(KEY), failed: false };
  } catch {
    return { reads: null, failed: true };
  }
}

function replyTime(chat: AgentSession) {
  return chat.profile && !chat.incognito ? (chat.last_reply?.at ?? 0) : 0;
}

function acknowledge(previous: Reads | null, chats: AgentSession[]) {
  const next = { ...previous };
  let changed = false;
  for (const chat of chats) {
    const at = replyTime(chat);
    if (at > (next[chat.id] ?? 0)) {
      next[chat.id] = at;
      changed = true;
    }
  }
  return changed ? next : previous;
}

export function useThreadReads(sessions: AgentSession[], reading: string, prefs: SidebarPrefs, showHidden: boolean) {
  const { addToast } = useToast();
  const [initial] = useState(readTimestamps);
  const [reads, setReads] = useState(initial.reads);
  useEffect(() => {
    if (initial.failed) addToast({ message: 'No se pudieron leer los marcadores de los hilos.', type: 'error' });
  }, [initial, addToast]);
  useEffect(() => {
    if (!sessions.length) return;
    const current = sessions.filter((chat) => chat.id === reading);
    const update = () => {
      const visible = document.visibilityState === 'visible';
      setReads((prev) => {
        if (!prev) return acknowledge({}, sessions);
        return visible ? acknowledge(prev, current) : prev;
      });
    };
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, [sessions, reading]);
  useEffect(() => {
    if (!reads || initial.failed) return;
    try {
      localStorage.setItem(KEY, JSON.stringify(reads));
    } catch {
      addToast({ message: 'No se pudieron guardar los marcadores de los hilos.', type: 'error' });
    }
  }, [reads, initial, addToast]);

  const unread = useMemo(() => {
    const ids = new Set(prefs.unread);
    if (reads) {
      for (const chat of sessions) {
        if (replyTime(chat) > (reads[chat.id] ?? 0)) ids.add(chat.id);
      }
    }
    return ids;
  }, [prefs.unread, reads, sessions]);
  const pendingThreads = (chats: AgentSession[]) =>
    chats.filter((chat) => unread.has(chat.id) && (showHidden || !prefs.hidden.includes(chat.id)));
  const readThreads = (chats: AgentSession[]) => setReads((prev) => acknowledge(prev, chats));
  return { unread, pendingThreads, readThreads };
}
