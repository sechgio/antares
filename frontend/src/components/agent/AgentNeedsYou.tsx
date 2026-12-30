import { useCallback, useEffect, useRef, useState } from 'react';
import { agentApi, type AgentDecisionTarget, type AgentInboxItem, type AgentInboxSuggestion } from '../../api/agentApi';
import { onNotify } from '../../api/core';
import { notifyFailure } from '../../utils/notifyFailure';
import Button from '../ui/Button';
import { GENERIC_VERIFICATION_SUMMARY } from './taskResultSummary';

type Inbox = Awaited<ReturnType<typeof agentApi.agentInboxList>>;

const EMPTY: Inbox = { needs_you: [], suggestions: [] };

function destinationLabel(target: AgentDecisionTarget | undefined) {
  if (target?.kind === 'file') return `Abrir evidencia · pág. ${target.page + 1}`;
  return target?.kind === 'question' ? 'Abrir pregunta' : 'Abrir chat';
}

export function useAgentInbox() {
  const [inbox, setInbox] = useState<Inbox>(EMPTY);
  const request = useRef(0);
  const [inboxError, setInboxError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const current = ++request.current;
    try {
      const value = await agentApi.agentInboxList(true);
      if (current === request.current) setInbox(value);
    } catch {
      if (current === request.current) setInboxError('No se pudo actualizar la bandeja del agente.');
      return;
    }
    if (current === request.current) setInboxError(null);
  }, []);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const unsubscribe = onNotify((method, params) => {
      if (method !== 'agent.changed' || (params && typeof params === 'object' && 'partial' in params)) return;
      clearTimeout(timer);
      if (params && typeof params === 'object' && 'inbox' in params && params.inbox) void refresh();
      else timer = setTimeout(refresh, 400);
    });
    void refresh();
    return () => {
      clearTimeout(timer);
      request.current += 1;
      unsubscribe();
    };
  }, [refresh]);

  const dismiss = (id: string) => {
    request.current += 1;
    setInbox((current) => ({ ...current, suggestions: current.suggestions.filter((item) => item.id !== id) }));
    void agentApi.agentSuggestionDismiss(id).catch(() => {
      notifyFailure('No se pudo descartar la propuesta del agente.');
      return refresh();
    });
  };

  const pending = (inbox.pending ?? []).filter(item =>
    item.id.startsWith('approval-') || (item.id.startsWith('result-') && item.detail !== GENERIC_VERIFICATION_SUMMARY)
  ).map(item => ({
    id: item.id, session_id: item.session_id, title: item.label, number: 0, ask: item.detail, target: item.target,
  }));
  return { ...inbox, needs_you: [...inbox.needs_you, ...pending], dismiss, inboxError, refresh };
}

export function AgentNeedsYou({ decisions, focus, onOpen }: {
  decisions: AgentInboxItem[];
  focus: { id: string } | null;
  onOpen: (sessionId: string, target?: AgentDecisionTarget) => void;
}) {
  useEffect(() => {
    if (!focus) return;
    const card = document.getElementById(`agent-decision-${focus.id}`);
    card?.scrollIntoView?.({ block: 'nearest' });
    card?.focus({ preventScroll: true });
  }, [focus]);

  if (!decisions.length) return null;
  return (
    <section aria-label="Te necesita" className="space-y-3">
      <h3 className="text-sm font-medium text-[var(--text-secondary)]">Te necesita</h3>
      <ul className="space-y-3">
        {decisions.map((item) => (
          <li
            key={item.id}
            id={`agent-decision-${item.id}`}
            tabIndex={-1}
            className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-base outline-none focus:ring-1 focus:ring-[var(--accent-primary)]"
          >
            <p className="break-words font-medium text-[var(--text-primary)]">
              {item.number > 0 && `#${item.number} `}{item.title}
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
            {item.session_id && (
              <Button size="sm" variant="secondary" onClick={() => onOpen(item.session_id ?? '', item.target)}>
                {destinationLabel(item.target)}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function AgentSuggestions({ suggestions, onDismiss }: {
  suggestions: AgentInboxSuggestion[];
  onDismiss: (id: string) => void;
}) {
  if (!suggestions.length) return null;
  return (
    <ul aria-label="Propuestas" className="mb-2 space-y-2">
      {suggestions.map((item) => (
        <li
          key={item.id}
          className="space-y-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1.5 text-base"
        >
          <p className="break-words font-medium text-[var(--text-primary)]">{item.title}</p>
          <p className="break-words text-[var(--text-secondary)]">{item.why}</p>
          <Button size="sm" variant="ghost" onClick={() => onDismiss(item.id)}>
            Descartar
          </Button>
        </li>
      ))}
    </ul>
  );
}
