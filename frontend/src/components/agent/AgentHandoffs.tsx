import { useState } from 'react';
import { agentApi } from '../../api/agentApi';
import type { AgentHandoff, AgentHandoffAction } from '../../api/agentHandoff';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import Textarea from '../ui/Textarea';

type Submit = (action: AgentHandoffAction) => Promise<boolean>;

function HandoffCard({
  item,
  origin,
  submit,
  busy,
}: {
  item: AgentHandoff;
  origin: string;
  submit: Submit;
  busy: boolean;
}) {
  const [reply, setReply] = useState('');
  const params = { session_id: origin, step_id: item.step_id };
  const active = item.status === 'pending' || item.status === 'working';
  const label =
    item.status === 'cancelled'
      ? 'Cancelado'
      : item.problem
        ? 'Bloqueado'
        : item.question
          ? 'Te necesita'
          : item.status === 'pending'
            ? 'Pendiente'
            : item.status === 'working'
              ? 'En curso'
              : 'Resultado recibido';
  return (
    <article
      aria-label={`Traspaso a ${item.bot}`}
      className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-x-2">
        <p className="break-words font-medium text-[var(--text-primary)]">{item.bot}</p>
        <span role="status" className="text-sm text-[var(--text-secondary)]">
          {label}
        </span>
      </header>
      <p className="break-words text-[var(--text-primary)]">{item.task}</p>
      <p className="whitespace-pre-wrap break-words text-sm text-[var(--text-secondary)]">{item.deliverable}</p>
      {item.progress && <p className="break-words text-sm text-[var(--text-muted)]">{item.progress}</p>}
      {item.problem && <p className="break-words text-sm text-[var(--text-secondary)]">{item.problem}</p>}
      {item.status === 'cancelled' && (
        <p className="text-sm text-[var(--text-muted)]">
          {item.started ? 'El inicio ya estaba registrado.' : 'El trabajo pendiente se canceló antes de iniciar.'}
        </p>
      )}
      {item.result && <p className="whitespace-pre-wrap break-words text-[var(--text-primary)]">{item.result}</p>}
      {item.evidence && <p className="break-words text-sm text-[var(--text-muted)]">{item.evidence}</p>}
      {item.review === 'pending' && (
        <div className="space-y-1">
          <p className="text-sm text-[var(--text-secondary)]">Pendiente de tu revisión</p>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => void submit({ ...params, action: 'respond', confirm: true })}
          >
            Confirmar revisión
          </Button>
        </div>
      )}
      {item.review === 'reviewed' && <p className="text-sm text-[var(--text-muted)]">Revisión confirmada</p>}
      {item.question && (
        <form
          className="space-y-2"
          onSubmit={async (event) => {
            event.preventDefault();
            if (await submit({ ...params, action: 'respond', round: item.round, response: reply.trim() })) setReply('');
          }}
        >
          <p className="break-words text-[var(--text-secondary)]">{item.question}</p>
          <Textarea
            aria-label={`Respuesta a ${item.bot}`}
            rows={2}
            className="w-full"
            maxLength={4000}
            value={reply}
            onChange={(event) => setReply(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={busy || !reply.trim()}>
            Responder
          </Button>
        </form>
      )}
      {(active || item.question) && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void submit({ ...params, action: 'cancel' })}>
          Cancelar traspaso
        </Button>
      )}
    </article>
  );
}

export default function AgentHandoffs({ origin, items, refresh }: {
  origin: string;
  items: AgentHandoff[];
  refresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit: Submit = async (action) => {
    setBusy(true);
    setError('');
    try {
      await agentApi.agentHandoff(action);
      refresh();
      return true;
    } catch (err) {
      setError(errorMessage(err, 'No se pudo actualizar el traspaso'));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {items.map((item) => (
        <HandoffCard
          key={item.step_id}
          origin={origin}
          item={item}
          submit={submit}
          busy={busy}
        />
      ))}
      {error && (
        <p role="alert" className="text-sm text-[var(--accent-red)]">
          {error}
        </p>
      )}
    </>
  );
}
