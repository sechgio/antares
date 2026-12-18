import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { agentApi, type AgentProfile, type AgentSession } from '../../api/agentApi';
import { onNotify } from '../../api/core';
import { errorMessage } from '../../utils/errors';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import { useAnchoredPopover } from '../../hooks/useAnchoredPopover';
import { useLocalStorageState } from '../../hooks/useLocalStorageState';
import { EMPTY_SIDEBAR_PREFS, parseSidebarPrefs, toggleId, type SidebarPrefs } from './SidebarItemMenu';
import type { AgentProfileProposal } from './AgentProfileProposalCard';
import { useThreadReads } from './useThreadReads';
import { copyToast } from './CopyButton';

const SIDEBAR_KEY = 'antares-agent-sidebar';

type ProfileEditing = AgentProfile | { proposal: AgentProfileProposal } | 'new' | null;

export function profileEditorProps(editing: ProfileEditing, provider: string) {
  if (!editing) return null;
  const proposal = editing !== 'new' && 'proposal' in editing ? editing.proposal : undefined;
  const profile = editing !== 'new' && 'name' in editing ? editing : null;
  return {
    key: profile?.id ?? proposal?.id ?? 'new',
    props: { profile, proposal, canStartChat: Boolean(provider) && !proposal },
  };
}

export const DEFAULT_BOT = 'antares-agent';
export const BOT_SIDEBAR_BREAKPOINT = 768;
export function useAgentSidebar({
  sessions,
  reading,
  refreshSessions,
  addToast,
  confirm,
}: {
  sessions: AgentSession[];
  reading: string;
  refreshSessions: () => Promise<AgentSession[] | null>;
  addToast: ReturnType<typeof useToast>['addToast'];
  confirm: ReturnType<typeof useDialog>['confirm'];
}) {
  const [sidebarPrefs, setSidebarPrefs] = useLocalStorageState<SidebarPrefs>(SIDEBAR_KEY, {
    parse: parseSidebarPrefs,
    fallback: EMPTY_SIDEBAR_PREFS,
  });
  const [showHidden, setShowHidden] = useState(false);

  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [agentsExpanded, setAgentsExpanded] = useState(false);
  const [agentsCollapsed, setAgentsCollapsed] = useState(false);
  const [expandedBotChats, setExpandedBotChats] = useState<string[]>([]);
  const [sortBotsByActivity, setSortBotsByActivity] = useState(false);
  const [keepAwake, setKeepAwake] = useState<boolean | null>(null);
  const [keepAwakeSaving, setKeepAwakeSaving] = useState(false);
  const [botClock, setBotClock] = useState(Date.now);
  const botListId = useId();
  const hiddenItemsId = useId();
  const sessionSearchRef = useRef<HTMLInputElement | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= BOT_SIDEBAR_BREAKPOINT);
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [editing, setEditing] = useState<ProfileEditing>(null);
  const [acceptedProposals, setAcceptedProposals] = useState<Record<string, string>>({});

  const saveProfile = (saved: AgentProfile, proposalId?: string) => {
    setProfiles((prev) =>
      [...prev.filter((p) => p.id !== saved.id).map((p) => (saved.primary && p.primary ? { ...p, primary: false } : p)), saved]
        .sort((a, b) => a.name.localeCompare(b.name, 'es')),
    );
    if (proposalId) setAcceptedProposals((current) => ({ ...current, [proposalId]: saved.id }));
    setEditing(null);
  };

  useEffect(() => {
    let cancelled = false;
    agentApi
      .agentProfilesList()
      .then((res) => {
        if (!cancelled) {
          setProfiles(res.profiles);
          if (res.accepted_proposals) setAcceptedProposals((current) => ({ ...res.accepted_proposals, ...current }));
        }
      })
      .catch(() => {
        if (!cancelled) addToast({ message: 'No se pudieron cargar los perfiles de los Bots.', type: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [addToast]);

  const botOptions = useAnchoredPopover<HTMLButtonElement, HTMLDivElement>({
    align: 'end',
    estimatedWidth: 210,
    estimatedHeight: 162,
    stopEscapePropagation: true,
  });

  useEffect(() => {
    if (!botOptions.isOpen || keepAwake !== null) return;
    let active = true;
    agentApi
      .agentSettingsGet()
      .then((settings) => {
        if (active) setKeepAwake(settings.keep_awake);
      })
      .catch((err) => {
        if (active) addToast({ message: errorMessage(err, 'No se pudo leer el ajuste de suspensión'), type: 'error' });
      });
    return () => {
      active = false;
    };
  }, [botOptions.isOpen, keepAwake, addToast]);

  const changeKeepAwake = async (enabled: boolean) => {
    setKeepAwakeSaving(true);
    try {
      setKeepAwake((await agentApi.agentSettingsSet(enabled)).keep_awake);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo guardar el ajuste de suspensión'), type: 'error' });
    } finally {
      setKeepAwakeSaving(false);
    }
  };

  const watchedBotSessions = useMemo(
    () => JSON.stringify(sessions.filter((item) => item.profile && !item.incognito).map((item) => item.id)),
    [sessions],
  );
  useEffect(() => {
    const ids = new Set<string>(JSON.parse(watchedBotSessions));
    if (ids.size === 0) return;
    const clock = window.setInterval(() => setBotClock(Date.now()), 60_000);
    let update: number | undefined;
    const off = onNotify((method, params) => {
      if (
        method !== 'agent.changed' ||
        !params ||
        typeof params !== 'object' ||
        'partial' in params ||
        !('session_id' in params) ||
        typeof params.session_id !== 'string' ||
        !ids.has(params.session_id)
      )
        return;
      window.clearTimeout(update);
      update = window.setTimeout(() => {
        setBotClock(Date.now());
        void refreshSessions();
      }, 350);
    });
    return () => {
      off();
      window.clearInterval(clock);
      window.clearTimeout(update);
    };
  }, [watchedBotSessions, refreshSessions]);

  const botChats = useMemo(() => {
    const chats = new Map<string, AgentSession[]>();
    const profileIds = new Set(profiles.map((profile) => profile.id));
    for (const session of sessions) {
      const bot = session.profile && profileIds.has(session.profile.id) ? session.profile.id : DEFAULT_BOT;
      const list = chats.get(bot) ?? [];
      list.push(session);
      chats.set(bot, list);
    }
    for (const list of chats.values()) list.sort((a, b) => b.updated_at - a.updated_at);
    return chats;
  }, [profiles, sessions]);

  const renameProfile = async (profile: AgentProfile, name: string) => {
    try {
      const res = await agentApi.agentProfileSave({
        id: profile.id,
        name,
        color: profile.color,
        description: profile.description,
        role: profile.role,
        memory_scope: profile.memory_scope,
        instructions: profile.instructions,
        starter: profile.starter,
        daily_tokens: profile.daily_tokens ?? null,
        model: profile.model ?? null,
        tools: profile.tools,
        tools_deny: profile.tools_deny ?? [],
      });
      setProfiles((prev) =>
        prev.map((p) => (p.id === profile.id ? res.profile : p)).sort((a, b) => a.name.localeCompare(b.name, 'es')),
      );
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo renombrar el agente'), type: 'error' });
    }
  };

  const removeProfile = async (profile: AgentProfile) => {
    const ok = await confirm({
      title: 'Borrar agente',
      description: `Se borrará «${profile.name}». Sus conversaciones se conservan.`,
      confirmLabel: 'Borrar',
      type: 'destructive',
    });
    if (!ok) return;
    try {
      await agentApi.agentProfileDelete(profile.id);
      setProfiles((prev) => prev.filter((p) => p.id !== profile.id));
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo borrar el agente'), type: 'error' });
    }
  };

  const { unread, pendingThreads, readThreads } = useThreadReads(sessions, reading, sidebarPrefs, showHidden);
  const pendingFor = (id: string) => pendingThreads(botChats.get(id) ?? []);
  const markRead = (id: string) => {
    if (sidebarPrefs.unread.includes(id)) setSidebarPrefs((p) => ({ ...p, unread: toggleId(p.unread, id, false) }));
  };

  const toggleUnread = (id: string, on: boolean) => {
    if (on) return setSidebarPrefs((p) => ({ ...p, unread: toggleId(p.unread, id, true) }));
    const chats = botChats.has(id) ? pendingFor(id) : sessions.filter((chat) => chat.id === id);
    readThreads(chats);
    const cleared = new Set([id, ...chats.map((chat) => chat.id)]);
    setSidebarPrefs((p) => ({ ...p, unread: p.unread.filter((key) => !cleared.has(key)) }));
  };

  const hasUnread = (id: string) => unread.has(id) || pendingFor(id).length > 0;

  const sidebarMenu = (id: string, name: string, noun: 'conversación' | 'agente') => ({
    id,
    name,
    noun,
    renameLabel: noun === 'agente' ? 'Cambiar nombre del agente' : 'Cambiar nombre',
    pinned: sidebarPrefs.pinned.includes(id),
    unread: hasUnread(id),
    hidden: sidebarPrefs.hidden.includes(id),
    section: sidebarPrefs.sections[id],
    onPin: (on: boolean) => setSidebarPrefs((p) => ({ ...p, pinned: toggleId(p.pinned, id, on) })),
    onUnread: (on: boolean) => toggleUnread(id, on),
    onHidden: (on: boolean) => setSidebarPrefs((p) => ({ ...p, hidden: toggleId(p.hidden, id, on) })),
    onSection: (section: string | null) =>
      setSidebarPrefs((p) => {
        const sections = { ...p.sections };
        if (section) sections[id] = section;
        else delete sections[id];
        return { ...p, sections };
      }),
    onCopied: (success: boolean) => addToast(copyToast(success, 'ID copiado')),
  });
  return {
    sidebarPrefs,
    setSidebarPrefs,
    showHidden,
    setShowHidden,
    search,
    setSearch,
    searchOpen,
    setSearchOpen,
    agentsExpanded,
    setAgentsExpanded,
    agentsCollapsed,
    setAgentsCollapsed,
    expandedBotChats,
    setExpandedBotChats,
    sortBotsByActivity,
    setSortBotsByActivity,
    keepAwake,
    keepAwakeSaving,
    changeKeepAwake,
    botClock,
    botListId,
    hiddenItemsId,
    sessionSearchRef,
    sidebarOpen,
    setSidebarOpen,
    profiles,
    setProfiles,
    acceptedProposals,
    saveProfile,
    editing,
    setEditing,
    botOptions,
    botChats,
    unread,
    pendingFor,
    renameProfile,
    removeProfile,
    markRead,
    sidebarMenu,
  };
}
