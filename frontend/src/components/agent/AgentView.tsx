// @refresh reset
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AgentDecisionTarget, AgentFilePreviewTarget, AgentInboxItem, AgentModelRef, AgentToolRule, AgentFileRule, AgentDecisionRule } from '../../api/agentApi';
import { ArtifactPreviewContext, FileForwardContext, FilePreviewContext, HtmlOpenContext, type ArtifactPreviewTarget, type FilePreviewRequest } from './filePreviewContext';
import { MentionablesContext } from './agentMentions';
import { PanelLeftClose, PanelLeftOpen, Settings2, X } from 'lucide-react';
import {
  agentApi,
  type AgentApprovalRules,
  type AgentChannel,
  type AgentPermissionMode,
  type AgentReasoningEffort,
  type AgentProfile,
  type AgentPanel,
  type AgentPanelResponse,
  type AgentApproval,
  type AgentSession,
} from '../../api/agentApi';
import { aiProvidersApi, type AiProviderSpec } from '../../api/aiProvidersApi';
import { onNotify } from '../../api/core';
import { errorMessage } from '../../utils/errors';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import { useAnchoredPopover } from '../../hooks/useAnchoredPopover';
import { useConversationDrafts } from './useConversationDrafts';
import { MessageReplyContext, messageReply, type ReplyToMessage } from './messageReply';
import AgentAttentionInbox from './AgentAttentionInbox';
import { restoreAgentReviewSource } from './restoreAgentReviewSource';
import type { AgentReviewSource } from '../espacios/utils/agentReviewSource';
import { AgentNeedsYou, AgentSuggestions, useAgentInbox } from './AgentNeedsYou';
import Button from '../ui/Button';
import { WithHoverTooltip } from '../ui/HoverTooltip';
import ContextChips from './ContextChips';
import { toggleId } from './SidebarItemMenu';
import AgentBotPanel from './AgentBotPanel';
import SubagentRoster from './SubagentRoster';
import RoomRoster from './RoomRoster';
import AgentProgress from './AgentProgress';
import { useAgentSidebar, DEFAULT_BOT, BOT_SIDEBAR_BREAKPOINT } from './useAgentSidebar';
import { useAgentTranscript, SESSION_KEY } from './useAgentTranscript';
import { useAgentMessageQueue } from './useAgentMessageQueue';
import { useAgentComposerSuggestions } from './useAgentComposerSuggestions';
import { AgentToolsPopover, useAgentTools } from './AgentTools';
import { AgentSidebar } from './AgentSidebar';
import { AgentComposer } from './AgentComposer';
import { AgentMessageQueue, AgentSendReceipts } from './AgentMessageQueue';
import { AgentTranscript } from './AgentTranscript';
import { LivingHost } from './LivingUiCard';
import { AgentConversationHeader } from './AgentConversationHeader';
import { forgetTranscript } from './transcriptCache';

export { reuseMessages } from './agentMessageSnapshot';

const AgentFilePreview = lazy(() => import('./AgentFilePreview'));
const loadBrowserPanel = () => import('./AgentBrowserPanel');
const AgentBrowserPanel = lazy(loadBrowserPanel);
const ScheduledTasksPanel = lazy(() => import('./ScheduledTasksPanel'));
const BOT_PANEL_KEY = 'antares.agent.botPanel';
type ConversationFilePreview = FilePreviewRequest<AgentFilePreviewTarget | ArtifactPreviewTarget> & { page?: number };

function showConversationHero(sessionId: string, messagesSessionId: string, empty: boolean, decisions: AgentInboxItem[]) {
  return (!sessionId && empty) || (messagesSessionId === sessionId && empty && decisions.length === 0);
}

function useAgentSidePanels(browserOpen: boolean, filePreview: ConversationFilePreview | null, sessionId: string) {
  const narrow = useMediaQuery('(max-width: 1023px)');
  const [mobileOpen, setMobileOpen] = useState(false);
  useEffect(() => { setMobileOpen(false); }, [narrow]);
  const [desktopOpen, setOpen] = useState(() => {
    try {
      return localStorage.getItem(BOT_PANEL_KEY) !== '0';
    } catch {
      console.warn('No se pudo leer la preferencia del panel del Bot.');
      return true;
    }
  });
  const toggleDesktop = () =>
    setOpen((previous) => {
      try {
        localStorage.setItem(BOT_PANEL_KEY, previous ? '0' : '1');
      } catch {
        console.warn('No se pudo guardar la preferencia del panel del Bot.');
      }
      return !previous;
    });
  const activePreview = !browserOpen && filePreview?.sessionId === sessionId ? filePreview : null;
  const open = narrow ? mobileOpen : desktopOpen;
  const toggle = narrow ? () => setMobileOpen((previous) => !previous) : toggleDesktop;
  return { botPanel: { open, toggle }, showBotPanel: open && !browserOpen && !activePreview, activePreview,
    closeMobilePanel: () => setMobileOpen(false), narrow };
}

function isBotPanelModal(narrow: boolean, profile: unknown, panelVisible: boolean) {
  return narrow && Boolean(profile) && panelVisible;
}

function SidebarToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const label = open ? 'Ocultar barra lateral' : 'Mostrar barra lateral';
  const Icon = open ? PanelLeftClose : PanelLeftOpen;
  return (
    <WithHoverTooltip label={label} className="absolute left-3 top-1.5 z-10 md:top-2">
      <Button
        variant="none"
        size="none"
        className="flex size-6 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] md:size-7"
        aria-label={label}
        aria-expanded={open}
        onClick={onToggle}
      >
        <Icon size={16} />
      </Button>
    </WithHoverTooltip>
  );
}

function SidebarRegion({ pinnedSessionId, children }: { pinnedSessionId?: string; children: ReactNode }) {
  return pinnedSessionId ? null : children;
}

function ProviderSettingsShortcut({ onConfigure }: { onConfigure?: () => void }) {
  if (!onConfigure) return null;
  return (
    <Button variant="none" size="none" aria-label="Configurar proveedor" onClick={onConfigure}
      className="absolute left-11 top-1.5 flex size-6 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)] md:hidden">
      <Settings2 size={14} />
    </Button>
  );
}

function hasStarter(profile: AgentProfile, sessionId: string): profile is AgentProfile & { starter: string } {
  return Boolean(profile.starter && sessionId);
}

function observeDock(dock: HTMLDivElement | null) {
  if (!dock || typeof ResizeObserver === 'undefined') return;
  const conversation = dock.parentElement;
  const observer = new ResizeObserver(() => conversation?.style.setProperty('--agent-dock-h', `${dock.offsetHeight}px`));
  observer.observe(dock);
  return () => observer.disconnect();
}

export default function AgentView({
  getInitialSessions,
  onConfigureProvider,
  onOpenModule,
  pinnedSessionId,
  takeReviewSource,
}: {
  active?: boolean;
  pinnedSessionId?: string;
  takeReviewSource?: () => AgentReviewSource | undefined;
  getInitialSessions?: () => ReturnType<typeof agentApi.agentSessionsList> | undefined;
  onConfigureProvider?: () => void;
  onOpenModule?: (module: string, id?: string) => void;
}) {
  const { addToast } = useToast();
  const { confirm } = useDialog();
  const [providers, setProviders] = useState<AiProviderSpec[]>([]);
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [sessionId, setSessionId] = useState(pinnedSessionId ?? '');
  const sessionSelectionRef = useRef(0);
  const sessionsRequestRef = useRef(0);
  const profileCreationsRef = useRef(new Map<string, Promise<AgentSession | null>>());
  const refreshSessions = useCallback(async (
    created?: AgentSession,
    initialRequest?: ReturnType<typeof agentApi.agentSessionsList>,
  ) => {
    const request = ++sessionsRequestRef.current;
    try {
      const readSessions = () => agentApi.agentSessionsList(true);
      const res = await (initialRequest ? initialRequest.catch(readSessions) : readSessions());
      const listed = created && !res.sessions.some((item) => item.id === created.id)
        ? [created, ...res.sessions]
        : res.sessions;
      if (request === sessionsRequestRef.current) setSessions(listed);
      return listed;
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudieron cargar las conversaciones'), type: 'error' });
      return null;
    }
  }, [addToast]);
  const agentTools = useAgentTools({ sessionId, addToast });
  const transcript = useAgentTranscript({ sessionId, addToast, remember: !pinnedSessionId });
  const sidebar = useAgentSidebar({ sessions, reading: transcript.messagesSessionId, refreshSessions, addToast, confirm });
  const {
    setSearchOpen,
    sessionSearchRef,
    sidebarOpen,
    setSidebarOpen,
    profiles,
    markRead,
  } = sidebar;
  const { needs_you, suggestions: inboxSuggestions, dismiss, inboxError } = useAgentInbox();
  useEffect(() => {
    if (inboxError) addToast({ type: 'error', message: inboxError });
  }, [addToast, inboxError]);
  const [decisionFocus, setDecisionFocus] = useState<{ id: string } | null>(null);
  const chatDecisions = needs_you.filter((decision) => decision.session_id === sessionId);
  const {
    messages,
    setPendingTaskOrigin,
    messagesSessionId,
    setPanels,
    context,
    pending,
    running,
    delegations,
    rooms,
    tokenBudget,
    messagesVersionRef,
    sessionIdRef,
    compactTranscript,
    attention,
    loadMessages,
    progress,
    cancellingProgress,
    cancelProgress,
  } = transcript;
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [modelBusy, setModelBusy] = useState(false);
  const [permissionsBusy, setPermissionsBusy] = useState(false);
  const [globalRules, setGlobalRules] = useState<AgentApprovalRules>({});
  const [reasoningBusy, setReasoningBusy] = useState(false);
  const drafts = useConversationDrafts(sessionId, sessions, addToast);
  const { text: draft, attachments, skill: activeSkill } = drafts.current;
  useEffect(() => {
    let cancelled = false;
    agentApi
      .agentPolicyGet()
      .then((res) => {
        if (!cancelled) setGlobalRules(res.rules);
      })
      .catch(() => {
        if (!cancelled) addToast({ message: 'No se pudieron consultar los permisos del agente.', type: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const [deciding, setDeciding] = useState<{ id: string; approved: boolean } | null>(null);
  const decisionRef = useRef<string | null>(null);
  const [filePreview, setFilePreview] = useState<ConversationFilePreview | null>(null);
  useEffect(() => {
    setFilePreview((current) => current?.sessionId === sessionId ? current : null);
  }, [sessionId]);
  const [selectingWorkspace, setSelectingWorkspace] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const { botPanel, showBotPanel, activePreview, closeMobilePanel, narrow } = useAgentSidePanels(browserOpen, filePreview, sessionId);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [attentionInboxOpen, setAttentionInboxOpen] = useState(false);
  const session = sessions.find((s) => s.id === sessionId) ?? null;
  const contextMenu = useAnchoredPopover<HTMLButtonElement, HTMLDivElement>({
    align: 'end',
    estimatedWidth: 360,
    estimatedHeight: 180,
    maxHeightCap: 360,
    stopEscapePropagation: true,
  });
  useEffect(() => {
    contextMenu.close();
  }, [sessionId, contextMenu.close]);

  useEffect(() => {
    void (async () => {
      try {
        const res = await aiProvidersApi.aiProvidersList();
        setProviders(res.providers);
        const ready = res.providers.find((p) => p.configured && !p.needs_key) ?? res.providers.find((p) => p.has_key);
        if (ready) {
          setProvider(ready.id);
          setModel(ready.default_model);
        }
      } catch (err) {
        addToast({ message: errorMessage(err, 'No se pudieron cargar los proveedores'), type: 'error' });
      }
    })();
  }, [addToast]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const restored = await refreshSessions(undefined, getInitialSessions?.());
      if (!active || sessionSelectionRef.current !== 0) return;
      restoreAgentReviewSource({
        source: takeReviewSource?.(),
        sessions: restored,
        saved: pinnedSessionId || localStorage.getItem(SESSION_KEY),
        onOpen: (source) => {
          setPendingTaskOrigin({ session: source.sessionId, id: source.taskId, kind: 'task' });
          setSessionId(source.sessionId);
        },
        onUnavailable: () => addToast({ message: 'No está disponible la conversación original de esta revisión.', type: 'error' }),
        onRestore: setSessionId,
      });
    })();
    return () => { active = false; };
  }, [getInitialSessions, refreshSessions, pinnedSessionId, takeReviewSource, setPendingTaskOrigin, addToast]);

  useEffect(
    () =>
      onNotify((method, params) => {
        if (method === 'agent.browser' && (params as { reason?: string } | null)?.reason === 'agent-open')
          setBrowserOpen(true);
      }),
    [],
  );

  const savePermissions = async (save: () => Promise<{ session: AgentSession }>) => {
    if (permissionsBusy) return false;
    setPermissionsBusy(true);
    try {
      const { session: updated } = await save();
      setSessions((list) => list.map((item) => (item.id === updated.id ? updated : item)));
      return true;
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudieron guardar los permisos'), type: 'error' });
      return false;
    } finally {
      setPermissionsBusy(false);
    }
  };
  const changePermissions = async (mode: AgentPermissionMode) => {
    if (sessionId) await savePermissions(() => agentApi.agentSessionPermissionsSet(sessionId, mode));
  };
  const changeToolPermissions = (rules: AgentToolRule[]) =>
    sessionId ? savePermissions(() => agentApi.agentToolRulesSet(sessionId, rules)) : Promise.resolve(false);
  const changeFilePermission = async (rule: AgentFileRule) => {
    if (session) {
      await savePermissions(() => agentApi.agentSessionRulesSet(session.id, { ...session.approval_rules, files: rule }));
    }
  };
  const undoEffect = useCallback(async (callId: string) => {
    const id = sessionId;
    if (!id) return;
    try {
      await agentApi.agentEffectUndo(id, callId);
      addToast({ message: 'Acción deshecha.', type: 'success' });
      await loadMessages(id, false);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo deshacer la acción'), type: 'error' });
    }
  }, [sessionId, addToast, loadMessages]);
  const changeReasoning = async (effort: AgentReasoningEffort) => {
    if (!sessionId || reasoningBusy) return;
    setReasoningBusy(true);
    try {
      const { session: updated } = await agentApi.agentSessionReasoningSet(sessionId, effort);
      setSessions((list) => list.map((item) => (item.id === updated.id ? updated : item)));
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo cambiar el razonamiento'), type: 'error' });
    } finally {
      setReasoningBusy(false);
    }
  };
  const readyProviders = providers.filter((p) => p.configured && (!p.needs_key || p.has_key));
  const providerLabel = providers.find((p) => p.id === provider)?.label ?? provider;
  const suggestions = useAgentComposerSuggestions({ draft, drafts, sessionId, profiles, addToast });

  const createSession = async (profile?: AgentProfile) => {
    try {
      const { session: created } = await agentApi.agentSessionCreate({
        provider,
        model: model || undefined,
        ...(profile ? { profile_id: profile.id } : {}),
      });
      setSessions((list) => [created, ...list.filter((item) => item.id !== created.id)]);
      void refreshSessions(created);
      return created;
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo crear la conversación'), type: 'error' });
      return null;
    }
  };

  const newSession = async (profile?: AgentProfile, adoptDraft = false) => {
    const selection = ++sessionSelectionRef.current;
    const bot = profile?.id ?? DEFAULT_BOT;
    let creation = profileCreationsRef.current.get(bot);
    if (!creation) {
      if (!provider) {
        addToast({ message: 'Elige un proveedor IA', type: 'error' });
        return null;
      }
      creation = createSession(profile);
      profileCreationsRef.current.set(bot, creation);
    }
    const created = await creation;
    if (profileCreationsRef.current.get(bot) === creation) profileCreationsRef.current.delete(bot);
    if (!created) return null;
    if (adoptDraft) drafts.adoptNew(created.id);
    if (selection === sessionSelectionRef.current) {
      setSessionId(created.id);
      if (window.innerWidth < BOT_SIDEBAR_BREAKPOINT) setSidebarOpen(false);
      if (profile?.starter) drafts.update(created.id, () => ({ text: profile.starter }), true);
    }
    return created.id;
  };

  const queue = useAgentMessageQueue({ sessionId, drafts, newSession, refreshSessions, addToast, modelBusy, selectingWorkspace, transcript });
  const {
    sendInFlightRef,
    setQueued,
    setPausedQueues,
    restoredDrafts,
    stopping,
    attachFiles,
  } = queue;
  const removeSession = async (id: string) => {
    const target = sessions.find((s) => s.id === id);
    const ok = await confirm({
      title: 'Eliminar conversación',
      description: `Se eliminará "${target?.title || 'Conversación'}" y todo su historial. Esta acción no se puede deshacer.`,
      confirmLabel: 'Eliminar',
      type: 'destructive',
    });
    if (!ok) return;
    try {
      await agentApi.agentSessionDelete(id);
      drafts.discard(id);
      restoredDrafts.current.delete(id);
      setPausedQueues((current) => toggleId(current, id, false));
      forgetTranscript(id);
      const version = messagesVersionRef.current.get(id);
      if (version) version.version += 1;
      else messagesVersionRef.current.set(id, { version: 1, pending: 0 });
      setQueued((q) => q.filter((i) => i.session !== id));
      if (sessionId === id) {
        setSessionId('');
        localStorage.removeItem(SESSION_KEY);
      }
      addToast({ message: 'Conversación eliminada', type: 'success' });
      await refreshSessions();
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo eliminar la conversación'), type: 'error' });
    }
  };

  const renameSession = async (id: string, title: string) => {
    try {
      await agentApi.agentSessionRename(id, title);
      await refreshSessions();
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo renombrar la conversación'), type: 'error' });
    }
  };

  const setIncognito = async (id: string, incognito: boolean) => {
    try {
      await agentApi.agentSessionIncognitoSet(id, incognito);
      drafts.setPrivate(id, incognito);
      await refreshSessions();
      addToast({ message: incognito ? 'Modo incógnito activado: esta conversación no alimentará la memoria' : 'Modo incógnito desactivado', type: 'success' });
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo cambiar el modo incógnito'), type: 'error' });
    }
  };

  const selectSession = (id: string) => {
    sessionSelectionRef.current += 1;
    markRead(id);
    setSessionId(id);
    if (window.innerWidth < BOT_SIDEBAR_BREAKPOINT) setSidebarOpen(false);
  };

  const openDecision = (id: string, target?: AgentDecisionTarget) => {
    setAttentionInboxOpen(false);
    selectSession(id);
    if (target?.kind === 'question') setPendingTaskOrigin({ session: id, id: target.ref, kind: 'decision' });
    if (target?.kind === 'file') {
      setBrowserOpen(false);
      setFilePreview({ sessionId: id, target: { kind: 'resource', resource: target.resource }, page: target.page });
    }
  };
  const focusDecision = (id: string, decision: AgentInboxItem) => {
    setAttentionInboxOpen(false);
    setDecisionFocus({ id: decision.id });
    transcript.jumpToEnd();
    selectSession(id);
  };

  const openProfileSession = async (profile: AgentProfile) => {
    const selection = ++sessionSelectionRef.current;
    markRead(profile.id);
    const active = sessions.find((item) => item.id === sessionId && item.profile?.id === profile.id);
    const latest = (list: AgentSession[]) =>
      list.filter((item) => item.profile?.id === profile.id).sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))[0];
    const existing = active ?? latest(sessions);
    if (existing) {
      selectSession(existing.id);
      return;
    }
    if (profileCreationsRef.current.has(profile.id)) {
      await newSession(profile);
      return;
    }
    const listed = await refreshSessions();
    if (!listed || selection !== sessionSelectionRef.current) return;
    const restored = latest(listed);
    if (restored && !profileCreationsRef.current.has(profile.id)) selectSession(restored.id);
    else await newSession(profile);
  };

  const removeFile = async (path: string) => {
    if (!sessionId) return;
    try {
      await agentApi.agentContextRemoveFile(sessionId, path);
      await loadMessages(sessionId, false);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo retirar el archivo'), type: 'error' });
    }
  };

  const selectWorkspace = async () => {
    const id = sessionId;
    if (!id || selectingWorkspace) return;
    setSelectingWorkspace(true);
    try {
      await agentApi.agentWorkspaceSelect(id);
      if (sessionIdRef.current === id) await loadMessages(id, false);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo seleccionar la carpeta de trabajo'), type: 'error' });
    } finally {
      setSelectingWorkspace(false);
    }
  };

  const setWorkspace = async (path: string) => {
    if (!sessionId) return;
    try {
      await agentApi.agentWorkspaceSet(sessionId, path);
      await loadMessages(sessionId, false);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo cambiar el espacio de trabajo'), type: 'error' });
    }
  };

  const panelReplyBlocked = () => sendInFlightRef.current || modelBusy || stopping || selectingWorkspace;
  const respondPanel = async (panel: AgentPanel, response: AgentPanelResponse) => {
    const id = panel.session_id;
    if (!id || id !== sessionIdRef.current) return;
    if (panelReplyBlocked()) {
      throw new Error('Espera un momento y vuelve a responder el panel');
    }
    try {
      const { panel: updated } = await agentApi.agentPanelReply(id, panel.id, response);
      if (id === sessionIdRef.current) {
        setPanels((current) => current.map((item) => item.id === updated.id ? updated : item));
      }
    } finally {
      if (id === sessionIdRef.current) await loadMessages(id);
    }
  };
  const respondPanelRef = useRef(respondPanel);
  useEffect(() => {
    respondPanelRef.current = respondPanel;
  }, [respondPanel]);
  const respondPanelStable = useCallback(
    (panel: AgentPanel, response: AgentPanelResponse) => respondPanelRef.current(panel, response),
    [],
  );

  const decide = async (id: string, ok: boolean, opts?: Parameters<typeof agentApi.agentApprove>[1]) => {
    if (decisionRef.current) return;
    decisionRef.current = id;
    setDeciding({ id, approved: ok });
    try {
      if (ok) await agentApi.agentApprove(id, opts);
      else await agentApi.agentDeny(id);
      await loadMessages(sessionId);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo aplicar la decisión'), type: 'error' });
    } finally {
      decisionRef.current = null;
      setDeciding(null);
    }
  };
  const decideWithRule = async (approval: AgentApproval, channel: AgentChannel, rule: AgentDecisionRule) => {
    if (!session || !channel || decisionRef.current) return;
    decisionRef.current = approval.id;
    setDeciding({ id: approval.id, approved: rule === 'allow' });
    try {
      const decision = { channel, rule };
      if (rule === 'allow') await agentApi.agentApprove(approval.id, decision);
      else await agentApi.agentDeny(approval.id, decision);
      setSessions((list) =>
        list.map((item) =>
          item.id === session.id
            ? { ...item, approval_rules: { ...(item.approval_rules ?? {}), [channel]: rule } }
            : item,
        ),
      );
      try {
        const policy = await agentApi.agentPolicyGet();
        setGlobalRules(policy.rules);
      } catch {
        addToast({ message: 'Se aplicó la decisión, pero no se pudieron actualizar los permisos.', type: 'error' });
      }
      await loadMessages(sessionId);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo aplicar la decisión'), type: 'error' });
      await refreshSessions();
    } finally {
      decisionRef.current = null;
      setDeciding(null);
    }
  };

  const showHero = showConversationHero(sessionId, messagesSessionId, messages.length === 0, chatDecisions);
  const activeProfile = session?.profile ? (profiles.find((item) => item.id === session.profile?.id) ?? null) : null;
  const mentionables = useMemo(
    () => ({ profiles, connectors: suggestions.connectors }),
    [profiles, suggestions.connectors],
  );
  const agentIdentity = useMemo(
    () => (session
      ? { seed: session.profile?.id ?? session.id, name: session.profile?.name ?? 'Antares', color: activeProfile?.color, mascot: activeProfile?.mascot, isBot: !!session.profile }
      : undefined),
    [session, activeProfile],
  );
  const replyHandler = useRef<ReplyToMessage | null>(null);
  useLayoutEffect(() => {
    replyHandler.current = (text, side) => {
      drafts.update(sessionId, () => ({ reply: messageReply(side === 'user' ? 'Tú' : agentIdentity?.name ?? 'Antares', text) }), true);
      suggestions.draftRef.current?.focus();
    };
  }, [sessionId, drafts.update, suggestions.draftRef, agentIdentity?.name]);
  const replyToMessage = useCallback<ReplyToMessage>(
    (text, side) => replyHandler.current?.(text, side),
    [],
  );

  const changeModel = async (next: AgentModelRef) => {
    if (modelBusy || running || pending.length > 0) return;
    if (!session) {
      setProvider(next.provider);
      setModel(next.model);
      return;
    }
    setModelBusy(true);
    try {
      const res = await agentApi.agentSessionModelSet(session.id, next.provider, next.model);
      setSessions((prev) => prev.map((item) => (item.id === res.session.id ? res.session : item)));
      setProvider(next.provider);
      setModel(next.model);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo cambiar el modelo'), type: 'error' });
    } finally {
      setModelBusy(false);
    }
  };

  const previewResource = useCallback(
    (resource: string) => {
      if (sessionId) {
        setBrowserOpen(false);
        setFilePreview({ sessionId, target: { kind: 'resource', resource } });
      }
    },
    [sessionId],
  );
  const openingHtml = useRef(new Set<string>());
  const openHtml = useCallback(async (resource: string) => {
    if (!sessionId || sessionId !== messagesSessionId) return;
    const key = `${sessionId}\n${resource}`;
    if (openingHtml.current.has(key)) return;
    openingHtml.current.add(key);
    try {
      await Promise.all([agentApi.agentFileOpenHtml(sessionId, resource), loadBrowserPanel()]);
      if (sessionIdRef.current === sessionId) setBrowserOpen(true);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo abrir el HTML'), type: 'error' });
    } finally {
      openingHtml.current.delete(key);
    }
  }, [sessionId, messagesSessionId, sessionIdRef, addToast]);
  const previewArtifact = useCallback(
    (target: ArtifactPreviewTarget) => {
      if (sessionId) {
        setBrowserOpen(false);
        setFilePreview({ sessionId, target });
      }
    },
    [sessionId],
  );
  const forwardResource = (resource: string) => {
    if (!sessionId) return;
    void queue.attachToDraft(async () =>
      (await agentApi.agentAttach('files', { session_id: sessionId, resources: [resource] })).attachments);
  };
  return (
    <MentionablesContext.Provider value={mentionables}>
    <FilePreviewContext.Provider value={previewResource}>
    <HtmlOpenContext.Provider value={openHtml}>
    <ArtifactPreviewContext.Provider value={previewArtifact}>
    <FileForwardContext.Provider value={forwardResource}>
    <MessageReplyContext value={replyToMessage}>
      <div
        className="agent-workspace relative flex h-full min-h-0 bg-[var(--bg-surface)]"
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
            e.preventDefault();
            setSidebarOpen(true);
            setSearchOpen(true);
            sessionSearchRef.current?.focus();
          }
        }}
      >
        <SidebarRegion pinnedSessionId={pinnedSessionId}>
        <AgentSidebar
          sidebar={sidebar}
          provider={provider}
          readyProviders={readyProviders}
          newSession={newSession}
          activeProfile={activeProfile}
          openProfileSession={openProfileSession}
          sessionId={sessionId}
          selectSession={selectSession}
          decisions={needs_you}
          openDecision={focusDecision}
          renameSession={renameSession}
          removeSession={removeSession}
        />
        </SidebarRegion>

        <main
          aria-label="Conversación del agente"
          inert={isBotPanelModal(narrow, activeProfile, showBotPanel)}
          className="agent-conversation relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-base)] max-md:pt-9"
        >
          <SidebarRegion pinnedSessionId={pinnedSessionId}>
            <SidebarToggle open={sidebarOpen} onToggle={() => setSidebarOpen((open) => !open)} />
          </SidebarRegion>
          <ProviderSettingsShortcut onConfigure={onConfigureProvider} />
          <AgentConversationHeader
            transcript={transcript}
            agentTools={agentTools}
            session={session}
            sessionId={sessionId}
            contextMenu={contextMenu}
            setTasksOpen={setTasksOpen}
            browserOpen={browserOpen}
            setBrowserOpen={setBrowserOpen}
            profiles={profiles}
            sections={sidebar.sidebarPrefs.sections}
            renameSession={renameSession}
            removeSession={removeSession}
            addToast={addToast}
            setIncognito={setIncognito}
            setAttentionInboxOpen={setAttentionInboxOpen}
            botPanel={activeProfile ? botPanel : undefined}
            showActions={!pinnedSessionId}
          />

          <LivingHost.Provider value={{
            saved: transcript.reloadVisibleMessages,
            send: async (session, text) => {
              if (session !== sessionIdRef.current || panelReplyBlocked()) throw new Error('Espera a que termine el turno para enviar.');
              return queue.sendToSession({ session, text, requestId: crypto.randomUUID(), attachments: [], correction: false });
            },
          }}>
          <AgentTranscript
            transcript={transcript}
            admitting={queue.admitting}
            session={session}
            sessionId={sessionId}
            showHero={showHero}
            decisions={<AgentNeedsYou decisions={chatDecisions} focus={decisionFocus} onOpen={openDecision} />}
            agentIdentity={agentIdentity}
            readyProviders={readyProviders}
            onConfigureProvider={onConfigureProvider}
            sessions={sessions}
            selectSession={selectSession}
            undoEffect={undoEffect}
            respondPanelStable={respondPanelStable}
            deciding={deciding}
            decide={decide}
            decideWithRule={decideWithRule}
            refreshAfterFileApproval={() => {
              void loadMessages(sessionId);
              void refreshSessions();
            }}
            activeProfile={activeProfile}
            onOpenModule={onOpenModule}
            profiles={profiles}
            acceptedProposals={sidebar.acceptedProposals}
            onReviewProfile={(proposal) => sidebar.setEditing({ proposal })}
            onOpenProfile={openProfileSession}
            onOnboarded={(saved) => {
              sidebar.saveProfile(saved);
              if (hasStarter(saved, sessionId)) drafts.update(sessionId, () => ({ text: saved.starter }), true);
            }}
            onContinue={(text) =>
              void queue.sendToSession({
                session: sessionId,
                text,
                requestId: crypto.randomUUID(),
                attachments: [],
                correction: false,
              })
            }
          />
          </LivingHost.Provider>
          <div ref={observeDock} className="agent-composer-dock absolute inset-x-0 bottom-0 z-10 mx-auto w-full pb-3">
            {rooms.length > 0 && <RoomRoster rooms={rooms} />}
            {!compactTranscript && (
              <AgentProgress
                items={progress}
                cancelling={cancellingProgress}
                onCancel={(item) => void cancelProgress(item)}
              />
            )}
            {delegations.length > 0 && <SubagentRoster items={delegations} />}
            {attention && attention.kind !== 'working' && (
              <div
                role="region"
                aria-label="Atención del agente"
                className="mb-2 flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--agent-panel)] px-3 py-2 shadow-sm"
              >
                <p className="min-w-0 flex-1 text-base text-[var(--text-secondary)]">{attention.text}</p>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-controls={attention.kind === 'item' ? attention.target : undefined}
                  onClick={() => {
                    if (attention.kind === 'stale') {
                      void loadMessages(sessionId, false);
                    } else if (attention.kind === 'item') {
                      const target = document.getElementById(attention.target);
                      target?.scrollIntoView({
                        block: 'nearest',
                        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
                      });
                      target?.querySelector<HTMLElement>('input, button, summary')?.focus({ preventScroll: true });
                    }
                  }}
                >
                  {attention.kind === 'item' ? attention.action : 'Reintentar actualización'}
                </Button>
              </div>
            )}
            <AgentMessageQueue
              queue={queue}
              transcript={transcript}
              sessionId={sessionId}
              modelBusy={modelBusy}
            />
            <AgentComposer
              transcript={transcript}
              queue={queue}
              suggestions={suggestions}
              session={session}
              sessionId={sessionId}
              removeFile={removeFile}
              setWorkspace={setWorkspace}
              drafts={drafts}
              draft={draft}
              attachments={attachments}
              activeSkill={activeSkill}
              profiles={profiles}
              provider={provider}
              readyProviders={readyProviders}
              providerLabel={providerLabel}
              model={model}
              modelBusy={modelBusy}
              permissionsBusy={permissionsBusy}
              reasoningBusy={reasoningBusy}
              globalRules={globalRules}
              changeModel={changeModel}
              changePermissions={changePermissions}
              changeFilePermission={changeFilePermission}
              changeToolPermissions={changeToolPermissions}
              changeReasoning={changeReasoning}
              selectingWorkspace={selectingWorkspace}
              selectWorkspace={selectWorkspace}
              setFilePreview={setFilePreview}
              setBrowserOpen={setBrowserOpen}
            />
            <AgentSendReceipts queue={queue} modelBusy={modelBusy} />
            {tokenBudget && tokenBudget.used >= tokenBudget.limit * 0.8 && (
              <p role="status" className="mt-1.5 text-right text-sm text-[var(--accent-yellow)]">
                {tokenBudget.used >= tokenBudget.limit
                  ? 'Este agente agotó su presupuesto diario'
                  : `Este agente usó el ${Math.floor((tokenBudget.used / tokenBudget.limit) * 100)} % de su presupuesto diario`}
                {` (${tokenBudget.used.toLocaleString('es')} de ${tokenBudget.limit.toLocaleString('es')} tokens).`}
              </p>
            )}
          </div>
        </main>

        {activeProfile && showBotPanel && (
          <AgentBotPanel
            profile={activeProfile}
            chats={sidebar.botChats.get(activeProfile.id) ?? []}
            sessionId={sessionId}
            workspace={context?.workspace}
            now={sidebar.botClock}
            onClose={closeMobilePanel}
            modal={narrow}
            onSelect={(id) => { closeMobilePanel(); selectSession(id); }}
            onNewChat={() => {
              closeMobilePanel();
              markRead(activeProfile.id);
              void newSession(activeProfile);
            }}
            onSettings={() => { closeMobilePanel(); sidebar.setEditing(activeProfile); }}
            onOpenComplementos={onOpenModule ? (id) => onOpenModule('complementos', id) : undefined}
            onProfileSaved={(saved) => sidebar.saveProfile(saved)}
          />
        )}
        {activePreview && (
          <Suspense
            fallback={
              <p role="status" className="p-4 text-base text-[var(--text-muted)]">
                Abriendo vista previa…
              </p>
            }
          >
            <AgentFilePreview
              key={`${activePreview.sessionId}:${JSON.stringify(activePreview.target)}:${activePreview.page}`}
              sessionId={activePreview.sessionId}
              target={activePreview.target}
              initialPage={activePreview.page}
              onClose={() => setFilePreview(null)}
            />
          </Suspense>
        )}
        {browserOpen && (
          <Suspense fallback={null}>
            <AgentBrowserPanel
              onClose={() => setBrowserOpen(false)}
              handoverCallId={running && messagesSessionId === sessionId
                ? messages.flatMap((message) => message.tool_calls ?? [])
                  .find((call) => call.name === 'web_handover' && call.status === 'running')?.id
                : undefined}
              onAnnotate={
                sessionId
                  ? (files, source, notes) => {
                      void attachFiles(files);
                      const context = notes.length ? `\n${notes.join('\n')}\n` : '';
                      if (!draft.trim()) {
                        drafts.update(sessionId, () => ({ text: `Mira mi anotación sobre ${source}: ${context}` }), true);
                      } else if (context) {
                        drafts.update(sessionId, () => ({ text: `${draft.trimEnd()}\n${context}` }), true);
                      }
                    }
                  : undefined
              }
            />
          </Suspense>
        )}
        {tasksOpen && session && (
          <Suspense fallback={null}>
            <ScheduledTasksPanel sessions={sessions} sessionId={session.id} onClose={() => setTasksOpen(false)} />
          </Suspense>
        )}
        {attentionInboxOpen && (
          <AgentAttentionInbox sessions={sessions} onClose={() => setAttentionInboxOpen(false)}
            onOpenSession={openDecision}
            proposals={<AgentSuggestions suggestions={inboxSuggestions} onDismiss={dismiss} />}
            onOpenEspacios={onOpenModule ? () => {
              setAttentionInboxOpen(false);
              onOpenModule('espacios');
            } : undefined}
            onOpenTask={(task) => {
              setAttentionInboxOpen(false);
              setPendingTaskOrigin({ session: task.session_id, id: task.id, kind: 'task' });
              selectSession(task.session_id);
            }} />
        )}

        {contextMenu.isOpen &&
          session &&
          createPortal(
            <div
              ref={contextMenu.popupRef}
              role="dialog"
              aria-label="Archivos y accesos"
              className="fixed z-menu-raised overflow-y-auto rounded-2xl border border-[var(--border-medium)] bg-[var(--bg-elevated)] p-3 shadow-lg"
              style={{
                top: contextMenu.position?.top ?? -9999,
                left: contextMenu.position?.left ?? -9999,
                width: contextMenu.position?.width ?? 360,
                maxHeight: contextMenu.position?.maxHeight ?? 360,
                visibility: contextMenu.position ? 'visible' : 'hidden',
              }}
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="text-base font-medium text-[var(--text-primary)]">Archivos y accesos</h2>
                <Button
                  variant="ghost"
                  size="none"
                  className="flex size-6 items-center justify-center"
                  aria-label="Cerrar archivos y accesos"
                  onClick={contextMenu.close}
                >
                  <X size={14} />
                </Button>
              </div>
              <ContextChips
                context={context && { ...context, modules: [], accounts: [] }}
                onRemoveFile={removeFile}
                onSetWorkspace={setWorkspace}
              />
            </div>,
            document.body,
          )}
        <AgentToolsPopover agentTools={agentTools} sessionId={sessionId} />
      </div>
    </MessageReplyContext>
    </FileForwardContext.Provider>
    </ArtifactPreviewContext.Provider>
    </HtmlOpenContext.Provider>
    </FilePreviewContext.Provider>
    </MentionablesContext.Provider>
  );
}
