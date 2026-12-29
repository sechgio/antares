import { useEffect, useRef, useState } from 'react';
import type { AgentApproval, AgentMessage, AgentPanel, AgentQuestion } from '../../api/agentApi';
import { conversationWorkLabel } from './statusPhrase';

type ConversationAttention = { key: string; text: string } & (
  | { kind: 'stale' }
  | { kind: 'working'; turnKey: string }
  | { kind: 'item'; target: string; action: string }
);

function isStreaming(messages: AgentMessage[], compact: boolean) {
  return !compact && messages.some((message) => message.partial);
}

function panelAttention(panel: AgentPanel | undefined): ConversationAttention | null {
  if (!panel) return null;
  return {
    kind: 'item',
    key: `panel:${panel.id}`,
    text: panel.delivery_pending ? 'La respuesta del panel está pendiente de entrega.' : 'El agente espera tu respuesta en el panel.',
    target: `agent-panel-${panel.id}`,
    action: panel.delivery_pending ? 'Ver respuesta' : 'Responder',
  };
}

function workingAttention(sessionId: string, messages: AgentMessage[], compactTranscript: boolean): ConversationAttention | null {
  const turnStart = messages.map((message) => message.role).lastIndexOf('user') + 1;
  const turnCalls = messages.slice(turnStart).flatMap((message) => message.tool_calls ?? []);
  const request = messages[turnStart - 1];
  const activeCall = [...turnCalls].reverse().find((call) =>
    call.status === 'running' && !['task_plan', 'task_reflect', 'status_set'].includes(call.name));
  if (!activeCall && isStreaming(messages, compactTranscript)) return null;
  return {
    kind: 'working',
    turnKey: `${sessionId}:${request?.id ?? request?.ts ?? turnStart}`,
    key: `working:${activeCall?.id ?? 'turn'}`,
    text: conversationWorkLabel(messages, turnStart, turnCalls, activeCall, compactTranscript),
  };
}

export function useConversationAttention({
  sessionId,
  changingSession,
  messagesStale,
  pending,
  questions,
  running,
  messages,
  compactTranscript,
  openPanel,
}: {
  sessionId: string;
  changingSession: boolean;
  messagesStale: boolean;
  pending: AgentApproval[];
  questions: AgentQuestion[];
  running: boolean;
  messages: AgentMessage[];
  compactTranscript: boolean;
  openPanel: AgentPanel | undefined;
}) {
  const announcedRef = useRef(new Set<string>());
  const [announcement, setAnnouncement] = useState<{ key: string; text: string } | null>(null);
  const attention: ConversationAttention | null = changingSession
    ? null
    : messagesStale
      ? {
          kind: 'stale',
          key: 'stale',
          text: 'No se pudo actualizar la conversación. El estado mostrado puede estar desactualizado.',
        }
      : pending[0]
        ? null
        : questions[0]
          ? {
              kind: 'item',
              key: `question:${questions[0].id}`,
              text: 'El agente necesita tu respuesta para continuar.',
              target: `agent-question-${questions[0].id}`,
              action: 'Responder',
            }
          : running
            ? workingAttention(sessionId, messages, compactTranscript)
            : panelAttention(openPanel);
  const attentionKey = attention ? `${sessionId}:${attention.key}` : '';
  const attentionText = attention?.text ?? '';
  const persistentAttention = attention?.kind === 'item';
  useEffect(() => {
    if (!attentionKey || (persistentAttention && announcedRef.current.has(attentionKey))) {
      setAnnouncement(null);
      return;
    }
    if (persistentAttention) announcedRef.current.add(attentionKey);
    setAnnouncement({ key: attentionKey, text: attentionText });
  }, [attentionKey, attentionText, persistentAttention]);
  return { attention, attentionKey, announcement };
}
