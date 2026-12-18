import { useMemo, useState, type ChangeEvent } from 'react';
import { ArrowDown, ArrowRight, ArrowUp, ChevronLeft, ChevronRight, Maximize2, Search, Table2 } from 'lucide-react';
import { cn } from '../../lib/utils';
import { useCopy } from './CopyButton';
import { PanelTool, PanelViewer } from './PanelViewer';
import type { TablePanelProps } from './panelSchemas';

const PAGE = 50;
const PREVIEW = 8;
const numberFormat = new Intl.NumberFormat('es', { maximumFractionDigits: 2 });
const collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
type Cell = TablePanelProps['rows'][number][number];
const ordering = {
  none: { aria: undefined, icon: ArrowUp, style: 'is-idle', next: 'ascending' },
  ascending: { aria: 'ascending', icon: ArrowUp, style: undefined, next: 'descending', sign: 1 },
  descending: { aria: 'descending', icon: ArrowDown, style: undefined, next: undefined, sign: -1 },
} as const;
type Sort = { column: number; direction: 'ascending' | 'descending' };

const cellText = (value: Cell) => String(value ?? '');

function compare(a: Cell | undefined, b: Cell | undefined, sign: 1 | -1) {
  if (a == null || b == null) return Number(a == null) - Number(b == null);
  const order = typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(String(a), String(b));
  return order * sign;
}

export function tableTsv(columns: string[], rows: Cell[][]): string {
  const clean = (value: Cell) => cellText(value).replace(/[\t\r\n]+/g, ' ');
  return [columns, ...rows].map((row) => row.map(clean).join('\t')).join('\n');
}

type Props = { props: TablePanelProps; onCloseFull?: () => void; paginateInline?: boolean };

export function TablePanel({ props, onCloseFull, paginateInline }: Props) {
  const { columns, rows } = props;
  const title = props.title || 'Tabla';
  const [query, setQuery] = useState('');
  const [full, setFull] = useState(false);
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<Sort>();
  const { copied, copy, Icon, error } = useCopy();
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('es');
    const matchesCell = (cell: Cell) => cellText(cell).toLocaleLowerCase('es').includes(needle);
    const matches = needle ? rows.filter((row) => row.some(matchesCell)) : rows;
    if (!sort) return matches;
    const { column, direction } = sort;
    return [...matches].sort((a, b) => compare(a[column], b[column], ordering[direction].sign));
  }, [rows, query, sort]);
  const columnClass = useMemo(() => {
    function numericColumn(_: string, i: number) {
      const isNumber = (row: Cell[]) => typeof row[i] === 'number';
      const numeric = rows.some(isNumber) && rows.every((row) => row[i] === null || isNumber(row));
      return numeric ? 'is-numeric' : undefined;
    }
    return columns.map(numericColumn);
  }, [columns, rows]);
  function filter(event: ChangeEvent<HTMLInputElement>) {
    setPage(0);
    setQuery(event.target.value);
  }
  const count = filtered.length;
  const last = Math.max(0, Math.ceil(count / PAGE) - 1);
  const current = Math.min(last, page);
  const start = current * PAGE;
  const previous = () => setPage(current - 1);
  const nextPage = () => setPage(current + 1);
  const expand = () => setFull(true);
  const expandLabel = `Ver ${title} a pantalla completa`;
  const copyTool = copied
    ? { label: 'Filas copiadas', title: 'Copiado' }
    : { label: 'Copiar filas para Excel', title: 'Copiar filas (se pegan en Excel)' };
  function header(title: string, i: number) {
    const { icon: Arrow, next, aria, style } = ordering[sort?.column === i ? sort.direction : 'none'];
    function orderBy() {
      setPage(0);
      setSort(next && { column: i, direction: next });
    }
    return (
      <th key={i} className={columnClass[i]} aria-sort={aria}>
        <button type="button" className="agent-panel__sort" onClick={orderBy}>
          {title}
          <Arrow size={11} aria-hidden="true" className={style} />
        </button>
      </th>
    );
  }
  function renderRow(row: Cell[], key: number) {
    function cell(column: string | undefined, i: number) {
      const value = row[i];
      const style = cn(column, value === null && 'is-empty');
      const text = typeof value === 'number' ? numberFormat.format(value) : value;
      return (
        <td key={i} className={style}>
          {value === null ? '—' : text}
        </td>
      );
    }
    return <tr key={key}>{columnClass.map(cell)}</tr>;
  }
  function content(mode: 'preview' | 'inline' | 'full') {
    const preview = mode === 'preview';
    const visible = preview ? filtered.slice(0, PREVIEW) : filtered.slice(start, start + PAGE);
    return (
      <>
        <div className="agent-panel__head">
          <p className="agent-panel__title">
            {title}
            <span className="agent-panel__meta">{`${count} de ${rows.length}`}</span>
          </p>
          <label className="agent-panel__search">
            <Search size={12} aria-hidden="true" />
            <input aria-label="Filtrar filas" value={query} placeholder="Filtrar…" onChange={filter} />
          </label>
          <PanelTool icon={Icon} {...copyTool} onClick={() => copy(tableTsv(columns, filtered))} />
          {preview && <PanelTool icon={Maximize2} label={expandLabel} title="Pantalla completa" onClick={expand} />}
        </div>
        {mode === 'preview' && full ? null : error}
        <div className={mode === 'full' ? 'agent-panel__table is-full' : 'agent-panel__table'}>
          <table>
            <thead>
              <tr>{columns.map(header)}</tr>
            </thead>
            <tbody>{visible.map(renderRow)}</tbody>
          </table>
        </div>
        {count === 0 && <p className="agent-panel__note">Ninguna fila coincide con «{query.trim()}».</p>}
        {!preview && last > 0 && (
          <nav aria-label="Paginación de filas" className="mt-2 flex flex-wrap items-center gap-2">
            <PanelTool icon={ChevronLeft} disabled={current === 0} label="Filas anteriores" onClick={previous} />
            <span role="status" className="agent-panel__meta">
              {start + 1}–{start + visible.length} de {count}
            </span>
            <PanelTool icon={ChevronRight} disabled={current === last} label="Filas siguientes" onClick={nextPage} />
          </nav>
        )}
        {preview && count > PREVIEW && (
          <button type="button" className="agent-panel__more" onClick={expand}>
            Ver las {count} filas
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        )}
      </>
    );
  }
  const viewer = !paginateInline && (full || onCloseFull) && (
    <PanelViewer title={title} icon={Table2} onClose={onCloseFull ?? (() => setFull(false))}>
      <div className="agent-panel-viewer__content">{content('full')}</div>
    </PanelViewer>
  );
  if (onCloseFull) return viewer;
  return (
    <section aria-label={title} data-panel-state="open" className="agent-panel">
      {content(paginateInline ? 'inline' : 'preview')}
      {viewer}
    </section>
  );
}
