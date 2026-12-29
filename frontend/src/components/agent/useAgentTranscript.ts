import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  type AgentMessagePage,
  type CompactionThresholds,
  type TokenBudget,
  agentApi,
  type AgentContext,
  type AgentDelegation,
  type AgentRoom,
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
import { accumulatePartial, replayLiveMessages, replacePartial, reuseMessages, transcriptChange, type LiveMessages } from './agentMessageSnapshot';
import { transcriptHasPendingHandoff, useTranscriptPolling } from './useTranscriptPolling';
import { useOptimisticMessages } from './useOptimisticMessages';
import { useAgentProgress } from './useAgentProgress';
import { useFollowBottom } from './useFollowBottom';
import {
  beginTranscriptRead,
  cachedTranscript,
  fetchTranscript,
  loadTranscriptRooms,
  storeTranscript,
  transcriptDetails,
  type TranscriptSnapshot,
} from './transcriptCache';

const EMPTY_TRANSCRIPT: TranscriptSnapshot = { messages: [], running: false, pending_approvals: [] };
type MessageRequest = ReturnType<typeof beginTranscriptRead> & { queuedSilent?: boolean; live?: LiveMessages };
export const SESSION_KEY = 'antares-agent-session';
const VIEW_KEY = 'antares-agent-transcript-view';
const parseView = (raw: string): TranscriptView => (raw === 'verbose' ? raw : 'normal');
const hasActiveDelegations = (delegations: AgentDelegation[], handoffs: AgentHandoff[]) =>
  delegations.length > 0 || handoffs.some(({ status }) => status === 'pending' || status === 'working');

function rememberSession(sessionId: string, remember: boolean | undefined) {
  if (sessionId && remember !== false) localStorage.setItem(SESSION_KEY, sessionId);
}

function shouldLoadMessages(optimisticCount: number, changing: boolean, missing: boolean, stale: boolean) {
  return !optimisticCount && (changing || (missing && !stale));
}

function firstVisibleMessage(list: HTMLElement | null) {
  if (!list) return null;
  const top = list.getBoundingClientRect().top;
  return Array.from(list.querySelectorAll<HTMLElement>('[data-entry-ids]')).find(
    (row) => row.getBoundingClientRect().bottom > top,
  );
}

function pendingPanelReplies(panels: AgentPanel[], placed: ReturnType<typeof placePanels>, viewingHistory: boolean) {
  const pending = panels.filter((panel) => panel.delivery_pending);
  const unplaced = viewingHistory ? [] : pending.filter((panel) =>
    !Array.from(placed.values()).some((items) => items.includes(panel)));
  return { pendingPanel: pending[0], unplacedPanelReplies: unplaced };
}

function requiresUserInput(questions: AgentQuestion[], openPanel: AgentPanel | undefined, pendingPanel: AgentPanel | undefined) {
  return questions.length > 0 || openPanel !== undefined || pendingPanel !== undefined;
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
  const { messages, optimisticHere, showOptimistic, admitOptimistic, dropOptimistic, clearAdmitted } =
    useOptimisticMessages(sessionId, storedMessages);
  const [earlier, setEarlier] = useState<AgentMessagePage | null>(null);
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
  const [compactionThresholds, setCompactionThresholds] = useState<CompactionThresholds | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [pending, setPending] = useState<AgentApproval[]>([]);
  const [running, setRunning] = useState(false);
  const [delegations, setDelegations] = useState<AgentDelegation[]>([]);
  const [handoffs, setHandoffs] = useState<AgentHandoff[]>([]);
  const [rooms, setRooms] = useState<AgentRoom[]>([]);
  const [canResume, setCanResume] = useState(false);
  const [canResumeSummary, setCanResumeSummary] = useState(false);
  const [tokenBudget, setTokenBudget] = useState<TokenBudget | null>(null);
  const [messagesStale, setMessagesStale] = useState(false);

  const messageRequestsRef = useRef(new Map<string, MessageRequest>());
  const messagesVersionRef = useRef(new Map<string, { version: number; pending: number }>());
  const sessionIdRef = useRef('');
  const changingSession = sessionId !== sessionIdRef.current;
  const loadingMessages = !!sessionId && shouldLoadMessages(optimisticHere.length, changingSession, messagesSessionId !== sessionId, messagesStale);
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
            (!artifact.living_snapshot && !panels.some((panel) => panel.type === 'page' && panel.props.artifact_id === artifact.id)),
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
  const { pendingPanel, unplacedPanelReplies } = pendingPanelReplies(panels, turnPanels, Boolean(earlier));
  const awaitingResponse = requiresUserInput(questions, openPanel, pendingPanel);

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
    openPanel: pendingPanel ?? openPanel,
  });

  const applyTranscript = useCallback((res: TranscriptSnapshot) => {
    const details = transcriptDetails(res);
    setArtifacts(details.artifacts);
    setQuestions(details.questions);
    setPanels(details.panels);
    setDelegations(details.delegations);
    setHandoffs(details.handoffs);
    setContext(details.context);
    setUsage(details.usage);
    setContextWindow(details.contextWindow);
    setCompactionThresholds(details.compactionThresholds);
    setCompacting(details.compacting);
    setCanResume(details.canResume);
    setCanResumeSummary(details.canResumeSummary);
    setTokenBudget(details.tokenBudget);
  }, []);

  const loadMessages = useCallback(
    async (id: string, silent = true) => {
      const inFlight = messageRequestsRef.current.get(id);
      if (inFlight?.isCurrent()) {
        inFlight.queuedSilent = (inFlight.queuedSilent ?? true) && silent;
        return;
      }
      const request: MessageRequest = beginTranscriptRead(id);
      messageRequestsRef.current.set(id, request);
      const version = messagesVersionRef.current.get(id)?.version ?? 0;
      try {
        const res = await fetchTranscript(id);
        if (!request.isCurrent()) return;
        const current = messagesVersionRef.current.get(id);
        if (id === sessionIdRef.current && version === (current?.version ?? 0) && !current?.pending) {
          const { replay, refresh } = replayLiveMessages(request.live, res.revision);
          if (refresh) request.queuedSilent ??= true;
          if (!replay && !refresh) storeTranscript(id, res);
          setMessagesSessionId(id);
          setMessagesStale(false);
          const first = res.messages.find((message) => message.id !== undefined)?.id;
          setMessages((previous) => {
            const historical =
              first !== undefined && loadedEarlier.current
                ? previous.filter((message) => message.id !== undefined && message.id < first)
                : [];
            const latest = replay ? replacePartial(res.messages, replay.message) : res.messages;
            return reuseMessages(previous, [...historical, ...latest]);
          });
          if (!loadedEarlier.current) setBefore(res.before ?? null);
          transcriptRevision.current = replay?.revision ?? res.revision ?? null;
          if (replay) lastLiveUpdate.current = Date.now();
          applyTranscript(res);
          loadTranscriptRooms(id, (rooms) => {
            if (id === sessionIdRef.current) setRooms(rooms);
          });
          setPending(res.pending_approvals);
          setRunning(Boolean(replay) || res.running);
          clearAdmitted(id, res.messages, Boolean(replay) || res.running);
        }
      } catch (err) {
        if (request.isCurrent() && id === sessionIdRef.current) {
          setMessagesStale(true);
          if (!silent) addToast({ message: errorMessage(err, 'No se pudieron cargar los mensajes'), type: 'error' });
        }
      } finally {
        if (messageRequestsRef.current.get(id) === request) messageRequestsRef.current.delete(id);
        if (request.finish() && request.queuedSilent !== undefined && id === sessionIdRef.current) {
          void loadMessages(id, request.queuedSilent);
        }
      }
    },
    [addToast, applyTranscript, clearAdmitted],
  );

  const reloadVisibleMessages = useCallback(() => {
    if (sessionId) void loadMessages(sessionId, false);
  }, [sessionId, loadMessages]);

  const {
    items: progress,
    cancelling: cancellingProgress,
    cancel: cancelProgress,
  } = useAgentProgress(sessionId, loadMessages, (message) => addToast({ message, type: 'error' }));

  useLayoutEffect(function restoreConversation() {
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
      const change = transcriptChange(method, params, sessionId);
      if (!change) return;
      const { revision, partial } = change;
      if (revision !== undefined) {
        const applied = transcriptRevision.current;
        if (applied !== null && revision <= applied) return;
        if (partial) {
          const retained = accumulatePartial(messageRequestsRef.current.get(sessionId), revision, partial);
          if (applied !== null && revision === applied + 1 && !messagesVersionRef.current.get(sessionId)?.pending) {
            transcriptRevision.current = revision;
            lastLiveUpdate.current = Date.now();
            setMessages((previous) => replacePartial(previous, partial));
            setRunning(true);
            return;
          }
          if (retained) return;
        }
      }
      lastLiveUpdate.current = 0;
      void loadMessages(sessionId);
    });
  }, [sessionId, loadMessages]);

  const handoffPending = transcriptHasPendingHandoff(messages);
  const trackingDelegations = hasActiveDelegations(delegations, handoffs);
  useTranscriptPolling(sessionId, running || awaitingResponse, pending.length, trackingDelegations, handoffPending, lastLiveUpdate, loadMessages);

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

  useLayoutEffect(function positionHistory() {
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
    if (historyBusy || cursor === null || !sessionId) return true;
    if (target !== undefined) atBottomRef.current = false;
    if (target !== undefined && (earlier?.messages ?? messages).some((message) => message.id === target)) {
      setHistoryTarget(target);
      return true;
    }
    const request = ++historyRequest.current;
    setHistoryBusy(true);
    try {
      const page = await (target === undefined
        ? agentApi.agentMessagesBefore(sessionId, cursor)
        : agentApi.agentMessagesAround(sessionId, target));
      if (request !== historyRequest.current || sessionId !== sessionIdRef.current) return true;
      if (target !== undefined) {
        if (!page.messages.some((message) => message.id === target))
          throw new Error('El mensaje ya no está disponible');
        setEarlier(page);
        setHistoryTarget(target);
        setShowJump(true);
      } else {
        const node = firstVisibleMessage(listRef.current);
        if (node) prependAnchor.current = { node, top: node.getBoundingClientRect().top };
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
      return true;
    } catch (error) {
      if (request === historyRequest.current)
        addToast({ message: errorMessage(error, 'No se pudo cargar el historial'), type: 'error' });
      return false;
    } finally {
      if (request === historyRequest.current) setHistoryBusy(false);
    }
  };

  const jumpToOrigin = async (kind: Parameters<typeof agentApi.agentMessageOrigin>[1], ref: string) => {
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

  const deliverables = artifacts.filter(artifact => artifact.kind !== 'page' ||
    !panels.some(panel => panel.type === 'page' && panel.props.living_ui && panel.props.artifact_id === artifact.id));
  const hasArtifacts = deliverables.some((artifact) => artifact.files.length > 0);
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
    artifacts: deliverables,
    questions,
    setPanels,
    context,
    usage,
    contextWindow,
    compactionThresholds,
    compacting,
    pending,
    awaitingResponse,
    running,
    setRunning,
    delegations,
    handoffs,
    rooms,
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
    unplacedPanelReplies,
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
