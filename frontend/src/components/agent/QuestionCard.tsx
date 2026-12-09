import { useState, type ReactNode } from 'react';
import { Check, ChevronLeft, Pencil } from 'lucide-react';
import { parseQuestionItems, parseQuestionResult } from './panelSchemas';
import { agentApi, type AgentQuestion, type AgentToolCall } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';

export function optionLabel(option: import('../../api/agentApi').AgentQuestionOption): string {
  return typeof option === 'string' ? option : option.label;
}

function optionDescription(option: import('../../api/agentApi').AgentQuestionOption): string | undefined {
  return typeof option === 'string' ? undefined : option.description;
}

export function answeredQuestion(call: AgentToolCall) {
  if (call.name !== 'ask_user' || call.status !== 'done' || !call.result) return null;
  const items = parseQuestionItems(call.params.questions);
  if (!items) return null;
  try {
    const result = parseQuestionResult(JSON.parse(call.result));
    if (!result) return null;
    const { answers } = result;
    if (items.some(({ id }) => !Object.prototype.hasOwnProperty.call(answers, id) || !answers[id].trim())) return null;
    return items.map(({ id, prompt }) => ({ id, prompt, answer: answers[id] }));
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

function useQuestionDraft(question: AgentQuestion, onAnswered: () => void) {
  const { addToast } = useToast();
  const [draft, setDraft] = useState<Record<string, DraftAnswer>>({});
  const [step, setStep] = useState(0);
  const [sending, setSending] = useState<Record<string, string> | null>(null);
  const busy = sending !== null;
  const total = question.questions.length;
  const item = question.questions[Math.min(step, total - 1)];
  const last = step >= total - 1;
  const answers = Object.fromEntries(Object.entries(draft).map(([id, answer]) => [id, answer.kind === 'text' ? answer.value : answer.selected.join('; ')]));
  const answered = (values: Record<string, string>, id: string) => Object.prototype.hasOwnProperty.call(values, id) && values[id].trim() !== '';
  const complete = (values: Record<string, string>) => question.questions.every(({ id }) => answered(values, id));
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
  const advance = (values: Record<string, string>) => {
    if (busy || !answered(values, item.id)) return;
    if (last) void submit(values);
    else setStep(step + 1);
  };
  if (!item) return null;
  const answer = Object.prototype.hasOwnProperty.call(draft, item.id) ? draft[item.id] : undefined;
  const multi = item.multiSelect === true;
  const submitOnChoice = !multi;
  const rawOptions = [...new Map((item.options ?? []).filter((option) => optionLabel(option).trim())
    .map((option) => [optionLabel(option), option])).values()];
  const hasOptions = rawOptions.length > 0;
  const inline = submitOnChoice && hasOptions;
  const inputId = `question-${question.id}-${item.id}`;
  const setAnswer = (value: DraftAnswer) => setDraft((current) => ({ ...current, [item.id]: value }));
  const choose = (option: string) => {
    if (multi) {
      const current = answer?.kind === 'option' ? answer.selected : [];
      const toggled = current.includes(option) ? current.filter((value) => value !== option) : [...current, option];
      const order = rawOptions.map((raw) => optionLabel(raw));
      setAnswer({ kind: 'option', selected: [...toggled].sort((a, b) => order.indexOf(a) - order.indexOf(b)) });
      return;
    }
    setAnswer({ kind: 'option', selected: [option] });
    advance({ ...answers, [item.id]: option });
  };
  return { busy, total, item, last, answers, answered, advance, answer, multi, submitOnChoice, rawOptions, hasOptions, inline, inputId, setAnswer, choose, step, setStep, sending };
}

export default function QuestionCard({ question, onAnswered }: { question: AgentQuestion; onAnswered: () => void }) {
  const form = useQuestionDraft(question, onAnswered);
  return form ? <QuestionForm questionId={question.id} form={form} /> : null;
}

function QuestionForm({ questionId, form }: { questionId: string; form: NonNullable<ReturnType<typeof useQuestionDraft>> }) {
  const { busy, total, item, last, answers, answered, advance, answer, multi, submitOnChoice, rawOptions, hasOptions, inline, inputId, setAnswer, choose, step, setStep, sending } = form;
  const nextButton = <Button type="submit" size="sm" disabled={busy || !answered(answers, item.id)}
    className="shrink-0 disabled:text-[var(--text-secondary)] disabled:opacity-70" pending={busy} pendingLabel="Enviando…">
    {last ? 'Responder' : 'Siguiente'}
  </Button>;
  return <form id={`agent-question-${questionId}`} aria-label="Pregunta del agente" aria-busy={busy}
    className="agent-question agent-question--open" onSubmit={(event) => { event.preventDefault(); advance(answers); }}>
      <div className="min-w-0 space-y-4">
        <fieldset key={item.id} className="min-w-0">
          {(item.header || total > 1) && <p className="mb-1 flex gap-2 text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)]">
            {item.header && <span>{item.header}</span>}
            {total > 1 && <span className="ml-auto tabular-nums">{step + 1} de {total}</span>}
          </p>}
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
            onChange={(value) => setAnswer({ kind: 'text', value })}
            submitButton={submitOnChoice ? nextButton : null} />
        </fieldset>
        {(step > 0 || multi) && <div className="flex items-center justify-between gap-2">
          {step > 0
            ? <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setStep(step - 1)}>
              <ChevronLeft size={14} aria-hidden="true" />Atrás
            </Button>
            : <span />}
          {multi && nextButton}
        </div>}
      </div>
  </form>;
}
