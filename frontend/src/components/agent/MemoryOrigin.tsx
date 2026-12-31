import { createContext, useContext } from 'react';
import type { AgentMemoryItem } from '../../api/agentApi';

export const MemoryNavigation = createContext<{
  session: string;
  visit: (session: string, message?: number) => void;
} | null>(null);

export function MemoryOrigin({ session, message, close }: { session: string; message?: string; close: () => void }) {
  const navigation = useContext(MemoryNavigation);
  const label = message ? `Mensaje ${message} · chat ${session}` : `Chat ${session}`;
  if (!navigation) return <span>{label}</span>;
  return (
    <button
      type="button"
      className="break-all text-left underline underline-offset-2 hover:text-[var(--text-primary)]"
      onClick={() => {
        close();
        navigation.visit(
          session,
          Number.isSafeInteger(Number(message)) && Number(message) > 0 ? Number(message) : undefined,
        );
      }}
    >
      {label}
    </button>
  );
}

export function memoryAuthor(source: AgentMemoryItem['source']) {
  if (source.kind === 'user') return source.reverted_to ? `Tú · restauraste v${source.reverted_to}` : 'Tú';
  switch (source.via) {
    case 'capture':
      return 'Captura automática · inferido de tu mensaje';
    case 'compaction':
      return 'Compactación del chat';
    case 'dreaming':
      return 'Consolidación del diario';
    case 'format':
      return 'Captura de formato';
    case 'reflection':
    case 'task_reflect':
      return 'Agente · reflexión sobre una tarea';
    case 'session_summary':
      return 'Agente · resumen de sesión';
    default:
      return source.message_id ? 'Agente · lo dijiste en el chat' : 'Agente';
  }
}
