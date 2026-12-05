import { useState, type ComponentProps, type FormEvent } from 'react';
import { agentApi, type AgentContext, type AgentPlan, type AgentProfile, type AgentSession } from '../../api/agentApi';
import type { AgentHandoff, AgentHandoffAction } from '../../api/agentHandoff';
import { errorMessage } from '../../utils/errors';
import Button from '../ui/Button';
import Textarea from '../ui/Textarea';
import ThemedSelect from '../ui/ThemedSelect';
import { PlanCard } from './AgentPlanCard';

type Step = AgentPlan['steps'][number];
type Submit = (action: AgentHandoffAction) => Promise<boolean>;

function Assignment({
  origin,
  step,
  profiles,
  sessions,
  files,
  submit,
  busy,
  close,
}: {
  origin: string;
  step: Step & { id: string };
  profiles: AgentProfile[];
  sessions: AgentSession[];
  files: AgentContext['files'];
  submit: Submit;
  busy: boolean;
  close: () => void;
}) {
  const [bot, setBot] = useState('');
  const [target, setTarget] = useState('');
  const [deliverable, setDeliverable] = useState('');
  const [review, setReview] = useState(false);
  const [references, setReferences] = useState<string[]>([]);
  const chats = sessions.filter((chat) => !chat.incognito && chat.profile?.id === bot);
  const referenceSession = chats.length === 1 ? chats[0].id : target;
  const pdfs = files.filter((file) => !file.folder && /\.pdf$/i.test(file.path));

  async function assign(event: FormEvent) {
    event.preventDefault();
    if (
      await submit({
        action: 'assign',
        session_id: origin,
        step_id: step.id,
        bot_id: bot,
        deliverable: deliverable.trim(),
        review,
        references,
        ...(referenceSession ? { reference_session_id: referenceSession } : {}),
      })
    )
      close();
  }

  return (
    <form
      aria-label="Asignar paso"
      onSubmit={(event) => void assign(event)}
      className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3"
    >
      <p className="break-words font-medium text-[var(--text-primary)]">{step.title}</p>
      <ThemedSelect
        aria-label="Bot responsable"
        placeholder="Elige un Bot"
        value={bot}
        options={profiles.map(({ id, name }) => ({ value: id, label: name }))}
        onChange={(id) => {
          setBot(id);
          setTarget('');
        }}
        disabled={busy}
      />
      <Textarea
        aria-label="Entregable y criterio"
        placeholder="Qué debe entregar y cómo comprobarlo"
        className="w-full"
        rows={2}
        maxLength={1000}
        value={deliverable}
        onChange={(event) => setDeliverable(event.target.value)}
      />
      {pdfs.length > 0 && (
        <fieldset className="space-y-1 text-sm text-[var(--text-secondary)]">
          <legend>PDF del chat</legend>
          {pdfs.map(({ path }) => (
            <label key={path} title={path} className="flex items-center gap-2 break-all">
              <input
                type="checkbox"
                checked={references.includes(path)}
                disabled={busy || (!references.includes(path) && references.length >= 4)}
                onChange={(event) =>
                  setReferences(
                    event.target.checked ? [...references, path] : references.filter((file) => file !== path),
                  )
                }
              />
              {path.split(/[\\/]/).pop()}
            </label>
          ))}
        </fieldset>
      )}
      {chats.length > 1 && (
        <ThemedSelect
          aria-label="Chat con acceso a los PDF"
          placeholder="Chat con acceso a los PDF"
          value={target}
          options={chats.map(({ id, title }) => ({ value: id, label: title }))}
          onChange={setTarget}
          disabled={busy}
        />
      )}
      {references.length > 0 && (
        <p className="text-sm text-[var(--text-muted)]">El Bot necesita acceso al PDF en su propio chat.</p>
      )}
      <label className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
        <input type="checkbox" checked={review} onChange={(event) => setReview(event.target.checked)} /> Pedir mi
        revisión
      </label>
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={busy || !bot || !deliverable.trim() || (references.length > 0 && !referenceSession)}
        >
          Asignar paso
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={close}>
          Cerrar
        </Button>
      </div>
    </form>
  );
}

function HandoffCard({
  item,
  origin,
  submit,
  busy,
  openStep,
}: {
  item: AgentHandoff;
  origin: string;
  submit: Submit;
  busy: boolean;
  openStep?: () => void;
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
      {openStep ? (
        <button
          type="button"
          className="break-words text-left text-[var(--text-primary)] underline underline-offset-2"
          onClick={openStep}
        >
          {item.task}
        </button>
      ) : (
        <p className="break-words text-[var(--text-primary)]">{item.task}</p>
      )}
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

export default function AgentHandoffs({
  origin,
  plan,
  running,
  evidenceAction,
  profiles,
  sessions,
  files = [],
  items,
  refresh,
}: {
  origin: string;
  plan: AgentPlan | null;
  running: boolean;
  evidenceAction: ComponentProps<typeof PlanCard>['evidenceAction'];
  profiles: AgentProfile[];
  sessions: AgentSession[];
  files?: AgentContext['files'];
  items: AgentHandoff[];
  refresh: () => void;
}) {
  const [step, setStep] = useState<(Step & { id: string }) | null>(null);
  const [focused, setFocused] = useState<{ id: string } | null>(null);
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
      {plan && (
        <PlanCard
          plan={plan}
          running={running}
          evidenceAction={evidenceAction}
          focusedStep={focused}
          assignStep={(candidate) => {
            const id = candidate.id;
            if (id && candidate.status !== 'done' && profiles.length && !items.some((item) => item.step_id === id))
              return () => {
                setStep({ ...candidate, id });
                setError('');
              };
          }}
        />
      )}
      {step && (
        <Assignment
          key={step.id}
          origin={origin}
          step={step}
          profiles={profiles}
          sessions={sessions}
          files={files}
          busy={busy}
          submit={submit}
          close={() => setStep(null)}
        />
      )}
      {items.map((item) => (
        <HandoffCard
          key={item.step_id}
          origin={origin}
          item={item}
          submit={submit}
          busy={busy}
          openStep={
            plan?.steps.some(({ id }) => id === item.step_id) ? () => setFocused({ id: item.step_id }) : undefined
          }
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
