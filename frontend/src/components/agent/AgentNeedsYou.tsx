import { useCallback, useEffect, useRef, useState } from 'react';
import { agentApi, type AgentDecisionTarget, type AgentInboxItem, type AgentInboxSuggestion } from '../../api/agentApi';
import { onNotify } from '../../api/core';
import Button from '../ui/Button';

type Inbox = { needs_you: AgentInboxItem[]; suggestions: AgentInboxSuggestion[] };

const EMPTY: Inbox = { needs_you: [], suggestions: [] };

function destinationLabel(target: AgentDecisionTarget | undefined) {
  if (target?.kind === 'file') return `Abrir evidencia · pág. ${target.page + 1}`;
  return target?.kind === 'question' ? 'Abrir pregunta' : 'Abrir chat';
}

export function AgentNeedsYou({ onOpen, hidden }: {
  onOpen?: (sessionId: string, target?: AgentDecisionTarget) => void;
  hidden?: boolean;
}) {
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++request.current;
    const value = await agentApi.agentInboxList().catch(() => null);
    if (current === request.current) setInbox((previous) => value ?? previous ?? EMPTY);
  }, []);
  useEffect(() => {
    const unsubscribe = onNotify((method, params) => {
      if (method === 'agent.changed' && params && typeof params === 'object' && 'inbox' in params && params.inbox === true)
        void refresh();
    });
    void refresh();
    return () => {
      request.current += 1;
      unsubscribe();
    };
  }, [refresh]);

  const dismiss = (id: string) => {
    request.current += 1;
    setInbox((current) =>
      current ? { ...current, suggestions: current.suggestions.filter((item) => item.id !== id) } : current,
    );
    void agentApi.agentSuggestionDismiss(id).catch(refresh);
  };

  if (hidden || !inbox || (!inbox.needs_you.length && !inbox.suggestions.length)) return null;
  return (
    <section aria-label="Te necesita" className="mb-2 space-y-2">
      <h3 className="px-1 text-sm font-medium text-[var(--text-secondary)]">Te necesita</h3>
      <ul className="space-y-2">
        {inbox.needs_you.map((item) => (
          <li
            key={item.id}
            className="space-y-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1.5 text-base"
          >
            <p className="break-words font-medium text-[var(--text-primary)]">
              #{item.number} {item.title}
            </p>
            {item.owner_name && <p className="break-words text-sm text-[var(--text-muted)]">Responsable · {item.owner_name}</p>}
            {item.ask && <p className="break-words text-[var(--text-secondary)]">{item.ask}</p>}
            {item.summary && <p className="whitespace-pre-wrap break-words text-sm text-[var(--text-secondary)]">{item.summary}</p>}
            {!!item.options?.length && (
              <ul aria-label="Opciones" className="list-disc space-y-0.5 pl-4 text-sm text-[var(--text-secondary)]">
                {item.options.map((option, index) => <li key={index} className="break-words">{option}</li>)}
              </ul>
            )}
            {item.recommended && (
              <p className="break-words text-[var(--text-secondary)]">Recomendada · {item.recommended}</p>
            )}
            {item.session_id && onOpen && (
              <Button size="sm" variant="secondary" onClick={() => {
                if (!item.session_id) return;
                if (item.target) onOpen(item.session_id, item.target);
                else onOpen(item.session_id);
              }}>
                {destinationLabel(item.target)}
              </Button>
            )}
          </li>
        ))}
        {inbox.suggestions.map((item) => (
          <li
            key={item.id}
            className="space-y-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1.5 text-base"
          >
            <p className="break-words font-medium text-[var(--text-primary)]">{item.title}</p>
            <p className="break-words text-[var(--text-secondary)]">{item.why}</p>
            <Button size="sm" variant="ghost" onClick={() => dismiss(item.id)}>
              Descartar
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
