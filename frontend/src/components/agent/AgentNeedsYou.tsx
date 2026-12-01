import { useEffect, useState } from 'react';
import { agentApi, type AgentInboxItem, type AgentInboxSuggestion } from '../../api/agentApi';
import Button from '../ui/Button';

type Inbox = { needs_you: AgentInboxItem[]; suggestions: AgentInboxSuggestion[] };

const EMPTY: Inbox = { needs_you: [], suggestions: [] };

export function AgentNeedsYou({ onOpen, hidden }: { onOpen?: (sessionId: string) => void; hidden?: boolean }) {
  const [inbox, setInbox] = useState<Inbox | null>(null);

  useEffect(() => {
    let cancelled = false;
    agentApi
      .agentInboxList()
      .then((value) => {
        if (!cancelled) setInbox(value);
      })
      .catch(() => {
        if (!cancelled) setInbox(EMPTY);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const dismiss = (id: string) => {
    setInbox((current) =>
      current ? { ...current, suggestions: current.suggestions.filter((item) => item.id !== id) } : current,
    );
    void agentApi.agentSuggestionDismiss(id).catch(() => {
      void agentApi
        .agentInboxList()
        .then(setInbox)
        .catch(() => setInbox(EMPTY));
    });
  };

  if (hidden || !inbox || (!inbox.needs_you.length && !inbox.suggestions.length)) return null;
  return (
    <section aria-label="Te necesita" className="mb-2 space-y-2">
      <h3 className="px-1 text-xs font-medium text-[var(--text-secondary)]">Te necesita</h3>
      <ul className="space-y-2">
        {inbox.needs_you.map((item) => (
          <li
            key={item.id}
            className="space-y-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1.5 text-[13px]"
          >
            <p className="break-words font-medium text-[var(--text-primary)]">
              #{item.number} {item.title}
            </p>
            {item.ask && <p className="break-words text-[var(--text-secondary)]">{item.ask}</p>}
            {item.recommended && (
              <p className="break-words text-[var(--text-secondary)]">Recomendada: {item.recommended}</p>
            )}
            {item.session_id && onOpen && (
              <Button size="sm" variant="secondary" onClick={() => onOpen(item.session_id || '')}>
                Abrir chat
              </Button>
            )}
          </li>
        ))}
        {inbox.suggestions.map((item) => (
          <li
            key={item.id}
            className="space-y-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1.5 text-[13px]"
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
