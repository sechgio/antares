import { useEffect, useMemo, useState } from 'react';
import type { AgentSession } from '../../api/agentApi';
import type { SidebarPrefs } from './SidebarItemMenu';

const KEY = 'antares.agent.threadReads.v1';
type Reads = Record<string, number>;

function readTimestamps(): Reads | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return Object.fromEntries(
      Object.entries(value).filter((entry): entry is [string, number] => Number.isFinite(entry[1])),
    );
  } catch {
    return null;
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
  const [reads, setReads] = useState(readTimestamps);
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
    if (!reads) return;
    try {
      localStorage.setItem(KEY, JSON.stringify(reads));
    } catch {}
  }, [reads]);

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
