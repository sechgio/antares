import { useEffect, useRef, useState } from 'react';
import { agentApi, type AgentAttachment, type AgentProfile, type AgentSession } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import { useLocalStorageState } from '../../hooks/useLocalStorageState';
import { useConversationDrafts } from './useConversationDrafts';
import { QUEUE_KEY, readQueuedMessages } from './agentMessageQueueStorage';
import type { useAgentTranscript } from './useAgentTranscript';

export const ATTACHMENT_ONLY_LABEL = 'Mensaje con adjuntos';
const PAUSED_QUEUES_KEY = 'antares-agent-paused-message-queues';

type SendIntent = Readonly<{
  session: string;
  text: string;
  requestId: string;
  attachments: readonly string[];
  correction: boolean;
  delivery?: 'steer';
  skillId?: string;
}>;

type SendReceipt = { intent: SendIntent } & (
  | { phase: 'sending' | 'received' }
  | { phase: 'unconfirmed'; reason: string }
);

function newRequestId(): string {
  return crypto.randomUUID();
}
export function useAgentMessageQueue({
  sessionId,
  drafts,
  newSession,
  refreshSessions,
  addToast,
  modelBusy,
  selectingWorkspace,
  transcript,
}: {
  sessionId: string;
  drafts: ReturnType<typeof useConversationDrafts>;
  newSession: (profile?: AgentProfile, adoptDraft?: boolean) => Promise<string | null>;
  refreshSessions: () => Promise<AgentSession[] | null>;
  addToast: ReturnType<typeof useToast>['addToast'];
  modelBusy: boolean;
  selectingWorkspace: boolean;
  transcript: Pick<
    ReturnType<typeof useAgentTranscript>,
    | 'messagesVersionRef'
    | 'sessionIdRef'
    | 'setRunning'
    | 'loadMessages'
    | 'running'
    | 'pending'
    | 'atBottomRef'
    | 'loadingMessages'
    | 'messagesStale'
    | 'showOptimistic'
    | 'admitOptimistic'
    | 'dropOptimistic'
  >;
}) {
  const {
    messagesVersionRef,
    sessionIdRef,
    setRunning,
    loadMessages,
    running,
    pending,
    atBottomRef,
    loadingMessages,
    messagesStale,
    showOptimistic,
    admitOptimistic,
    dropOptimistic,
  } = transcript;
  const [sending, setSending] = useState(false);
  const sendInFlightRef = useRef(false);
  const initialAttachmentsInFlight = useRef(0);
  const [attachingInitialDraft, setAttachingInitialDraft] = useState(false);

  const { text: draft, attachments, skill: activeSkill } = drafts.current;

  const canSendDraft = Boolean(draft.trim() || attachments.length) && (Boolean(sessionId) || !attachingInitialDraft);
  const canAttach = Boolean(sessionId) || !sending;

  const [queued, setQueued] = useState(readQueuedMessages);
  const [pausedQueues, setPausedQueues] = useLocalStorageState<string[]>(PAUSED_QUEUES_KEY, {
    fallback: [],
    parse: (raw) => {
      const value: unknown = JSON.parse(raw);
      return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
    },
    serialize: JSON.stringify,
  });
  const [queueEdit, setQueueEdit] = useState<{ session: string; id: string; text: string } | null>(null);
  const queuePaused = pausedQueues.includes(sessionId) || queueEdit?.session === sessionId;
  const [sendReceipts, setSendReceipts] = useState<SendReceipt[]>([]);
  const requestsInFlightRef = useRef(new Set<string>());
  const admissions = useRef(new Map<string, ReturnType<typeof agentApi.agentMessageSend>>());
  const restoredDrafts = useRef(new Map<string, { requestId: string; version: number }>());
  const correctionInFlightRef = useRef(false);
  const [sendingCorrection, setSendingCorrection] = useState(false);
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queued));
  }, [queued]);

  const receiptsForSession = sendReceipts.filter((receipt) => receipt.intent.session === sessionId);
  const sendingRequestIds = new Set(
    receiptsForSession.filter((receipt) => receipt.phase === 'sending').map((receipt) => receipt.intent.requestId),
  );
  const queuedForSession = queued
    .filter((item) => item.session === sessionId)
    .filter((item) => !sendingRequestIds.has(item.requestId));
  const latestReceipt = receiptsForSession[receiptsForSession.length - 1];
  const visibleReceipts = receiptsForSession.filter(
    (receipt) => receipt.phase !== 'received' || receipt === latestReceipt,
  );
  const receiptsQuiet = visibleReceipts.every(
    (receipt) => receipt.phase === 'received' || (receipt.phase === 'sending' && !receipt.intent.correction),
  );
  const admitting = receiptsForSession.some(
    (receipt) => receipt.phase === 'sending' && !receipt.intent.correction && !receipt.intent.delivery,
  );

  const recordReceipt = (receipt: SendReceipt) => {
    setSendReceipts((previous) => {
      const matches = (item: SendReceipt) =>
        item.intent.session === receipt.intent.session && item.intent.requestId === receipt.intent.requestId;
      const retained = receipt.phase === 'sending' ? previous.filter((item) => !matches(item)) : previous;
      const next = retained.some(matches)
        ? retained.map((item) => (matches(item) ? receipt : item))
        : [...retained, receipt];
      const latestReceived = [...next]
        .reverse()
        .find((item) => item.intent.session === receipt.intent.session && item.phase === 'received');
      return next.filter(
        (item) =>
          item.intent.session !== receipt.intent.session || item.phase !== 'received' || item === latestReceived,
      );
    });
  };

  const admitMessage = ({ session: id, text, requestId, attachments, correction, skillId, delivery }: SendIntent) => {
    const files = [...attachments];
    const admit = () =>
      delivery
        ? agentApi.agentMessageSend(id, text, requestId, files, correction, skillId, delivery)
        : correction
          ? agentApi.agentMessageSend(id, text, requestId, files, true)
          : skillId
            ? agentApi.agentMessageSend(id, text, requestId, files, false, skillId)
            : agentApi.agentMessageSend(id, text, requestId, files);
    const previous = delivery ? admissions.current.get(id) : undefined;
    const admission = previous ? previous.then(admit, admit) : admit();
    if (!correction) admissions.current.set(id, admission);
    return admission.finally(() => {
      if (admissions.current.get(id) === admission) admissions.current.delete(id);
    });
  };

  const sendToSession = async (input: SendIntent): Promise<boolean> => {
    const intent = { ...input, attachments: [...input.attachments] };
    const { session: id, requestId, attachments: attachmentIds, correction, delivery, skillId } = intent;
    const key = JSON.stringify([id, requestId]);
    if (requestsInFlightRef.current.has(key) || (correction && correctionInFlightRef.current)) return false;
    requestsInFlightRef.current.add(key);
    if (correction) {
      correctionInFlightRef.current = true;
      setSendingCorrection(true);
    }
    recordReceipt({ intent, phase: 'sending' });
    if (!correction) showOptimistic(id, requestId, intent.text);
    setQueued((previous) =>
      previous.some((item) => item.session === id && item.requestId === requestId)
        ? previous
        : [...previous, { ...intent, attachments: [...attachmentIds], failed: true }],
    );
    const state = messagesVersionRef.current.get(id) ?? { version: 0, pending: 0 };
    messagesVersionRef.current.set(id, state);
    state.version += 1;
    state.pending += 1;
    if (!correction && !delivery && (id === sessionIdRef.current || !sessionIdRef.current)) setRunning(true);
    try {
      const res = await admitMessage(intent).finally(() => {
        state.pending -= 1;
      });
      if (res.accepted !== true)
        throw new Error(correction ? 'No se pudo registrar la indicación' : 'No se pudo registrar el mensaje');
      recordReceipt({ intent, phase: 'received' });
      setQueued((previous) => previous.filter((item) => item.session !== id || item.requestId !== requestId));
      const restored = restoredDrafts.current.get(id);
      const clearRestored = restored?.requestId === requestId && restored.version === drafts.version(id);
      if (restored?.requestId === requestId) restoredDrafts.current.delete(id);
      drafts.update(id, (current) => ({
        attachments: current.attachments.filter((file) => !attachmentIds.includes(file.id)),
        skill: skillId && current.skill?.id === skillId ? null : current.skill,
        text: clearRestored ? '' : current.text,
      }));
      for (const file of res.files?.rejected ?? []) {
        addToast({ message: `No se autorizó ${file.path}: ${file.reason}`, type: 'warning' });
      }
      for (const mention of res.mentions?.unknown ?? []) {
        addToast({
          message: `@${mention} no corresponde a ningún agente guardado ni módulo de Antares`,
          type: 'warning',
        });
      }
      for (const mention of res.mentions?.ambiguous ?? []) {
        addToast({ message: `@${mention.mention} es ambiguo; escribe el nombre completo del módulo`, type: 'warning' });
      }
      state.version += 1;
      admitOptimistic(requestId);
      void refreshSessions();
      await loadMessages(id);
      return true;
    } catch (err) {
      const reason = errorMessage(err, 'No se pudo enviar el mensaje');
      recordReceipt({ intent, phase: 'unconfirmed', reason });
      dropOptimistic(requestId);
      if (id === sessionIdRef.current) {
        if (!correction && !delivery) setRunning(false);
        addToast({ message: reason, type: 'error' });
      }
      return false;
    } finally {
      requestsInFlightRef.current.delete(key);
      if (correction) {
        correctionInFlightRef.current = false;
        setSendingCorrection(false);
      }
    }
  };

  const sendBlocked = (steer: boolean, correction: boolean) =>
    (!sessionId && initialAttachmentsInFlight.current > 0) ||
    (!steer && sendInFlightRef.current) ||
    modelBusy ||
    stopping ||
    selectingWorkspace ||
    (correction && correctionInFlightRef.current);

  const send = async (correction = false, suggestion?: string, defer = false) => {
    const steer = !correction && !defer && Boolean(sessionId) && (running || pending.length > 0);
    const delivery = steer ? 'steer' : undefined;
    const skill = suggestion === undefined ? activeSkill : null;
    const content = suggestion ?? (draft.trim() || (skill ? `/${skill.name}` : ''));
    const attachmentIds = suggestion === undefined ? attachments.map((a) => a.id) : [];
    if ((!content && !attachmentIds.length) || sendBlocked(steer, correction)) return;
    if (skill && (correction || running || pending.length > 0)) {
      addToast({ message: 'Espera a que termine el turno en curso para invocar una skill', type: 'warning' });
      return;
    }
    const version = drafts.version(sessionId);
    const firstRequestId = sessionId || defer ? undefined : newRequestId();
    if (firstRequestId) showOptimistic('', firstRequestId, content);
    if (!steer) {
      sendInFlightRef.current = true;
      setSending(true);
    }
    try {
      const id = sessionId || (await newSession(undefined, suggestion === undefined));
      if (!id) return;
      if (suggestion === undefined && version === drafts.version(id))
        drafts.update(id, (current) => ({
          text: current.text.trim() === content ? '' : current.text,
          ...(steer ? { attachments: current.attachments.filter((file) => !attachmentIds.includes(file.id)) } : {}),
        }));
      atBottomRef.current = true;
      const failed = sendReceipts.find(
        (receipt) =>
          receipt.phase === 'unconfirmed' &&
          receipt.intent.session === id &&
          receipt.intent.text === content &&
          receipt.intent.correction === correction &&
          receipt.intent.delivery === delivery &&
          JSON.stringify(receipt.intent.attachments) === JSON.stringify(attachmentIds) &&
          receipt.intent.skillId === skill?.id,
      );
      const requestId = failed?.intent.requestId ?? firstRequestId ?? newRequestId();
      if (defer && !failed) {
        setQueued((q) => [...q, { session: id, text: content, requestId, attachments: attachmentIds }]);
        drafts.update(id, (current) => ({
          attachments: current.attachments.filter((file) => !attachmentIds.includes(file.id)),
        }));
        return;
      }
      const ok = await sendToSession({
        session: id,
        text: content,
        requestId,
        attachments: attachmentIds,
        correction,
        delivery,
        ...(skill ? { skillId: skill.id } : {}),
      });
      if (!ok && !steer && suggestion === undefined && version === drafts.version(id)) {
        drafts.update(id, (current) => {
          if (current.text.trim()) return {};
          restoredDrafts.current.set(id, { requestId, version });
          return { text: content };
        });
      }
    } finally {
      if (firstRequestId) dropOptimistic(firstRequestId, '');
      if (!steer) {
        sendInFlightRef.current = false;
        setSending(false);
      }
    }
  };

  const deferSend = () => send(false, undefined, true);

  const retrySend = async (intent: SendIntent) => {
    if (sendInFlightRef.current || modelBusy || stopping || (intent.correction && correctionInFlightRef.current))
      return;
    sendInFlightRef.current = true;
    setSending(true);
    try {
      const ok = await sendToSession(intent);
      if (ok)
        setQueued((q) => q.filter((item) => item.session !== intent.session || item.requestId !== intent.requestId));
    } finally {
      sendInFlightRef.current = false;
      setSending(false);
    }
  };

  useEffect(() => {
    if (
      !sessionId ||
      loadingMessages ||
      running ||
      stopping ||
      modelBusy ||
      messagesStale ||
      pending.length > 0 ||
      queuePaused
    )
      return;
    const next = queued.find((i) => i.session === sessionId && !i.failed);
    if (!next) return;
    const sending = { ...next, failed: true };
    setQueued((q) => q.map((i) => (i === next ? sending : i)));
    void (async () => {
      const ok = await sendToSession({
        session: sessionId,
        text: next.text,
        requestId: next.requestId,
        attachments: next.attachments ?? [],
        correction: next.correction === true,
      });
      if (ok) setQueued((q) => q.filter((i) => i !== sending));
    })();
  }, [sessionId, loadingMessages, running, stopping, modelBusy, messagesStale, pending.length, queued, queuePaused]);

  const updateQueuedText = () => {
    if (!queueEdit?.text.trim()) return;
    setQueued((items) =>
      items.map((item) =>
        item.session === queueEdit.session && item.requestId === queueEdit.id && !item.failed
          ? { ...item, text: queueEdit.text.trim() }
          : item,
      ),
    );
    setQueueEdit(null);
  };

  const moveQueued = (item: (typeof queued)[number], neighbor: (typeof queued)[number] | undefined) => {
    if (!neighbor || item.failed || neighbor.failed) return;
    setQueued((items) => {
      const from = items.indexOf(item);
      const to = items.indexOf(neighbor);
      if (from < 0 || to < 0) return items;
      const next = [...items];
      [next[from], next[to]] = [neighbor, item];
      return next;
    });
  };

  const replaceQueuedFiles = async (item: (typeof queued)[number]) => {
    try {
      const result = await agentApi.agentAttach('files');
      if (!result.attachments.length) return;
      const ids = result.attachments.map((file) => file.id);
      setQueued((items) =>
        items.map((entry) => (entry === item ? { ...entry, attachments: ids, needsFiles: false } : entry)),
      );
    } catch (error) {
      addToast({ message: errorMessage(error, 'No se pudieron adjuntar los archivos de nuevo'), type: 'error' });
    }
  };

  const sendCorrection = async (item: (typeof queued)[number]) => {
    if (correctionInFlightRef.current || item.failed) return;
    const correcting = { ...item, correction: true, failed: true };
    setQueued((q) => q.map((i) => (i === item ? correcting : i)));
    const ok = await sendToSession({
      session: item.session,
      text: item.text,
      requestId: item.requestId,
      attachments: item.attachments ?? [],
      correction: true,
    });
    if (ok) setQueued((q) => q.filter((i) => i !== correcting));
  };

  const attachToDraft = async (load: () => Promise<(AgentAttachment & { preview?: string })[]>) => {
    if (!sessionId) {
      if (sendInFlightRef.current) return;
      initialAttachmentsInFlight.current += 1;
      setAttachingInitialDraft(true);
    }
    try {
      const added = await load();
      if (added.length)
        drafts.update(sessionId, (current) => ({ attachments: [...current.attachments, ...added] }), true);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo adjuntar'), type: 'error' });
    } finally {
      if (!sessionId) {
        initialAttachmentsInFlight.current -= 1;
        if (!initialAttachmentsInFlight.current) setAttachingInitialDraft(false);
      }
    }
  };

  const attachFiles = async (files: File[]) => {
    if (!files.length) return;
    await attachToDraft(async () => {
      const withPath = files.map((file) => ({ file, path: window.electronAPI?.getPathForFile?.(file) || '' }));
      const pasted = withPath.filter((item) => !item.path).map((item) => item.file);
      const data = await Promise.all(
        pasted.map(
          (file) =>
            new Promise<{ name: string; data: string }>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () =>
                resolve({ name: file.name || 'captura.png', data: String(reader.result).split(',')[1] ?? '' });
              reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(file);
            }),
        ),
      );
      const ordered = [...withPath.filter((item) => item.path).map((item) => item.file), ...pasted];
      const res = await agentApi.agentAttach('files', {
        paths: withPath.filter((item) => item.path).map((item) => item.path),
        data,
      });
      return res.attachments.map((item, index) =>
        ordered[index]?.type.startsWith('image/') ? { ...item, preview: URL.createObjectURL(ordered[index]) } : item,
      );
    });
  };

  const cancelTurn = async () => {
    if (!sessionId) return;
    setStopping(true);
    setQueued((q) => q.map((item) => (item.session === sessionId ? { ...item, failed: true } : item)));
    try {
      await admissions.current.get(sessionId)?.catch(() => {});
      await agentApi.agentTurnCancel(sessionId);
      await loadMessages(sessionId);
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo detener el turno'), type: 'error' });
    } finally {
      setStopping(false);
    }
  };
  return {
    sending,
    sendInFlightRef,
    canSendDraft,
    canAttach,
    queued,
    setQueued,
    pausedQueues,
    setPausedQueues,
    queueEdit,
    setQueueEdit,
    queuePaused,
    sendReceipts,
    restoredDrafts,
    sendingCorrection,
    stopping,
    queuedForSession,
    visibleReceipts,
    receiptsQuiet,
    admitting,
    sendToSession,
    send,
    deferSend,
    retrySend,
    updateQueuedText,
    moveQueued,
    replaceQueuedFiles,
    sendCorrection,
    attachToDraft,
    attachFiles,
    cancelTurn,
  };
}
