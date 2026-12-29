import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { ArrowRight, Check, ListChecks } from 'lucide-react';
import type { AgentPanel, AgentPanelResponse } from '../../api/agentApi';
import ErrorBoundary from '../ui/ErrorBoundary';
import Toggle from '../ui/Toggle';
import { PagePanel } from './PageFrame';
import { TablePanel } from './TablePanel';
import { parsePanel, type ChoicePanelProps, type FormPanelProps } from './panelSchemas';
import LivingUiCard from './LivingUiCard';
import { errorMessage } from '../../utils/errors';

export { TablePanel, tableTsv } from './TablePanel';
export type PanelRespond = (panel: AgentPanel, response: AgentPanelResponse) => Promise<void>;
type ReplyProps = { panel: AgentPanel; onRespond: PanelRespond };
type Field = FormPanelProps['fields'][number];
type Values = Extract<AgentPanelResponse, { values: unknown }>['values'];
const formDrafts = new Map<string, Values>();

function useReply({ panel, onRespond }: ReplyProps, title: string, form?: boolean) {
  const [pending, setPending] = useState<AgentPanelResponse | null>(null);
  const [error, setError] = useState('');
  const sending = useRef(false);
  const closed = panel.status !== 'open';
  const retryResponse = panel.delivery_pending ? panel.response : null;
  async function send(response: AgentPanelResponse) {
    if ((closed && response !== retryResponse) || sending.current) return;
    sending.current = true;
    setPending(response);
    setError('');
    try { await onRespond(panel, response); }
    catch (err) { setError(errorMessage(err, 'No se pudo enviar tu respuesta')); }
    finally { sending.current = false; setPending(null); }
  }
  const disabled = closed || pending !== null;
  function formAction(valid: boolean, response: AgentPanelResponse) {
    const blocked = disabled || !valid;
    const onSubmit = (event: FormEvent) => { event.preventDefault(); if (!blocked) void send(response); };
    return { blocked, onSubmit };
  }
  const frame = (children: ReactNode) => <PanelFrame title={title} status={panel.status} deliveryPending={Boolean(retryResponse)} form={form}
    onDismiss={disabled ? undefined : () => void send({ dismissed: true })}>
    {children}
    {pending && <p role="status" className="agent-panel__note">Enviando respuesta…</p>}
    {error && (!closed || retryResponse) && <p role="alert" className="agent-panel__note">{error}</p>}
    {retryResponse && <button type="button" className="agent-panel__more" disabled={pending !== null}
      onClick={() => void send(retryResponse)}>Reintentar entrega</button>}
  </PanelFrame>;
  return { send, formAction, disabled, closed, response: panel.response ?? pending, frame };
}

const statusLabel = {
  open: null,
  answered: <span className="agent-panel__meta"><Check size={12} className="mr-0.5 inline" aria-hidden="true" />Respondido</span>,
  dismissed: <span className="agent-panel__meta">Omitido</span>,
};

function PanelFrame({ title, status = 'open', deliveryPending, onDismiss, form, children }: {
  title: string; status?: AgentPanel['status']; deliveryPending?: boolean; onDismiss?: () => void; form?: boolean; children: ReactNode;
}) {
  return <section aria-label={title} data-panel-state={status} data-panel-form={form} className="agent-panel">
    <p className="agent-panel__title">
      {form ? <><ListChecks size={17} aria-hidden="true" /><span>{title}</span></> : title}
      {deliveryPending ? <span className="agent-panel__meta">Entrega pendiente</span> : statusLabel[status]}
      {onDismiss && <button type="button" className="agent-panel__dismiss" aria-label={`Omitir ${title}`} title="Seguir sin responder" onClick={onDismiss}>Omitir</button>}
    </p>
    {children}
  </section>;
}

function ChoicePanel({ props: { options, prompt }, ...reply }: ReplyProps & { props: ChoicePanelProps }) {
  const { send, formAction, response, disabled, closed, frame } = useReply(reply, prompt);
  const [other, setOther] = useState('');
  const chosen = response && 'choice' in response ? response.choice : null;
  const visible = reply.panel.status === 'answered' ? options.filter(option => option === chosen) : options;
  const shortcuts = !closed && options.length <= 9;
  const choose = (choice: string) => void send({ choice });
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.repeat || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const option = options[Number(event.key) - 1];
    if (!option) return;
    event.preventDefault();
    choose(option);
  }
  const choice = other.trim();
  const { blocked, onSubmit } = formAction(Boolean(choice), { choice });
  function button(option: string, inactive: boolean, shortcut?: string) {
    return <button key={option} type="button" className="agent-panel__option" aria-pressed={chosen === option}
      aria-keyshortcuts={shortcut} disabled={inactive} onClick={() => choose(option)}>
      {chosen === option && <Check size={14} aria-hidden="true" />}
      {shortcut && <kbd aria-hidden="true" className="agent-panel__key">{shortcut}</kbd>}{option}
    </button>;
  }
  return frame(<>
    <div className="agent-panel__options" onKeyDown={shortcuts && !disabled ? onKeyDown : undefined}>
      {visible.map((option, i) => button(option, disabled, shortcuts ? String(i + 1) : undefined))}
      {chosen && !options.includes(chosen) && button(chosen, true)}
    </div>
    {!closed && <form className="agent-panel__other" onSubmit={onSubmit}>
      <input aria-label="Otra respuesta" value={other} maxLength={2000} placeholder="Otra respuesta…" disabled={disabled}
        className="agent-panel__input" onChange={(event) => setOther(event.target.value)} />
      <button type="submit" className="agent-panel__tool" aria-label="Enviar otra respuesta" title="Enviar"
        disabled={blocked}><ArrowRight size={14} aria-hidden="true" /></button>
    </form>}
  </>);
}

const fieldText = (value?: Values[string]) => String(value ?? '');

function FormPanel({ props, ...reply }: ReplyProps & { props: FormPanelProps }) {
  const { panel } = reply;
  const title = props.title || 'Completa los datos';
  const { formAction, closed, disabled, frame } = useReply(reply, title, true);
  const key = `${panel.session_id}:${panel.id}`;
  const receipt = panel.response && 'values' in panel.response ? panel.response.values : undefined;
  const [values, setValues] = useState(() => receipt ?? formDrafts.get(key) ?? {});
  const id = useId();
  useEffect(() => { if (closed) formDrafts.delete(key); }, [closed, key]);
  function field({ type, name, label, required, options }: Field) {
    const inputId = `${id}-${name}`;
    const value = values[name];
    function set(value: Values[string]) {
      const next = { ...values, [name]: value };
      formDrafts.set(key, next);
      setValues(next);
    }
    if (type === 'checkbox') return <div key={name} className="agent-panel__check">
      <label htmlFor={inputId}>{label}</label>
      <Toggle id={inputId} checked={value === true} disabled={disabled} onChange={set} />
    </div>;
    function onChange(event: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) {
      const text = event.target.value;
      set(type === 'number' && text !== '' ? Number(text) : text);
    }
    const input = { id: inputId, value: fieldText(value), disabled, required, onChange, className: 'agent-panel__input' };
    return <div key={name} className={type === 'textarea' ? 'agent-panel__wide' : undefined}>
      <label htmlFor={inputId} className="agent-panel__label">{label}{required && <span aria-hidden="true"> *</span>}</label>
      {type === 'select'
        ? <select {...input} className="agent-panel__input agent-panel__native-select">
            <option value="" disabled={required}>Elige una opción</option>
            {options?.map((option, index) => <option key={index} value={option}>{option}</option>)}
          </select>
        : type === 'textarea' ? <textarea {...input} rows={3} />
        : <input {...input} type={type} step={type === 'number' ? 'any' : undefined} />}
    </div>;
  }
  if (panel.status === 'dismissed') return frame(<p className="agent-panel__note">Seguiste sin completar este formulario.</p>);
  if (panel.status === 'answered') return frame(<dl className="agent-panel__summary">
    {props.fields.map(({ name, label, type }) => {
      const value = (receipt ?? values)[name];
      const shown = type === 'checkbox' ? (value === true ? 'Sí' : 'No') : fieldText(value).trim();
      return <div key={name}><dt>{label}</dt><dd className={shown ? undefined : 'is-empty'}>{shown || '—'}</dd></div>;
    })}
  </dl>);
  const required = props.fields.filter((field) => field.required && field.type !== 'checkbox');
  const remaining = required.filter(({ name }) => !fieldText(values[name]).trim()).length;
  const { blocked, onSubmit } = formAction(!remaining, { values });
  return frame(<form className="agent-panel__fields" aria-label={title} aria-busy={disabled} onSubmit={onSubmit}>
    {props.fields.map(field)}
    <div className="agent-panel__wide agent-panel__form-footer">
      <span aria-live="polite">{required.length ? `${required.length - remaining} de ${required.length} obligatorios` : 'Todos los campos son opcionales'}</span>
      <button type="submit" className="agent-panel__submit" disabled={blocked}>
        {disabled ? 'Enviando…' : props.submit_label || 'Enviar'}<ArrowRight size={14} aria-hidden="true" />
      </button>
    </div>
  </form>);
}

function panelView(panel: AgentPanel, sessionId: string, onRespond: PanelRespond): ReactElement | null {
  const parsed = parsePanel(panel);
  if (!parsed) return null;
  switch (parsed.type) {
    case 'choice': return <ChoicePanel panel={panel} props={parsed.props} onRespond={onRespond} />;
    case 'form': return <FormPanel panel={panel} props={parsed.props} onRespond={onRespond} />;
    case 'table': return <TablePanel props={parsed.props} />;
    case 'page':
      if (!parsed.props.living_ui) return <PagePanel props={parsed.props} sessionId={sessionId} />;
      if (panel.session_id !== sessionId) return <p role="alert">Esta tarjeta pertenece a otra conversación.</p>;
      return <LivingUiCard key={JSON.stringify([sessionId, panel.id, parsed.props.sha256])}
        sessionId={sessionId} panelId={panel.id} page={parsed.props} flags={parsed.props.living_ui} />;
  }
}

export default function PanelRenderer({ panel, sessionId, onRespond }: ReplyProps & { sessionId: string }) {
  const [attempt, setAttempt] = useState(0);
  const view = panelView(panel, sessionId, onRespond);
  if (view) return <div id={`agent-panel-${panel.id}`}><ErrorBoundary key={attempt} view="agent-panel" fallback={
    <PanelFrame title="No se pudo mostrar el panel">
      <button className="agent-panel__more" type="button" onClick={() => setAttempt((current) => current + 1)}>Reintentar</button>
    </PanelFrame>
  }>{view}</ErrorBoundary></div>;
  return <PanelFrame title="No se pudo mostrar el panel">
    <details className="agent-panel__fallback">
      <summary>El agente envió datos con un formato no compatible. Ver datos</summary>
      <pre>{JSON.stringify({ type: panel.type, props: panel.props }, null, 2)}</pre>
    </details>
  </PanelFrame>;
}
