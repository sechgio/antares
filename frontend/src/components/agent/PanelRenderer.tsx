import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentType, type KeyboardEvent, type ReactNode, type RefCallback } from 'react';
import { AppWindow, ArrowDown, ArrowRight, ArrowUp, Check, ChevronLeft, ChevronRight, Copy, ExternalLink, ListChecks, Maximize2, Save, Search, Table2, X, type LucideIcon } from 'lucide-react';
import { agentApi, type AgentPanel, type AgentPanelResponse } from '../../api/agentApi';
import { useToast } from '../../hooks/useToast';
import { errorMessage } from '../../utils/errors';
import { DialogSurface } from '../ui/Dialog';
import ErrorBoundary from '../ui/ErrorBoundary';
import Toggle from '../ui/Toggle';
import { PAGE_INLINE_MAX, useAgentPageFrame, type PageAdjustments } from './PageFrame';
import {
  parseChoicePanel,
  parseFormPanel,
  parsePagePanel,
  parseTablePanel,
  type ChoicePanelProps,
  type FormPanelProps,
  type PagePanelProps,
  type TablePanelProps,
} from './panelSchemas';

export type PanelRespond = (panel: AgentPanel, response: AgentPanelResponse) => Promise<void>;
type PanelViewProps<P> = { panel: AgentPanel; props: P; sessionId: string; onRespond: PanelRespond };

const TABLE_PAGE_ROWS = 50;
const TABLE_PREVIEW_ROWS = 8;
const NUMBER = new Intl.NumberFormat('es', { maximumFractionDigits: 2 });
const COLLATOR = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
type FormValues = Record<string, string | number | boolean>;
const formDrafts = new Map<string, FormValues>();

function currentPageColorScheme(): 'light' | 'dark' {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

type Cell = string | number | null;
type TableSort = { column: number; dir: 'asc' | 'desc' } | null;

function compareCells(a: Cell, b: Cell, dir: 'asc' | 'desc'): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  const order = typeof a === 'number' && typeof b === 'number' ? a - b : COLLATOR.compare(String(a), String(b));
  return dir === 'asc' ? order : -order;
}

export function tableTsv(columns: string[], rows: Cell[][]): string {
  const clean = (value: Cell) => (value === null ? '' : String(value).replace(/[\t\r\n]+/g, ' '));
  return [columns, ...rows].map((row) => row.map(clean).join('\t')).join('\n');
}

function PanelFrame({ title, answered, dismissed, onDismiss, form, children }: {
  title: string; answered?: boolean; dismissed?: boolean; onDismiss?: () => void; form?: boolean; children: ReactNode;
}) {
  return <section aria-label={title} data-panel-state={answered ? 'answered' : dismissed ? 'dismissed' : 'open'} data-panel-form={form} className="agent-panel">
    <p className="agent-panel__title">
      {form ? <><ListChecks size={17} aria-hidden="true" /><span>{title}</span></> : title}{answered
      ? <span className="agent-panel__meta"><Check size={12} className="mr-0.5 inline" aria-hidden="true" />Respondido</span>
      : dismissed
        ? <span className="agent-panel__meta">Omitido</span>
        : null}
    {onDismiss && <button type="button" className="agent-panel__dismiss" aria-label={`Omitir ${title}`} title="Seguir sin responder" onClick={onDismiss}>Omitir</button>}</p>
    {children}
  </section>;
}

function shownOptions(options: string[], answered: boolean, chosen: string | null): string[] {
  return answered ? options.filter((option) => option === chosen) : options;
}

function ChoicePanel({ panel, props, onRespond }: PanelViewProps<ChoicePanelProps>) {
  const [pending, setPending] = useState<string | null>(null);
  const [other, setOther] = useState('');
  const answered = panel.status === 'answered';
  const closed = panel.status !== 'open';
  const chosen = panel.response && 'choice' in panel.response ? panel.response.choice : pending;
  const custom = chosen && !props.options.includes(chosen) ? chosen : null;
  const choose = async (choice: string) => {
    setPending(choice);
    try { await onRespond(panel, { choice }); } finally { setPending(null); }
  };
  const shortcuts = !closed && props.options.length <= 9;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = Number(event.key) - 1;
    if (!shortcuts || pending !== null || event.altKey || event.ctrlKey || event.metaKey || !(index >= 0 && index < props.options.length)) return;
    event.preventDefault();
    void choose(props.options[index]);
  };
  const dismiss = closed || pending !== null ? undefined : () => {
    setPending('');
    void onRespond(panel, { dismissed: true }).finally(() => setPending(null));
  };
  return <PanelFrame title={props.prompt} answered={answered} dismissed={panel.status === 'dismissed'} onDismiss={dismiss}>
    <div className="agent-panel__options" onKeyDown={onKeyDown}>
      {shownOptions(props.options, answered, chosen).map((option, index) => <button key={option} type="button" className="agent-panel__option" aria-pressed={chosen === option}
        aria-keyshortcuts={shortcuts ? String(index + 1) : undefined} disabled={closed || pending !== null} onClick={() => void choose(option)}>
        {chosen === option && <Check size={14} aria-hidden="true" />}
        {shortcuts && <kbd aria-hidden="true" className="agent-panel__key">{index + 1}</kbd>}{option}
      </button>)}
      {custom && <button type="button" className="agent-panel__option" aria-pressed="true" disabled>
        <Check size={14} aria-hidden="true" />{custom}
      </button>}
    </div>
    {!closed && <form className="agent-panel__other" onSubmit={(event) => {
      event.preventDefault();
      if (other.trim()) void choose(other.trim());
    }}>
      <input aria-label="Otra respuesta" value={other} maxLength={2000} placeholder="Otra respuesta…" disabled={pending !== null}
        className="agent-panel__input" onChange={(event) => setOther(event.target.value)} />
      <button type="submit" className="agent-panel__tool" aria-label="Enviar otra respuesta" title="Enviar"
        disabled={pending !== null || !other.trim()}><ArrowRight size={14} aria-hidden="true" /></button>
    </form>}
  </PanelFrame>;
}

function FormField({ id, field, value, busy, set }: {
  id: string;
  field: FormPanelProps['fields'][number];
  value: string | number | boolean | undefined;
  busy: boolean;
  set: (name: string, value: string | number | boolean) => void;
}) {
  if (field.type === 'checkbox') {
    return <div className="agent-panel__check">
      <label htmlFor={id}>{field.label}</label>
      <Toggle id={id} checked={value === true} disabled={busy} onChange={(checked) => set(field.name, checked)} />
    </div>;
  }
  const base = { id, value: String(value ?? ''), disabled: busy, required: field.required, className: 'agent-panel__input' };
  function edit(text: string) { set(field.name, field.type === 'number' && text !== '' ? Number(text) : text); }
  return <div className={field.type === 'textarea' ? 'agent-panel__wide' : undefined}>
    <label htmlFor={id} className="agent-panel__label">{field.label}{field.required && <span aria-hidden="true"> *</span>}</label>
    {field.type === 'select'
      ? <select {...base} className="agent-panel__input agent-panel__native-select"
          onChange={(event) => edit(event.target.value)}>
          <option value="" disabled={field.required}>Elige una opción</option>
          {(field.options ?? []).map((option, index) => <option key={index} value={option}>{option}</option>)}
        </select>
      : field.type === 'textarea'
        ? <textarea {...base} rows={3} onChange={(event) => edit(event.target.value)} />
        : <input {...base} type={field.type} step={field.type === 'number' ? 'any' : undefined}
            onChange={(event) => edit(event.target.value)} />}
  </div>;
}

function formReceipt(response: AgentPanel['response']) {
  return response && 'values' in response ? response.values : undefined;
}

function FormPanel({ panel, props, onRespond }: PanelViewProps<FormPanelProps>) {
  const answered = panel.status === 'answered';
  const closed = panel.status !== 'open';
  const draftKey = `${panel.session_id}:${panel.id}`;
  const receipt = formReceipt(panel.response);
  const [values, setValues] = useState<FormValues>(() => receipt ?? formDrafts.get(draftKey) ?? {});
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const formId = useId();
  useEffect(() => {
    if (closed) formDrafts.delete(draftKey);
  }, [closed, draftKey]);
  const set = (name: string, value: string | number | boolean) => {
    const next = { ...values, [name]: value };
    formDrafts.set(draftKey, next);
    setValues(next);
  };
  function requiredField(field: FormPanelProps['fields'][number]) { return field.required && field.type !== 'checkbox'; }
  function missingValue(field: FormPanelProps['fields'][number]) { return !String(values[field.name] ?? '').trim(); }
  const required = props.fields.filter(requiredField);
  const remaining = required.filter(missingValue).length;
  const respond = async (response: AgentPanelResponse) => {
    if (pending.current || closed) return;
    pending.current = true;
    setBusy(true);
    try { await onRespond(panel, response); } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const title = props.title || 'Completa los datos';
  if (panel.status === 'dismissed') {
    return <PanelFrame form title={title} dismissed><p className="agent-panel__note">Seguiste sin completar este formulario.</p></PanelFrame>;
  }
  if (answered) {
    return <PanelFrame form title={title} answered>
      <dl className="agent-panel__summary">
        {props.fields.map((field) => {
          const value = (receipt ?? values)[field.name];
          const shown = field.type === 'checkbox' ? (value === true ? 'Sí' : 'No') : String(value ?? '').trim();
          return <div key={field.name}><dt>{field.label}</dt><dd className={shown ? undefined : 'is-empty'}>{shown || '—'}</dd></div>;
        })}
      </dl>
    </PanelFrame>;
  }
  return <PanelFrame form title={title} onDismiss={busy ? undefined : () => void respond({ dismissed: true })}>
    <form className="agent-panel__fields" aria-label={title} aria-busy={busy}
      onSubmit={(event) => { event.preventDefault(); if (!remaining) void respond({ values }); }}>
      {props.fields.map((field) => <FormField key={field.name} id={`${formId}-${field.name}`}
        field={field} value={values[field.name]} busy={busy} set={set} />)}
      <div className="agent-panel__wide agent-panel__form-footer">
        <span aria-live="polite">{required.length ? `${required.length - remaining} de ${required.length} obligatorios` : 'Todos los campos son opcionales'}</span>
        <button type="submit" className="agent-panel__submit" disabled={busy || remaining > 0}>
          {busy ? 'Enviando…' : props.submit_label || 'Enviar'}<ArrowRight size={14} aria-hidden="true" />
        </button>
      </div>
    </form>
  </PanelFrame>;
}

function PanelViewer({ title, icon: Icon, actions, onClose, children }: {
  title: string; icon: LucideIcon; actions?: ReactNode; onClose: () => void; children: ReactNode;
}) {
  const titleId = useId();
  return <DialogSurface portal onClose={onClose} labelledBy={titleId} className="agent-panel-viewer">
    <header className="agent-panel-viewer__bar">
      <button type="button" className="agent-panel__tool" aria-label="Cerrar vista completa" title="Cerrar (Esc)" onClick={onClose}>
        <X size={16} aria-hidden="true" />
      </button>
      <p id={titleId} className="agent-panel-viewer__title"><Icon size={14} aria-hidden="true" /><span>{title}</span></p>
      <div className="agent-panel-viewer__actions">{actions}</div>
    </header>
    <div className="agent-panel-viewer__body">{children}</div>
  </DialogSurface>;
}

function DataTable({ columns, rows, numeric, limit, sort, onSort }: {
  columns: string[]; rows: Cell[][]; numeric: boolean[]; limit: number; sort: TableSort; onSort: (column: number) => void;
}) {
  return <table>
    <thead><tr>{columns.map((column, cell) => {
      const dir = sort?.column === cell ? sort.dir : null;
      const Arrow = dir === 'desc' ? ArrowDown : ArrowUp;
      return <th key={cell} className={numeric[cell] ? 'is-numeric' : undefined}
        aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : undefined}>
        <button type="button" className="agent-panel__sort" onClick={() => onSort(cell)}>
          {column}<Arrow size={11} aria-hidden="true" className={dir ? undefined : 'is-idle'} />
        </button>
      </th>;
    })}</tr></thead>
    <tbody>{rows.slice(0, limit).map((row, index) => <tr key={index}>
      {columns.map((_, cell) => {
        const value = row[cell];
        return <td key={cell} className={[numeric[cell] && 'is-numeric', value === null && 'is-empty'].filter(Boolean).join(' ') || undefined}>
          {value === null ? '—' : typeof value === 'number' ? NUMBER.format(value) : value}
        </td>;
      })}
    </tr>)}</tbody>
  </table>;
}

export function TablePanel({ props, onCloseFull, paginateInline = false }: {
  props: TablePanelProps; onCloseFull?: () => void; paginateInline?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [full, setFull] = useState(false);
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<TableSort>(null);
  const [copied, setCopied] = useState(false);
  const rows = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('es');
    const filtered = needle ? props.rows.filter((row) => row.some((cell) => String(cell ?? '').toLocaleLowerCase('es').includes(needle))) : props.rows;
    return sort ? [...filtered].sort((a, b) => compareCells(a[sort.column] ?? null, b[sort.column] ?? null, sort.dir)) : filtered;
  }, [props.rows, query, sort]);
  const onSort = (column: number) => {
    setPage(0);
    setSort((current) => current?.column !== column ? { column, dir: 'asc' }
      : current.dir === 'asc' ? { column, dir: 'desc' } : null);
  };
  const copyRows = () => {
    void navigator.clipboard?.writeText(tableTsv(props.columns, rows)).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };
  function copyButton() { return <button type="button" className="agent-panel__tool" aria-label={copied ? 'Filas copiadas' : 'Copiar filas para Excel'}
    title={copied ? 'Copiado' : 'Copiar filas (se pegan en Excel)'} onClick={copyRows}>
    {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
  </button>; }
  const title = props.title || 'Tabla';
  const numeric = useMemo(() => props.columns.map((_, cell) => props.rows.some((row) => typeof row[cell] === 'number')
    && props.rows.every((row) => row[cell] === null || typeof row[cell] === 'number')), [props.columns, props.rows]);
  const lastPage = Math.max(0, Math.ceil(rows.length / TABLE_PAGE_ROWS) - 1);
  const shownPage = Math.min(page, lastPage);
  const start = shownPage * TABLE_PAGE_ROWS;
  const search = <label className="agent-panel__search">
    <Search size={12} aria-hidden="true" />
    <input aria-label="Filtrar filas" value={query} placeholder="Filtrar…" onChange={(event) => { setPage(0); setQuery(event.target.value); }} />
  </label>;
  const empty = rows.length === 0 && <p className="agent-panel__note">Ninguna fila coincide con «{query.trim()}».</p>;
  const count = <span className="agent-panel__meta">{rows.length} de {props.rows.length}</span>;
  function pager() { return lastPage > 0 && <nav aria-label="Paginación de filas" className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="agent-panel__tool" disabled={shownPage === 0}
          aria-label="Filas anteriores" onClick={() => setPage(shownPage - 1)}><ChevronLeft size={14} aria-hidden="true" /></button>
        <span role="status" className="agent-panel__meta">{start + 1}–{Math.min(start + TABLE_PAGE_ROWS, rows.length)} de {rows.length}</span>
        <button type="button" className="agent-panel__tool" disabled={shownPage === lastPage}
          aria-label="Filas siguientes" onClick={() => setPage(shownPage + 1)}><ChevronRight size={14} aria-hidden="true" /></button>
      </nav>; }
  function showViewer() { return !paginateInline && (full || onCloseFull); }
  function showMore() { return !paginateInline && rows.length > TABLE_PREVIEW_ROWS; }
  function tableRows() { return paginateInline ? rows.slice(start, start + TABLE_PAGE_ROWS) : rows; }
  function inlineLimit() { return paginateInline ? TABLE_PAGE_ROWS : TABLE_PREVIEW_ROWS; }
  const viewer = showViewer() && <PanelViewer title={title} icon={Table2} onClose={onCloseFull ?? (() => setFull(false))}>
    <div className="agent-panel-viewer__content">
      <div className="agent-panel__head"><p className="agent-panel__title">{title}{count}</p>{search}{copyButton()}</div>
      <div className="agent-panel__table is-full"><DataTable columns={props.columns} rows={rows.slice(start, start + TABLE_PAGE_ROWS)} numeric={numeric} limit={TABLE_PAGE_ROWS} sort={sort} onSort={onSort} /></div>
      {empty}
      {pager()}
    </div>
  </PanelViewer>;
  if (onCloseFull) return viewer;
  return <section aria-label={title} data-panel-state="open" className="agent-panel">
    <div className="agent-panel__head">
      <p className="agent-panel__title">{title}{count}</p>
      {search}
      {copyButton()}
      {!paginateInline && <button type="button" className="agent-panel__tool" aria-label={`Ver ${title} a pantalla completa`} title="Pantalla completa"
        onClick={() => setFull(true)}><Maximize2 size={14} aria-hidden="true" /></button>}
    </div>
    <div className="agent-panel__table"><DataTable columns={props.columns} rows={tableRows()} numeric={numeric} limit={inlineLimit()} sort={sort} onSort={onSort} /></div>
    {empty}
    {paginateInline && pager()}
    {showMore() && <button type="button" className="agent-panel__more" onClick={() => setFull(true)}>
      Ver las {rows.length} filas<ArrowRight size={14} aria-hidden="true" />
    </button>}
    {viewer}
  </section>;
}

function pagePreview(
  failed: boolean,
  url: string | undefined,
  clipped: boolean,
  clipSeat: RefCallback<HTMLDivElement>,
  onExpand: () => void,
) {
  if (failed) return <p role="status" className="agent-panel__note">Esta versión de la página ya no está disponible.</p>;
  if (!url) return <div className="agent-panel__skeleton" aria-busy="true" />;
  return <div className={`agent-panel__clip${clipped ? ' is-clipped' : ''}`} style={{ maxHeight: PAGE_INLINE_MAX }}>
    <div ref={clipSeat} />
    {clipped && <button type="button" className="agent-panel__more is-floating" onClick={onExpand}>
      Ver todo<Maximize2 size={12} aria-hidden="true" />
    </button>}
  </div>;
}

function PagePanel({ props, sessionId }: PanelViewProps<PagePanelProps>) {
  const { addToast } = useToast();
  const [page, setPage] = useState<{ url: string; sha256?: string; design_current?: boolean }>();
  const [selectedRevision, setSelectedRevision] = useState<{ original: string; sha256?: string }>();
  const [adjustments, setAdjustments] = useState<PageAdjustments>({});
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [clipped, setClipped] = useState(false);
  const [full, setFull] = useState(false);
  const [colorScheme, setColorScheme] = useState<'light' | 'dark'>(() => currentPageColorScheme());
  useEffect(() => {
    const update = () => setColorScheme(currentPageColorScheme());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  const sha256 = selectedRevision?.original === props.sha256 ? selectedRevision.sha256 : props.sha256;
  const request = { session_id: sessionId, artifact_id: props.artifact_id, file_index: 0, sha256, color_scheme: colorScheme } as const;
  useEffect(() => {
    let active = true;
    setPage(undefined);
    setFailed(false);
    setAdjustments({});
    void agentApi.agentArtifactAction({ ...request, action: 'embed' }).then(
      (result) => { if (active) { if (result.url) setPage({ ...result, url: result.url }); else setFailed(true); } },
      () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [sessionId, props.artifact_id, sha256]);
  const url = page?.url;
  const onHeight = useCallback((height: number) => setClipped(height > PAGE_INLINE_MAX), []);
  const { clipSeat, viewerSeat } = useAgentPageFrame(url ?? '', props.title, colorScheme, onHeight,
    page?.design_current ? setAdjustments : undefined);
  const saveAdjustments = async (next: PageAdjustments) => {
    if (!page?.design_current || !page.sha256) return;
    setSaving(true);
    try {
      const result = await agentApi.agentArtifactAction({ ...request, sha256: page.sha256, action: 'save_design_adjustments', adjustments: next });
      if (!result.sha256) throw new Error('El guardado no devolvió la revisión del diseño');
      setSelectedRevision({ original: props.sha256, sha256: result.sha256 });
      addToast({ message: 'Ajustes de diseño guardados', type: 'success' });
    } catch (error) {
      addToast({ message: errorMessage(error, 'No se pudieron guardar los ajustes de diseño'), type: 'error' });
    } finally {
      setSaving(false);
    }
  };
  const saveButton = page?.design_current && Object.keys(adjustments).length > 0 && (
    <button type="button" className="agent-panel__tool" aria-label="Guardar ajustes" title="Guardar ajustes" disabled={saving}
      onClick={() => void saveAdjustments(adjustments)}><Save size={14} aria-hidden="true" /></button>
  );
  const openWindow = async () => {
    try { await agentApi.agentArtifactAction({ ...request, action: 'open' }); } catch (error) {
      addToast({ message: errorMessage(error, 'No se pudo abrir la página'), type: 'error' });
    }
  };
  return <section aria-label={`Página ${props.title}`} className="agent-panel agent-panel__page">
    {url && <div className="agent-panel__toolbar">
      {!full && saveButton}
      {page?.design_current === false && <button type="button" className="agent-panel__more"
        onClick={() => setSelectedRevision({ original: props.sha256 })}>Abrir versión actual</button>}
      <button type="button" className="agent-panel__tool" aria-label={`Abrir página ${props.title} en vista completa`} title="Pantalla completa"
        onClick={() => setFull(true)}><Maximize2 size={14} aria-hidden="true" /></button>
    </div>}
    {pagePreview(failed, url, clipped, clipSeat, () => setFull(true))}
    {full && url && <PanelViewer title={props.title} icon={AppWindow} onClose={() => setFull(false)}
      actions={<>{saveButton}<button type="button" className="agent-panel__tool" aria-label="Abrir en una ventana aparte" title="Abrir en una ventana aparte"
        onClick={() => void openWindow()}><ExternalLink size={16} aria-hidden="true" /></button></>}>
      <div ref={viewerSeat} className="agent-panel-viewer__content agent-panel-viewer__content--page" />
    </PanelViewer>}
  </section>;
}

function entry<P>(parse: (input: unknown) => P | null, View: ComponentType<PanelViewProps<P>>) {
  return (panel: AgentPanel, context: Omit<PanelViewProps<unknown>, 'panel' | 'props'>) => {
    const props = parse(panel.props);
    return props ? <View panel={panel} props={props} {...context} /> : null;
  };
}

const PANELS: Record<string, ReturnType<typeof entry>> = {
  choice: entry(parseChoicePanel, ChoicePanel),
  form: entry(parseFormPanel, FormPanel),
  table: entry(parseTablePanel, TablePanel),
  page: entry(parsePagePanel, PagePanel),
};

export default function PanelRenderer({ panel, sessionId, onRespond }: { panel: AgentPanel; sessionId: string; onRespond: PanelRespond }) {
  const [attempt, setAttempt] = useState(0);
  const render = Object.prototype.hasOwnProperty.call(PANELS, panel.type) ? PANELS[panel.type] : undefined;
  const view = render?.(panel, { sessionId, onRespond });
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
