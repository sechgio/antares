import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  agentApi,
  type AgentContext,
  type AgentDelegation,
  type AgentRoom,
  type AgentPlan,
  type AgentArtifact,
  type AgentQuestion,
  type AgentPanel,
  type AgentApproval,
  type AgentMessage,
  type AgentUsage,
} from '../../api/agentApi';
import { onNotify } from '../../api/core';
import { revealTurn } from './revealTurn';
import type { AgentHandoff } from '../../api/agentHandoff';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import { useLocalStorageState } from '../../hooks/useLocalStorageState';
import { groupTurns, placeArtifacts, placePanels, type TranscriptView } from './AgentTimeline';
import { useConversationAttention } from './useConversationAttention';
import { reuseMessages, isPartialMessage, visiblePlan } from './agentMessageSnapshot';
import { useAgentProgress } from './useAgentProgress';
import { useFollowBottom } from './useFollowBottom';
import {
  cachedTranscript,
  fetchTranscript,
  storeTranscript,
  storeTranscriptRooms,
  type TranscriptSnapshot,
} from './transcriptCache';

const POLL_MS = 1500;
const EMPTY_TRANSCRIPT: TranscriptSnapshot = { messages: [], running: false, pending_approvals: [] };
export const SESSION_KEY = 'antares-agent-session';
const VIEW_KEY = 'antares-agent-transcript-view';
const parseView = (raw: string): TranscriptView => (raw === 'verbose' ? raw : 'normal');
const readHandoffs = (value: { handoffs?: AgentHandoff[] }) => value.handoffs ?? [];
const hasActiveDelegations = (delegations: AgentDelegation[], handoffs: AgentHandoff[]) =>
  delegations.length > 0 || handoffs.some(({ status }) => status === 'pending' || status === 'working');

type OptimisticMessage = { session: string; requestId: string; admitted: boolean; message: AgentMessage };

function rememberSession(sessionId: string, remember: boolean | undefined) {
  if (sessionId && remember !== false) localStorage.setItem(SESSION_KEY, sessionId);
}

export function useAgentTranscript({
  sessionId,
  addToast,
  remember,
}: {
  sessionId: string;
  addToast: ReturnType<typeof useToast>['addToast'];
  remember?: boolean;
}) {
  const [storedMessages, setMessages] = useState<AgentMessage[]>([]);
  const [optimistic, setOptimistic] = useState<OptimisticMessage[]>([]);
  const optimisticHere = useMemo(
    () => optimistic.filter((entry) => entry.session === sessionId).map((entry) => entry.message),
    [optimistic, sessionId],
  );
  const messages = useMemo(
    () => (optimisticHere.length ? [...storedMessages, ...optimisticHere] : storedMessages),
    [storedMessages, optimisticHere],
  );
  const [earlier, setEarlier] = useState<{ messages: AgentMessage[]; before: number | null } | null>(null);
  const [before, setBefore] = useState<number | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyTarget, setHistoryTarget] = useState<number | null>(null);
  const [historySearchOpen, setHistorySearchOpen] = useState(false);
  const [credentialsOpen, setCredentialsOpen] = useState(false);
  const [artifactShelfOpen, setArtifactShelfOpen] = useState(false);
  const [pendingTaskOrigin, setPendingTaskOrigin] = useState<(
    { session: string; id: string; kind: 'task' | 'decision' } |
    { session: string; id: number; kind: 'message' }
  ) | null>(null);
  const historyRequest = useRef(0);
  const loadedEarlier = useRef(false);
  const prependAnchor = useRef<{ node: HTMLElement; top: number } | null>(null);
  const transcriptRevision = useRef<number | null>(null);
  const lastLiveUpdate = useRef(0);
  const [messagesSessionId, setMessagesSessionId] = useState('');
  const [transcriptView, setTranscriptView] = useLocalStorageState<TranscriptView>(VIEW_KEY, {
    parse: parseView,
    fallback: 'normal',
    serialize: (view) => view,
  });

  const [artifacts, setArtifacts] = useState<AgentArtifact[]>([]);
  const [questions, setQuestions] = useState<AgentQuestion[]>([]);
  const [panels, setPanels] = useState<AgentPanel[]>([]);
  const [context, setContext] = useState<AgentContext | null>(null);
  const [usage, setUsage] = useState<AgentUsage | null>(null);
  const [contextWindow, setContextWindow] = useState<number | null>(null);
  const [compactionThresholds, setCompactionThresholds] = useState<{ warn: number; compact: number } | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [pending, setPending] = useState<AgentApproval[]>([]);
  const [running, setRunning] = useState(false);
  const [delegations, setDelegations] = useState<AgentDelegation[]>([]);
  const [handoffs, setHandoffs] = useState<AgentHandoff[]>([]);
  const [rooms, setRooms] = useState<AgentRoom[]>([]);
  const [plan, setPlan] = useState<AgentPlan | null>(null);
  const [canResume, setCanResume] = useState(false);
  const [canResumeSummary, setCanResumeSummary] = useState(false);
  const [tokenBudget, setTokenBudget] = useState<{ limit: number; used: number } | null>(null);
  const [messagesStale, setMessagesStale] = useState(false);

  const timerRef = useRef<number | null>(null);
  const messageRequestsRef = useRef(new Map<string, { queuedSilent?: boolean }>());
  const messagesVersionRef = useRef(new Map<string, { version: number; pending: number }>());
  const sessionIdRef = useRef('');
  const changingSession = sessionId !== sessionIdRef.current;
  const loadingMessages =
    !!sessionId && !optimisticHere.length && (changingSession || (messagesSessionId !== sessionId && !messagesStale));
  const listRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const artifact = [...artifacts].reverse().find((item) => item.files.length > 0);
  const artifactKey = artifact ? `artifact:${artifact.id}:${artifact.files.map((file) => file.sha256).join(',')}` : '';
  const turns = useMemo(() => groupTurns(earlier?.messages ?? messages), [earlier, messages]);
  const turnArtifacts = useMemo(
    () =>
      placeArtifacts(
        turns,
        artifacts.filter(
          (artifact) =>
            artifact.kind !== 'page' ||
            !panels.some((panel) => panel.type === 'page' && panel.props.artifact_id === artifact.id),
        ),
        before === null && !earlier,
      ),
    [turns, artifacts, panels, before, earlier],
  );
  const turnPanels = useMemo(() => placePanels(turns, panels, !earlier), [turns, panels, earlier]);
  const [lastTurn] = turns.filter((turn) => turn.role !== 'user' || !turn.message.received).slice(-1);
  const questionTurn =
    questions.length &&
    lastTurn?.role === 'assistant' &&
    lastTurn.messages.some((message) =>
      message.tool_calls?.some((call) => call.name === 'ask_user' && ['running', 'queued'].includes(call.status)),
    )
      ? lastTurn.key
      : null;
  const openPanel =
    lastTurn?.role === 'assistant'
      ? turnPanels
          .get(lastTurn.key)
          ?.find((panel) => panel.status === 'open' && (panel.type === 'choice' || panel.type === 'form'))
      : undefined;

  const compactTranscript = transcriptView === 'normal';
  const { attention, attentionKey, announcement } = useConversationAttention({
    sessionId,
    changingSession,
    messagesStale,
    pending,
    questions,
    running,
    messages,
    compactTranscript,
    openPanel,
  });

  // Todo lo que acompaña a los mensajes se aplica junto: restaurado desde caché, la conversación
  // aparece completa en un frame en vez de recibir artefactos, paneles y plan un instante después.
  const applyTranscript = useCallback((res: TranscriptSnapshot) => {
    setArtifacts(res.artifacts ?? []);
    setQuestions(res.questions ?? []);
    setPanels(res.panels ?? []);
    setDelegations(res.delegations ?? []);
    setHandoffs(readHandoffs(res));
    setContext(res.context ?? null);
    setUsage(res.usage ?? null);
    setContextWindow(res.context_window ?? null);
    setCompactionThresholds(res.compaction_thresholds ?? null);
    setCompacting(!!res.compacting);
    setPlan(res.plan ?? null);
    setCanResume(res.can_resume === true);
    setCanResumeSummary(res.can_resume_summary === true);
    setTokenBudget(res.token_budget ?? null);
  }, []);

  const showOptimistic = useCallback((session: string, requestId: string, content: string) => {
    setOptimistic((entries) => [
      ...entries.filter((entry) => entry.requestId !== requestId),
      { session, requestId, admitted: false, message: { role: 'user', content, ts: Date.now() } },
    ]);
  }, []);
  const admitOptimistic = useCallback((requestId: string) => {
    setOptimistic((entries) =>
      entries.map((entry) => (entry.requestId === requestId ? { ...entry, admitted: true } : entry)),
    );
  }, []);
  const dropOptimistic = useCallback((requestId: string, session?: string) => {
    setOptimistic((entries) =>
      entries.filter((entry) => entry.requestId !== requestId || (session !== undefined && entry.session !== session)),
    );
  }, []);

  const loadMessages = useCallback(
    async (id: string, silent = true) => {
      const inFlight = messageRequestsRef.current.get(id);
      if (inFlight) {
        inFlight.queuedSilent = (inFlight.queuedSilent ?? true) && silent;
        return;
      }
      const request: { queuedSilent?: boolean } = {};
      messageRequestsRef.current.set(id, request);
      const version = messagesVersionRef.current.get(id)?.version ?? 0;
      try {
        const res = await fetchTranscript(id);
        const current = messagesVersionRef.current.get(id);
        if (id === sessionIdRef.current && version === (current?.version ?? 0) && !current?.pending) {
          storeTranscript(id, res);
          setMessagesSessionId(id);
          setMessagesStale(false);
          const first = res.messages.find((message) => message.id !== undefined)?.id;
          setMessages((previous) => {
            const historical =
              first !== undefined && loadedEarlier.current
                ? previous.filter((message) => message.id !== undefined && message.id < first)
                : [];
            return reuseMessages(previous, [...historical, ...res.messages]);
          });
          if (!loadedEarlier.current) setBefore(res.before ?? null);
          transcriptRevision.current = res.revision ?? null;
          applyTranscript(res);
          void agentApi
            .agentRoomsList(id)
            .then((list) => {
              storeTranscriptRooms(id, list.rooms ?? []);
              if (id === sessionIdRef.current) setRooms(list.rooms ?? []);
            })
            .catch(() => {});
          setPending(res.pending_approvals);
          setRunning(res.running);
          setOptimistic((entries) =>
            entries.some((entry) => entry.session === id && entry.admitted)
              ? entries.filter((entry) => entry.session !== id || !entry.admitted)
              : entries,
          );
        }
      } catch (err) {
        if (id === sessionIdRef.current) {
          setMessagesStale(true);
          if (!silent) addToast({ message: errorMessage(err, 'No se pudieron cargar los mensajes'), type: 'error' });
        }
      } finally {
        messageRequestsRef.current.delete(id);
        if (request.queuedSilent !== undefined && id === sessionIdRef.current) {
          void loadMessages(id, request.queuedSilent);
        }
      }
    },
    [addToast, applyTranscript],
  );

  const reloadVisibleMessages = useCallback(() => {
    if (sessionId) void loadMessages(sessionId, false);
  }, [sessionId, loadMessages]);

  const {
    items: progress,
    cancelling: cancellingProgress,
    cancel: cancelProgress,
  } = useAgentProgress(sessionId, loadMessages, (message) => addToast({ message, type: 'error' }));

  // Layout effect: la conversación nueva (desde caché) y el anclaje al final llegan antes del primer
  // pintado, sin un frame en blanco ni uno con la vista arriba que luego salta.
  useLayoutEffect(() => {
    sessionIdRef.current = sessionId;
    atBottomRef.current = true;
    setShowJump(false);
    historyRequest.current += 1;
    loadedEarlier.current = false;
    transcriptRevision.current = null;
    lastLiveUpdate.current = 0;
    const cached = cachedTranscript(sessionId) ?? EMPTY_TRANSCRIPT;
    setEarlier(null);
    setBefore(cached.before ?? null);
    setHistoryBusy(false);
    setHistoryTarget(null);
    setArtifactShelfOpen(false);
    setCredentialsOpen(false);
    rememberSession(sessionId, remember);
    setMessages(cached.messages);
    setMessagesSessionId('');
    applyTranscript(cached);
    setPending([]);
    setRooms(cached.rooms ?? []);
    setMessagesStale(false);
    if (sessionId) void loadMessages(sessionId, false);
    else setRunning(false);
  }, [sessionId, loadMessages, applyTranscript]);

  useEffect(() => {
    if (!sessionId) return undefined;
    return onNotify((method, params) => {
      if (
        method !== 'agent.changed' ||
        !params ||
        typeof params !== 'object' ||
        !('session_id' in params) ||
        params.session_id !== sessionId
      )
        return;
      if ('revision' in params && typeof params.revision === 'number' && transcriptRevision.current !== null) {
        if (params.revision <= transcriptRevision.current) return;
        if (
          params.revision === transcriptRevision.current + 1 &&
          !messageRequestsRef.current.has(sessionId) &&
          'partial' in params &&
          isPartialMessage(params.partial)
        ) {
          transcriptRevision.current = params.revision;
          lastLiveUpdate.current = Date.now();
          const partial = params.partial;
          setMessages((previous) => [
            ...(previous[previous.length - 1]?.partial ? previous.slice(0, -1) : previous),
            partial,
          ]);
          setRunning(true);
          return;
        }
      }
      lastLiveUpdate.current = 0;
      void loadMessages(sessionId);
    });
  }, [sessionId, loadMessages]);

  const handoffPending = messages.some(
    ({ handoff }) =>
      handoff?.status === 'pending' ||
      handoff?.status === 'delivering' ||
      handoff?.status === 'needs_input' ||
      handoff?.status === 'to_verify',
  );
  const trackingDelegations = hasActiveDelegations(delegations, handoffs);
  useEffect(() => {
    const active = Boolean(sessionId) && (running || pending.length > 0 || trackingDelegations || handoffPending);
    if (active && timerRef.current == null) {
      timerRef.current = window.setInterval(() => {
        if (Date.now() - lastLiveUpdate.current >= POLL_MS) void loadMessages(sessionId);
      }, POLL_MS);
    }
    if (!active && timerRef.current != null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    return () => {
      if (timerRef.current != null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [sessionId, running, pending.length, trackingDelegations, handoffPending, loadMessages]);

  useLayoutEffect(() => {
    if (atBottomRef.current && !earlier) listRef.current?.scrollTo?.({ top: listRef.current.scrollHeight });
  }, [sessionId, messages.length, messages[messages.length - 1]?.content, pending.length, attentionKey, artifactKey, earlier]);

  useFollowBottom(listRef, atBottomRef);

  const onListScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    atBottomRef.current = near;
    setShowJump(!near);
  };

  const jumpToEnd = () => {
    if (earlier) setEarlier(null);
    atBottomRef.current = true;
    setShowJump(false);
    listRef.current?.scrollTo?.({
      top: listRef.current.scrollHeight,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  };

  useLayoutEffect(() => {
    const list = listRef.current;
    if (historyTarget !== null) {
      const row = list?.querySelector<HTMLElement>(`[data-entry-ids~="${historyTarget}"]`);
      row?.scrollIntoView?.({ block: 'center' });
      revealTurn(row);
      setHistoryTarget(null);
    }
    const anchor = prependAnchor.current;
    if (list && anchor?.node.isConnected) list.scrollTop += anchor.node.getBoundingClientRect().top - anchor.top;
    prependAnchor.current = null;
  }, [turns, historyTarget]);

  const visitHistory = async (target?: number) => {
    const cursor = target ?? (earlier ? earlier.before : before);
    if (historyBusy || cursor === null || !sessionId) return;
    atBottomRef.current = false;
    if (target !== undefined && (earlier?.messages ?? messages).some((message) => message.id === target)) {
      setHistoryTarget(target);
      return;
    }
    const request = ++historyRequest.current;
    setHistoryBusy(true);
    try {
      const page = await (target === undefined
        ? agentApi.agentMessagesBefore(sessionId, cursor)
        : agentApi.agentMessagesAround(sessionId, target));
      if (request !== historyRequest.current || sessionId !== sessionIdRef.current) return;
      if (target !== undefined) {
        if (!page.messages.some((message) => message.id === target))
          throw new Error('El mensaje ya no está disponible');
        setEarlier(page);
        setHistoryTarget(target);
        setShowJump(true);
      } else {
        const list = listRef.current;
        if (list) {
          const top = list.getBoundingClientRect().top;
          const node = Array.from(list.querySelectorAll<HTMLElement>('[data-entry-ids]')).find(
            (row) => row.getBoundingClientRect().bottom > top,
          );
          if (node) prependAnchor.current = { node, top: node.getBoundingClientRect().top };
        }
        if (earlier) setEarlier({ messages: [...page.messages, ...earlier.messages], before: page.before });
        else {
          loadedEarlier.current = true;
          setMessages((current) => {
            const ids = new Set(current.map((message) => message.id));
            return [...page.messages.filter((message) => !ids.has(message.id)), ...current];
          });
          setBefore(page.before);
        }
      }
    } catch (error) {
      if (request === historyRequest.current)
        addToast({ message: errorMessage(error, 'No se pudo cargar el historial'), type: 'error' });
    } finally {
      if (request === historyRequest.current) setHistoryBusy(false);
    }
  };

  const jumpToOrigin = async (kind: 'artifact' | 'task' | 'decision', ref: string) => {
    try {
      const { id } = await agentApi.agentMessageOrigin(sessionId, kind, ref);
      if (sessionId !== sessionIdRef.current) return;
      if (id !== null) await visitHistory(id);
      else if (kind === 'artifact') {
        const card = document.getElementById(`agent-artifact-${ref}`);
        if (card) card.scrollIntoView({ block: 'nearest' });
        else addToast({ message: 'No se encontró el turno de este entregable', type: 'warning' });
      }
    } catch (error) {
      if (sessionId === sessionIdRef.current)
        addToast({ message: errorMessage(error, 'No se pudo abrir el origen'), type: 'error' });
    }
  };

  useEffect(function visitPendingOrigin() {
    if (pendingTaskOrigin?.session !== sessionId || loadingMessages) return;
    setPendingTaskOrigin(null);
    if (pendingTaskOrigin.kind === 'message') void visitHistory(pendingTaskOrigin.id);
    else void jumpToOrigin(pendingTaskOrigin.kind, pendingTaskOrigin.id);
  }, [pendingTaskOrigin, sessionId, loadingMessages, jumpToOrigin, visitHistory]);

  const hasArtifacts = artifacts.some((artifact) => artifact.files.length > 0);
  return {
    messages,
    earlier,
    before,
    historyBusy,
    historySearchOpen,
    setHistorySearchOpen,
    credentialsOpen,
    setCredentialsOpen,
    artifactShelfOpen,
    setArtifactShelfOpen,
    setPendingTaskOrigin,
    messagesSessionId,
    transcriptView,
    setTranscriptView,
    artifacts,
    questions,
    setPanels,
    context,
    usage,
    contextWindow,
    compactionThresholds,
    compacting,
    pending,
    running,
    setRunning,
    delegations,
    handoffs,
    rooms,
    plan: visiblePlan(plan, messages),
    canResume,
    canResumeSummary,
    tokenBudget,
    messagesStale,
    messagesVersionRef,
    sessionIdRef,
    changingSession,
    loadingMessages,
    historyTarget,
    listRef,
    atBottomRef,
    showJump,
    announcement,
    turns,
    turnArtifacts,
    turnPanels,
    questionTurn,
    compactTranscript,
    attention,
    loadMessages,
    reloadVisibleMessages,
    progress,
    cancellingProgress,
    cancelProgress,
    onListScroll,
    jumpToEnd,
    visitHistory,
    jumpToOrigin,
    hasArtifacts,
    showOptimistic,
    admitOptimistic,
    dropOptimistic,
  };
}
