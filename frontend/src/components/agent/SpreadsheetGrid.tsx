import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { AgentCellStyle, AgentSheetPage } from '../../api/agentApi';
import Button from '../ui/Button';
import './agent.css';

// The sheet keeps Excel's own light palette in every app theme so file colors read as they do in Excel.
const GRIDLINE = '1px solid #e1e1e1';
const HEADER_LINE = '#d4d4d4';
const DEFAULT_ROW_PX = 20;
const DEFAULT_FONT_PX = 14.67;
const FILLER_COLUMN_PX = 64;
const MIN_SHEET_PX = 1400;
const MIN_SHEET_ROWS = 40;
const LOAD_AHEAD_PX = 600;
const PLAIN: AgentCellStyle = {};

type Cell = { text: string; style: AgentCellStyle };
type Row = { number: number; height: number | null; cells: Cell[] };
type Span = { rowSpan: number; colSpan: number };

export function columnName(index: number): string {
  let name = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26))
    name = String.fromCharCode(65 + ((value - 1) % 26)) + name;
  return name;
}

function toRows(page: AgentSheetPage): Row[] {
  return page.rows.map((row, index) => ({
    number: page.row_start + index,
    height: page.heights?.[index] ?? null,
    cells: row.map((text, col) => ({ text, style: page.palette?.[page.styles?.[index]?.[col] ?? 0] ?? PLAIN })),
  }));
}

function fittedWidths(rows: Row[], count: number): number[] {
  return Array.from({ length: count }, (_, col) =>
    Math.min(320, Math.max(64, ...rows.map((row) => Math.round((row.cells[col]?.text.length ?? 0) * 7.5 + 12)))),
  );
}

function mergeSpans(pages: AgentSheetPage[], columns: number) {
  const anchors = new Map<string, Span>();
  const covered = new Set<string>();
  for (const [top, left, bottom, right] of pages.flatMap((page) => page.merges ?? [])) {
    const last = Math.min(right, columns - 1);
    anchors.set(`${top}:${left}`, { rowSpan: bottom - top + 1, colSpan: last - left + 1 });
    for (let row = top; row <= bottom; row++) {
      for (let col = left; col <= last; col++) if (row !== top || col !== left) covered.add(`${row}:${col}`);
    }
  }
  return { anchors, covered };
}

function edgeFill(style: AgentCellStyle | undefined) {
  return style?.bg ? `1px solid ${style.bg}` : undefined;
}

export default function SpreadsheetGrid({
  first,
  loadPage,
}: {
  first: AgentSheetPage;
  loadPage: (page: number) => Promise<AgentSheetPage>;
}) {
  const [pages, setPages] = useState([first]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const done = pages.length >= first.pages;

  const loadMore = () => {
    const element = scrollRef.current;
    if (done || loading || failed || !element) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight > LOAD_AHEAD_PX) return;
    const next = pages.length;
    setLoading(true);
    loadPage(next)
      .then((page) => setPages((current) => (current.length === next ? [...current, page] : current)))
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  };
  // Keep filling until the sheet overflows the viewport; scrolling takes over from there.
  useEffect(loadMore);

  const rows = useMemo(() => pages.flatMap(toRows), [pages]);
  const columns = first.columns?.length ?? Math.max(0, ...first.rows.map((row) => row.length));
  const widths = useMemo(() => first.columns ?? fittedWidths(rows, columns), [first.columns, rows, columns]);
  const { anchors, covered } = useMemo(() => mergeSpans(pages, columns), [pages, columns]);
  const dataWidth = widths.reduce((sum, width) => sum + width, 0);
  const fillers = Math.max(0, Math.ceil((MIN_SHEET_PX - dataWidth) / FILLER_COLUMN_PX));
  const lastRow = rows[rows.length - 1]?.number ?? 0;
  const fillerRows = done ? Math.max(0, MIN_SHEET_ROWS - lastRow) : 0;
  const gutter = Math.max(32, String(lastRow + fillerRows).length * 8 + 16);
  const cellAt = (row: number, col: number) => rows[row - (rows[0]?.number ?? 1)]?.cells[col];

  const header =
    'sticky top-0 bg-[var(--agent-sheet-header)] px-1 text-center text-xs font-normal text-[var(--agent-sheet-muted)]';
  const headerShadow = { boxShadow: `inset -1px -1px 0 ${HEADER_LINE}`, height: DEFAULT_ROW_PX };
  const gutterCell =
    'sticky left-0 z-[5] bg-[var(--agent-sheet-header)] px-1 text-center text-xs font-normal tabular-nums text-[var(--agent-sheet-muted)]';

  return (
    <div
      ref={scrollRef}
      onScroll={loadMore}
      className="agent-spreadsheet custom-scrollbar min-h-0 flex-1 overflow-auto bg-[var(--agent-sheet-paper)]"
    >
      <table
        aria-label="Hoja de cálculo"
        className="text-[var(--agent-sheet-ink)]"
        style={{
          tableLayout: 'fixed',
          borderCollapse: 'separate',
          borderSpacing: 0,
          width: gutter + dataWidth + fillers * FILLER_COLUMN_PX,
          fontFamily: "'Aptos Narrow', Calibri, Carlito, 'Segoe UI', sans-serif",
          fontSize: DEFAULT_FONT_PX,
        }}
      >
        <colgroup>
          <col style={{ width: gutter }} />
          {widths.map((width, col) => (
            <col key={col} style={{ width }} />
          ))}
          {Array.from({ length: fillers }, (_, col) => (
            <col key={`f${col}`} style={{ width: FILLER_COLUMN_PX }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th scope="col" className={`${header} left-0 z-20`} style={headerShadow}>
              <span className="sr-only">Fila</span>
            </th>
            {Array.from({ length: columns + fillers }, (_, col) => (
              <th
                key={col}
                scope="col"
                className={`${header} z-10 overflow-hidden`}
                style={widths[col] === 0 ? { padding: 0 } : headerShadow}
              >
                {widths[col] === 0 ? '' : columnName(col)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            if (row.height === 0) return null;
            const height = row.height ?? DEFAULT_ROW_PX;
            const cells = [];
            for (let col = 0; col < columns; col++) {
              const key = `${row.number}:${col}`;
              if (covered.has(key)) continue;
              const { text, style } = row.cells[col] ?? { text: '', style: PLAIN };
              const merged = anchors.get(key);
              let colSpan = merged?.colSpan ?? 1;
              if (!merged && text && !style.wrap && !style.num && (style.align ?? 'left') === 'left' && !style.br) {
                // Like Excel, text spills into the empty cells to its right instead of being cut.
                const needed = text.length * (style.size ?? DEFAULT_FONT_PX) * 0.52 + 8;
                let reach = widths[col];
                while (needed > reach && col + colSpan < columns) {
                  const nextKey = `${row.number}:${col + colSpan}`;
                  const next = row.cells[col + colSpan];
                  if (
                    next?.text ||
                    next?.style.bg ||
                    next?.style.bl ||
                    next?.style.br ||
                    covered.has(nextKey) ||
                    anchors.has(nextKey)
                  )
                    break;
                  reach += widths[col + colSpan];
                  colSpan++;
                }
              }
              const rowSpan = merged?.rowSpan ?? 1;
              const rightCell = cellAt(row.number, col + colSpan);
              const belowCell = cellAt(row.number + rowSpan, col);
              const edge = row.cells[col + colSpan - 1]?.style ?? style;
              const hidden = widths[col] === 0 && colSpan === 1;
              const css: CSSProperties = hidden
                ? { padding: 0, border: 'none' }
                : {
                    background: style.bg,
                    color: style.color,
                    fontSize: style.size,
                    fontWeight: style.b ? 700 : undefined,
                    fontStyle: style.i ? 'italic' : undefined,
                    textDecoration:
                      [style.u && 'underline', style.s && 'line-through'].filter(Boolean).join(' ') || undefined,
                    textAlign: style.align ?? (style.num ? 'right' : 'left'),
                    verticalAlign: style.valign ?? 'bottom',
                    whiteSpace: style.wrap ? 'pre-wrap' : 'pre',
                    overflow: 'hidden',
                    padding: '0 4px',
                    height,
                    borderRight:
                      edge.br ?? rightCell?.style.bl ?? edgeFill(style) ?? edgeFill(rightCell?.style) ?? GRIDLINE,
                    borderBottom:
                      style.bb ?? belowCell?.style.bt ?? edgeFill(style) ?? edgeFill(belowCell?.style) ?? GRIDLINE,
                    borderLeft: col === 0 ? style.bl : undefined,
                    borderTop: row.number === 1 ? style.bt : undefined,
                  };
              cells.push(
                <td
                  key={col}
                  colSpan={colSpan > 1 ? colSpan : undefined}
                  rowSpan={rowSpan > 1 ? rowSpan : undefined}
                  title={!hidden && text.length > 24 ? text : undefined}
                  style={css}
                >
                  {hidden ? '' : text}
                </td>,
              );
              col += colSpan - 1;
            }
            return (
              <tr key={row.number}>
                <th scope="row" className={gutterCell} style={{ ...headerShadow, height }}>
                  {row.number}
                </th>
                {cells}
                {Array.from({ length: fillers }, (_, col) => (
                  <td key={`f${col}`} style={{ borderRight: GRIDLINE, borderBottom: GRIDLINE, height }} />
                ))}
              </tr>
            );
          })}
          {Array.from({ length: fillerRows }, (_, index) => (
            <tr key={`f${index}`} aria-hidden="true">
              <th className={gutterCell} style={headerShadow}>
                {lastRow + index + 1}
              </th>
              {Array.from({ length: columns + fillers }, (_, col) => (
                <td
                  key={col}
                  style={
                    widths[col] === 0
                      ? { padding: 0 }
                      : { borderRight: GRIDLINE, borderBottom: GRIDLINE, height: DEFAULT_ROW_PX }
                  }
                />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {loading && (
        <p role="status" className="sticky left-0 p-3 text-sm text-[var(--agent-sheet-muted)]">
          Cargando filas…
        </p>
      )}
      {failed && (
        <div role="alert" className="sticky left-0 flex items-center gap-3 p-3 text-sm text-[var(--agent-sheet-muted)]">
          No se pudieron cargar más filas.
          <Button size="sm" variant="secondary" onClick={() => setFailed(false)}>
            Reintentar
          </Button>
        </div>
      )}
      {done && first.truncated && (
        <p className="sticky left-0 p-3 text-sm text-[var(--agent-sheet-muted)]">
          La vista previa muestra solo una parte de esta hoja por su tamaño.
        </p>
      )}
    </div>
  );
}
