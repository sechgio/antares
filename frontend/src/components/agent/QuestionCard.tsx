import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { Check, Pencil } from 'lucide-react';
import { parseQuestionItems, parseQuestionResult } from './panelSchemas';
import { agentApi, type AgentQuestion, type AgentToolCall } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import Button from '../ui/Button';
import { QUESTION_SECONDS, useQuestionTimeout } from './questionPreference';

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
    const { answers, assumptions, omitted, resolved } = result;
    const rows = items.map(({ id, prompt }) => {
      let answer = Object.prototype.hasOwnProperty.call(answers, id) ? answers[id] : '';
      if (omitted?.includes(id)) answer = assumptions && Object.prototype.hasOwnProperty.call(assumptions, id)
        ? 'Supuesto aplicado · ' + assumptions[id] : 'Omitida';
      if (resolved?.includes(id)) answer = 'Ya resuelta en esta conversación';
      return { id, prompt, answer };
    });
    return rows.every(row => row.answer.trim()) ? rows : null;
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

type DraftAnswer = { kind: 'skip' } | { kind: 'option'; selected: string[] } | { kind: 'text'; value: string };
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

type Item = AgentQuestion['questions'][number];

function QuestionField({ item, questionId, single, answer, sending, setAnswer, submit, submitButton }: {
  item: Item;
  questionId: string;
  single: boolean;
  answer?: DraftAnswer;
  sending: Record<string, string> | null;
  setAnswer: (value: DraftAnswer) => void;
  submit: (values: Record<string, string>) => void;
  submitButton: ReactNode;
}) {
  const busy = sending !== null;
  const multi = item.multiSelect === true;
  const submitOnChoice = single && !multi;
  const rawOptions = item.options ?? [];
  const hasOptions = rawOptions.length > 0;
  const inline = submitOnChoice && hasOptions;
  const inputId = `question-${questionId}-${item.id}`;
  const choose = (option: string) => {
    const current = answer?.kind === 'option' ? answer.selected : [];
    const toggled = current.includes(option) ? current.filter(value => value !== option) : [...current, option];
    const selected = multi ? rawOptions.map(optionLabel).filter(label => toggled.includes(label)) : [option];
    setAnswer({ kind: 'option', selected });
    if (submitOnChoice) submit({ [item.id]: option });
  };
  const skipped = answer?.kind === 'skip';
  return <fieldset className="min-w-0">
    <legend className="mb-1 font-semibold text-[var(--text-primary)]">
      <label htmlFor={inputId}>{item.prompt}</label>
    </legend>
    {item.header && <p className="text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)]">{item.header}</p>}
    {item.reason && <p className="mb-2 text-sm text-[var(--text-secondary)]">{item.reason}</p>}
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
            {item.recommended === label && <span className="ml-2 text-xs text-[var(--text-secondary)]">Recomendada</span>}
            {description && <span className="block text-xs font-normal text-[var(--text-secondary)]">{description}</span>}
          </span>
          {selected && <Check size={14} className="shrink-0" aria-hidden="true" />}
        </Button>;
      })}
    </div>}
    <QuestionAnswerInput id={inputId} value={answer?.kind === 'text' ? answer.value : ''}
      disabled={busy} hasOptions={hasOptions} inline={inline}
      onChange={(value) => setAnswer({ kind: 'text', value })}
      submitButton={single && !multi ? submitButton : null} />
    <div className="mt-1 flex items-center justify-between gap-2 text-sm text-[var(--text-secondary)]">
      <span>{item.assumption && `Si omites esta pregunta, usaré ${item.assumption}.`}</span>
      <Button type="button" variant="ghost" size="sm" disabled={busy} aria-pressed={single ? undefined : skipped}
        onClick={() => {
          if (single) submit({ [item.id]: '' });
          else setAnswer(skipped ? { kind: 'text', value: '' } : { kind: 'skip' });
        }}>{skipped ? 'Omitida · Deshacer' : 'Omitir'}</Button>
    </div>
  </fieldset>;
}

function QuestionCountdown({ editing, expire }: { editing: boolean; expire: () => void }) {
  const timer = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [writing, setWriting] = useState(false);
  const [held, setHeld] = useState(false);
  const [seconds, setSeconds] = useState(QUESTION_SECONDS);
  const paused = editing || writing || held || !visible;
  const running = !paused && seconds > 0;
  const onExpire = useEffectEvent(expire);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(timer.current!);
    const pause = () => setWriting(true);
    const resume = () => setWriting(false);
    document.addEventListener('input', pause);
    document.addEventListener('focusout', resume);
    return () => {
      observer.disconnect();
      document.removeEventListener('input', pause);
      document.removeEventListener('focusout', resume);
    };
  }, []);
  useEffect(() => {
    if (!running) return;
    const handle = window.setInterval(() => {
      if (document.hidden) return;
      setSeconds(remaining => Math.max(0, remaining - 1));
    }, 1000);
    return () => window.clearInterval(handle);
  }, [running]);
  useEffect(() => {
    if (!paused && seconds === 0) {
      setHeld(true);
      setSeconds(QUESTION_SECONDS);
      onExpire();
    }
  }, [seconds, paused]);
  return <div className="flex items-center justify-between gap-2 text-sm text-[var(--text-secondary)]">
    <span ref={timer} role="timer">{paused ? 'En pausa' : 'Continuaré con lo indicado'} · {seconds} s</span>
    <Button type="button" variant="ghost" size="sm" disabled={editing || writing} onClick={() => setHeld(!held)}>
      {held ? 'Reanudar' : 'Pausar'}
    </Button>
  </div>;
}

function useAutomaticAnswer(question: AgentQuestion) {
  return useQuestionTimeout() && question.questions.every(item =>
    item.assumption?.trim() && ['format', 'order', 'presentation'].includes(item.kind ?? ''));
}

function answerFor(draft: Record<string, DraftAnswer>, id: string) {
  return Object.prototype.hasOwnProperty.call(draft, id) ? draft[id] : undefined;
}

function questionAnswers(question: AgentQuestion, draft: Record<string, DraftAnswer>) {
  const answers = Object.fromEntries(Object.entries(draft).map(([id, answer]) => {
    if (answer.kind === 'skip') return [id, ''];
    return [id, answer.kind === 'text' ? answer.value : answer.selected.join('; ')];
  }));
  const complete = question.questions.every(({ id }) => answerFor(draft, id)?.kind === 'skip'
    || (Object.prototype.hasOwnProperty.call(answers, id) && answers[id].trim() !== ''));
  return { answers, complete };
}

function AutomaticAnswer({ question, draft, busy, typing, submit }: {
  question: AgentQuestion;
  draft: Record<string, string>;
  busy: boolean;
  typing: boolean;
  submit: (values: Record<string, string>) => Promise<void>;
}) {
  if (!useAutomaticAnswer(question)) return null;
  return <QuestionCountdown editing={busy || typing || Object.values(draft).some(Boolean)}
    expire={() => void submit(Object.fromEntries(question.questions.map(item => [item.id, ''])))} />;
}

export default function QuestionCard({ question, onAnswered }: { question: AgentQuestion; onAnswered: () => void }) {
  const [draft, setDraft] = useState<Record<string, DraftAnswer>>({});
  const [typing, setTyping] = useState(false);
  const { addToast } = useToast();
  const [sending, setSending] = useState<Record<string, string> | null>(null);
  const submitting = useRef(false);
  const busy = sending !== null;
  const submit = async (values: Record<string, string>) => {
    if (submitting.current) return;
    submitting.current = true;
    setSending(values);
    try {
      await agentApi.agentQuestionAnswer(question.session_id, question.id, values);
      onAnswered();
    } catch (err) {
      submitting.current = false;
      setSending(null);
      addToast({ message: errorMessage(err, 'No se pudo guardar tu respuesta'), type: 'error' });
    }
  };
  const single = question.questions.length === 1;
  const { answers, complete } = questionAnswers(question, draft);
  if (!question.questions.length) return null;
  const button = <Button type="submit" size="sm" disabled={busy || !complete} className="shrink-0"
    pending={busy} pendingLabel="Enviando…">Responder</Button>;
  return <form id={`agent-question-${question.id}`} aria-label="Pregunta del agente" aria-busy={busy}
    className="agent-question agent-question--open space-y-4"
    onFocus={event => setTyping(event.target instanceof HTMLInputElement)}
    onBlur={() => setTyping(false)}
    onSubmit={event => { event.preventDefault(); if (complete) void submit(answers); }}>
    {question.questions.map(item => <QuestionField key={item.id} item={item} questionId={question.id}
      answer={answerFor(draft, item.id)} single={single} sending={sending}
      setAnswer={value => setDraft(current => ({ ...current, [item.id]: value }))}
      submit={submit} submitButton={button} />)}
    {(!single || question.questions[0].multiSelect) && <div className="flex justify-end">{button}</div>}
    <AutomaticAnswer question={question} draft={answers} busy={busy} typing={typing} submit={submit} />
  </form>;
}
