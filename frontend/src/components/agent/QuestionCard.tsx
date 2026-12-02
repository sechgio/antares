import { useState, type ReactNode } from 'react';
import { Check, Pencil } from 'lucide-react';
import * as z from 'zod/mini';
import { agentApi, type AgentQuestion, type AgentToolCall } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';

const questionItems = z.array(z.object({ id: z.string(), prompt: z.string() })).check(z.minLength(1), z.maxLength(3));

export function optionLabel(option: import('../../api/agentApi').AgentQuestionOption): string {
  return typeof option === 'string' ? option : option.label;
}

function optionDescription(option: import('../../api/agentApi').AgentQuestionOption): string | undefined {
  return typeof option === 'string' ? undefined : option.description;
}
const questionResult = z.object({ answers: z.record(z.string(), z.string()) });

export function answeredQuestion(call: AgentToolCall) {
  if (call.name !== 'ask_user' || call.status !== 'done' || !call.result) return null;
  const items = questionItems.safeParse(call.params.questions);
  if (!items.success) return null;
  try {
    const result = questionResult.safeParse(JSON.parse(call.result));
    if (!result.success) return null;
    const { answers } = result.data;
    if (items.data.some(({ id }) => !Object.prototype.hasOwnProperty.call(answers, id) || !answers[id].trim())) return null;
    return items.data.map(({ id, prompt }) => ({ id, prompt, answer: answers[id] }));
  } catch {
    return null;
  }
}

export function AnsweredQuestion({ items }: { items: NonNullable<ReturnType<typeof answeredQuestion>> }) {
  return <section aria-label="Pregunta respondida" className="agent-question space-y-3">
    {items.map(({ id, prompt, answer }) => <div key={id}>
      <p className="font-medium text-[var(--text-primary)]">{prompt}</p>
      <p className="mt-1 flex items-baseline gap-2 whitespace-pre-wrap text-[var(--text-secondary)]">
        <Check size={14} className="shrink-0 self-start mt-1" aria-hidden="true" />{answer}
      </p>
    </div>)}
  </section>;
}

type DraftAnswer = { kind: 'option'; selected: string[] } | { kind: 'text'; value: string };
const OPTION_SHORTCUTS = [...'ABCDEFGHIJ'];

function QuestionAnswerInput({ id, value, disabled, hasOptions, inline, onChange, submitButton }: {
  id: string;
  value: string;
  disabled: boolean;
  hasOptions: boolean;
  inline: boolean;
  onChange: (value: string) => void;
  submitButton: ReactNode;
}) {
  return <div className={inline ? 'agent-question__custom' : 'flex items-center gap-2'}>
    {inline && <span className="agent-panel__key" aria-hidden="true"><Pencil size={12} /></span>}
    <input id={id} value={value} disabled={disabled} maxLength={12000}
      placeholder={hasOptions ? 'Escribe otra respuesta…' : 'Escribe tu respuesta…'}
      onChange={(event) => onChange(event.target.value)}
      className={`${inline ? 'agent-question__input' : 'agent-panel__input'} min-w-0 flex-1`} />
    {(!inline || value.trim()) && submitButton}
  </div>;
}

export default function QuestionCard({ question, onAnswered }: { question: AgentQuestion; onAnswered: () => void }) {
  const { addToast } = useToast();
  const [draft, setDraft] = useState<Record<string, DraftAnswer>>({});
  const [sending, setSending] = useState<Record<string, string> | null>(null);
  const busy = sending !== null;
  const single = question.questions.length === 1;
  const answers = Object.fromEntries(Object.entries(draft).map(([id, answer]) => [id, answer.kind === 'text' ? answer.value : answer.selected.join('; ')]));
  const complete = (values: Record<string, string>) => question.questions.every(({ id }) => Object.prototype.hasOwnProperty.call(values, id) && values[id].trim());
  const setAnswer = (id: string, answer: DraftAnswer) => setDraft((current) => ({ ...current, [id]: answer }));
  const submit = async (values: Record<string, string>) => {
    if (busy || !complete(values)) return;
    setSending(values);
    try {
      await agentApi.agentQuestionAnswer(question.session_id, question.id, values);
      onAnswered();
    } catch (err) {
      setSending(null);
      addToast({ message: errorMessage(err, 'No se pudo guardar tu respuesta'), type: 'error' });
    }
  };
  const submitButton = <Button type="submit" size="sm" disabled={busy || !complete(answers)}
    className="shrink-0 disabled:text-[var(--text-secondary)] disabled:opacity-70" pending={busy} pendingLabel="Enviando…">
    Responder
  </Button>;
  return <form id={`agent-question-${question.id}`} aria-label="Pregunta del agente" aria-busy={busy}
    className="agent-question agent-question--open" onSubmit={(event) => { event.preventDefault(); void submit(answers); }}>
      <div className="min-w-0 space-y-4">
        {question.questions.map((item) => {
          const answer = Object.prototype.hasOwnProperty.call(draft, item.id) ? draft[item.id] : undefined;
          const multi = item.multiSelect === true;
          const submitOnChoice = single && !multi;
          const rawOptions = [...new Map((item.options ?? []).filter((option) => optionLabel(option).trim())
            .map((option) => [optionLabel(option), option])).values()];
          const hasOptions = rawOptions.length > 0;
          const inline = submitOnChoice && hasOptions;
          const inputId = `question-${question.id}-${item.id}`;
          const choose = (option: string) => {
            if (multi) {
              const current = answer?.kind === 'option' ? answer.selected : [];
              const toggled = current.includes(option) ? current.filter((value) => value !== option) : [...current, option];
              const order = rawOptions.map((raw) => optionLabel(raw));
              setAnswer(item.id, { kind: 'option', selected: [...toggled].sort((a, b) => order.indexOf(a) - order.indexOf(b)) });
            } else if (single) void submit({ [item.id]: option });
            else setAnswer(item.id, { kind: 'option', selected: [option] });
          };
          return <fieldset key={item.id} className="min-w-0">
            {item.header && <p className="mb-1 text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)]">{item.header}</p>}
            <legend className="mb-3 font-semibold text-[var(--text-primary)]">
              <label htmlFor={inputId}>{item.prompt}</label>
            </legend>
            {hasOptions && <div className={`flex flex-col gap-1${inline ? '' : ' mb-2'}`} onKeyDown={(event) => {
              if (busy || event.repeat || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
              const option = rawOptions[OPTION_SHORTCUTS.indexOf(event.key.toUpperCase())];
              if (option === undefined) return;
              event.preventDefault();
              choose(optionLabel(option));
            }}>
              {rawOptions.map((raw, index) => {
                const label = optionLabel(raw);
                const description = optionDescription(raw);
                const selected = answer?.kind === 'option' && answer.selected.includes(label);
                const shortcut = OPTION_SHORTCUTS[index];
                return <Button key={label} variant="none" size="none" disabled={busy}
                  aria-pressed={submitOnChoice ? undefined : selected}
                  aria-keyshortcuts={shortcut}
                  data-selected={selected || (submitOnChoice && sending?.[item.id] === label)}
                  onClick={() => choose(label)} className="agent-question-option">
                  {shortcut && <kbd aria-hidden="true" className="agent-panel__key">{shortcut}</kbd>}
                  <span className="min-w-0 flex-1">
                    {label}
                    {description && <span className="block text-xs font-normal text-[var(--text-secondary)]">{description}</span>}
                  </span>
                  {selected && <Check size={14} className="shrink-0" aria-hidden="true" />}
                </Button>;
              })}
            </div>}
            <QuestionAnswerInput id={inputId} value={answer?.kind === 'text' ? answer.value : ''}
              disabled={busy} hasOptions={hasOptions} inline={inline}
              onChange={(value) => setAnswer(item.id, { kind: 'text', value })}
              submitButton={submitOnChoice ? submitButton : null} />
          </fieldset>;
        })}
        {(!single || question.questions.some((item) => item.multiSelect)) && <div className="flex justify-end">{submitButton}</div>}
      </div>
  </form>;
}
