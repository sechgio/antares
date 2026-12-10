import { lazy, memo, Suspense, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, Maximize2 } from 'lucide-react';
import { writeClipboard } from './CopyButton';
import Button from '../ui/Button';
import MarkdownCodeBlock from './MarkdownCodeBlock';
import MarkdownList from './MarkdownList';
import MarkdownLink, { bareUrlLabel } from './MarkdownLink';
import { TablePanel } from './PanelRenderer';
import ErrorBoundary from '../ui/ErrorBoundary';
import { httpsSource, NO_REFERENCES, referencesIn } from './markdownSyntax';
import { parseBlocks, splitMarkdownBlocks, visibleBlocks, type Block } from './markdownBlocks';
import { FilePreviewContext, localPreviewResource } from './filePreviewContext';

const OpenUiEditView = lazy(() => import('./OpenUiEditView'));
const OpenUiDashboardView = lazy(() => import('./OpenUiDashboardView'));
const ChatVisual = lazy(() => import('./ChatVisual'));
const VISUAL_LABELS: Record<string, string> = { chart: 'gráfico', svg: 'ilustración', html: 'interfaz', mermaid: 'diagrama', openui: 'panel de resumen', 'openui-edit': 'cambio de interfaz' };

function VisualPlaceholder({ lang }: { lang: string }) {
  return (
    <div
      role="status"
      className="w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
    >
      <p className="border-b border-[var(--border-subtle)] px-4 py-2.5 text-sm text-[var(--text-muted)]">
        Generando {VISUAL_LABELS[lang]}…
      </p>
      <div className="flex h-[188px] items-end gap-2 px-4 pb-4 pt-3.5 motion-safe:animate-pulse" aria-hidden="true">
        {[45, 70, 55, 85, 40, 65].map((height, i) => (
          <span
            key={i}
            className="flex-1 rounded-t-sm bg-[color:color-mix(in_srgb,var(--text-primary)_7%,transparent)]"
            style={{ height: `${height}%` }}
          />
        ))}
      </div>
    </div>
  );
}

const INLINE =
  /(`[^`\n]+`|~~[^~\n]+~~|\*\*(?:\*[^*\n]+\*|[^*\n])+\*\*|(?<![\p{L}\p{N}_])__[^_\n]+__(?![\p{L}\p{N}_])|\*[^*\n]+\*|(?<![\p{L}\p{N}_])_[^_\n]+_(?![\p{L}\p{N}_])|\[[^\]\n]+\](?:\((?:<[^>\n]+>|[^)\s]+)\)|\[[^\]\n]*\])|https:\/\/[^\s<>`]*[^\s<>`.,;:!?'")\]*_~]|(?<![\p{L}\p{N}_@./:-])(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+(?:com|net|org|tv|io|app|dev|ai|gg|vip|info|edu|gov|es|mx|ar|cl|pe|co|uk|de|fr)(?![\p{L}\p{N}_@-])(?:\/[^\s<>`]*[^\s<>`.,;:!?'")\]*_~])?)/gu;

const LINK_REFERENCE = /\[([^\]\n]+)\]\[([^\]\n]*)\]/;

function renderReferenceLink(token: string, key: string, onPreview: ((resource: string) => void) | null,
  references: ReadonlyMap<string, string>): ReactNode {
  const label = token.slice(1, token.indexOf(']'));
  const reference = LINK_REFERENCE.exec(token);
  const href = reference ? references.get((reference[2] || reference[1]).toLowerCase()) : token.slice(token.indexOf('](') + 2, -1);
  if (!href) return token;
  const resource = localPreviewResource(href);
  const external = httpsSource(href);
  return (
    resource && onPreview ? (
      <Button
        key={key}
        variant="none"
        size="none"
        className="max-w-full text-left underline decoration-dotted underline-offset-2"
        title={href}
        aria-label={`Previsualizar ${label}`}
        onClick={() => onPreview(resource)}
      >
        {label}
      </Button>
    ) : external ? (
      <MarkdownLink key={key} href={external} label={label} />
    ) : (
      <span key={key} className="underline decoration-dotted underline-offset-2" title={href}>
        {label}
      </span>
    )
  );
}

function inline(text: string, keyPrefix: string, onPreview: ((resource: string) => void) | null,
  references: ReadonlyMap<string, string>): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(INLINE)) {
    const token = match[0];
    const start = match.index ?? 0;
    if (start > last) out.push(text.slice(last, start));
    const key = `${keyPrefix}-${index++}`;
    if (token.startsWith('`')) {
      const value = token.slice(1, -1);
      const resource = localPreviewResource(value);
      const code = (
        <code className="rounded-md bg-[color:color-mix(in_srgb,var(--text-primary)_8%,transparent)] px-1 py-px font-mono text-sm">
          {value}
        </code>
      );
      out.push(
        resource && onPreview ? (
          <Button
            key={key}
            variant="none"
            size="none"
            className="max-w-full text-left"
            aria-label={`Previsualizar ${value}`}
            onClick={() => onPreview(resource)}
          >
            {code}
          </Button>
        ) : (
          <span key={key}>{code}</span>
        ),
      );
    } else if (token.startsWith('~~')) {
      out.push(
        <del key={key} className="text-[var(--text-muted)]">
          {token.slice(2, -2)}
        </del>,
      );
    } else if (token.startsWith('**') || token.startsWith('__')) {
      out.push(
        <strong key={key} className="font-semibold">
          {inline(token.slice(2, -2), key, onPreview, references)}
        </strong>,
      );
    } else if (token.startsWith('[')) {
      out.push(renderReferenceLink(token, key, onPreview, references));
    } else if (token.startsWith('https://')) {
      const external = httpsSource(token);
      out.push(external ? <MarkdownLink key={key} href={external} label={bareUrlLabel(external)} /> : token);
    } else if (/^[a-zA-Z0-9]/.test(token)) {
      const external = httpsSource(`https://${token}`);
      out.push(external ? <MarkdownLink key={key} href={external} label={token} /> : token);
    } else {
      out.push(<em key={key}>{inline(token.slice(1, -1), key, onPreview, references)}</em>);
    }
    last = start + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function plainCell(text: string): string {
  return text
    .replace(/\[([^\]\n]+)\]\((?:<[^>\n]+>|[^)\s]+)\)/g, '$1')
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2')
    .replace(/[\t\r\n]+/g, ' ');
}

const LINK_CELL = /^(?:\[[^\]\n]+\](\([^)\s]+\)|\[[^\]\n]+\])|(https:\/\/\S+))$/;

function linkDestination(cell: string): string | undefined {
  const match = LINK_CELL.exec(cell.trim());
  return match?.[1] ?? (match?.[2] && `(${match[2]})`);
}
const TITLE_HEADER = /t[íi]tulo|nombre|title|name/i;
const LINK_HEADER = /^(enlaces?|links?|urls?|ver|v[íi]deos?)$/i;
const META_MAX_AVERAGE = 36;

type LinkListLayout = { link: number; title: number; meta: number[]; notes: number[] };

export function linkListLayout(headers: string[], rows: string[][]): LinkListLayout | null {
  const cells = (n: number) => rows.map((row) => (row[n] ?? '').trim());
  const link = rows.length
    ? headers.findIndex((_, n) => cells(n).every((cell) => LINK_CELL.test(cell)))
    : headers.findIndex((header) => LINK_HEADER.test(plainCell(header).trim()));
  if (link < 0) return null;
  const rest = headers.map((_, n) => n).filter((n) => n !== link && plainCell(headers[n]).trim() !== '#'
    && !(rows.length && cells(n).every((cell) => /^\d*$/.test(cell))));
  const average = (n: number) => cells(n).reduce((sum, cell) => sum + plainCell(cell).length, 0) / rows.length;
  const title = rest.find((n) => TITLE_HEADER.test(headers[n])) ?? rest[0];
  if (title === undefined) return null;
  const others = rest.filter((n) => n !== title);
  return {
    link,
    title,
    meta: others.filter((n) => average(n) <= META_MAX_AVERAGE),
    notes: others.filter((n) => average(n) > META_MAX_AVERAGE),
  };
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function tableClipboard(headers: string[], rows: string[][]): { text: string; html: string } {
  const body = [headers, ...rows].map((row) => headers.map((_, n) => plainCell(row[n] ?? '')));
  const html = `<table><thead><tr>${body[0].map((cell) => `<th>${escapeHtml(cell)}</th>`).join('')}</tr></thead><tbody>${body
    .slice(1)
    .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`;
  return { text: body.map((row) => row.join('\t')).join('\n'), html };
}

const tableKey = (headers: string[]) => headers.map(plainCell).join('|');

const NUMERIC_CELL = /^[-+−]?(?:S\/\.?|US\$|\$|€)?\s?[\d.,\s]*\d(?:[.,]\d+)?\s?%?$/;
const PROSE_MIN_LENGTH = 32;

export function tableColumnKinds(headers: string[], rows: string[][]): ('numeric' | 'prose' | null)[] {
  return headers.map((_, n) => {
    const cells = rows.map((row) => plainCell(row[n] ?? '').trim()).filter(Boolean);
    if (cells.length && cells.every((cell) => NUMERIC_CELL.test(cell))) return 'numeric';
    return cells.some((cell) => cell.length >= PROSE_MIN_LENGTH) ? 'prose' : null;
  });
}

const NO_COLUMNS: ReadonlyMap<string, string[]> = new Map();

export function tableColumnsIn(text: string): ReadonlyMap<string, string[]> {
  const weights = new Map<string, number[]>();
  if (!text.includes('|')) return NO_COLUMNS;
  for (const block of parseBlocks(text)) {
    if (block.kind !== 'table') continue;
    const key = tableKey(block.headers);
    const current = weights.get(key) ?? block.headers.map(() => 0);
    block.headers.forEach((header, n) => {
      const longest = Math.max(plainCell(header).length, ...block.rows.map((row) => plainCell(row[n] ?? '').length));
      current[n] = Math.max(current[n], Math.min(Math.max(longest, 3), 40));
    });
    weights.set(key, current);
  }
  return new Map([...weights].map(([key, values]) => {
    const total = values.reduce((sum, value) => sum + value, 0);
    return [key, values.map((value) => `${((value / total) * 100).toFixed(2)}%`)];
  }));
}

function CopyTableButton({ text, html }: { text: string; html: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label={copied ? 'Copiado' : 'Copiar tabla'}
      title="Se pega en Excel con sus columnas"
      onClick={() => {
        void writeClipboard(text, html).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }).catch(() => {});
      }}
      pending={copied}
      pendingLabel={<><Check size={14} className="text-[var(--accent-green)]" />Copiado</>}
    >
      <Copy size={14} />
      Copiar tabla
    </Button>
  );
}

function FittedTable({ table, stacked, cursor }: { table: ReactNode; stacked: () => ReactNode; cursor: ReactNode }) {
  const region = useRef<HTMLDivElement>(null);
  const required = useRef(0);
  const [fits, setFits] = useState(true);

  useLayoutEffect(() => {
    const node = region.current;
    if (!node) return;
    const measure = () => {
      const width = node.clientWidth;
      const tableNode = node.querySelector('table');
      if (tableNode && tableNode.scrollWidth > width + 1) {
        required.current = tableNode.scrollWidth;
        setFits(false);
      } else if (!tableNode && width >= required.current) {
        setFits(true);
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  });

  return (
    <div ref={region} role="region" aria-label="Tabla de la respuesta" className="agent-markdown-table">
      {fits ? table : stacked()}
      {cursor}
    </div>
  );
}

function isOpenUiLanguage(lang?: string) {
  return lang === 'openui' || lang === 'openui-edit';
}

function OpenUiBlock({ block, enabled, streaming, editingPending, cursor, messageId }: {
  block: Extract<Block, { kind: 'code' }>; enabled?: boolean; streaming: boolean;
  editingPending: boolean; cursor: ReactNode; messageId?: number;
}) {
  const code = <MarkdownCodeBlock lang={block.lang} text={block.text} open={block.open} cursor={cursor} />;
  if (!enabled || (block.open && !streaming && !editingPending)) return code;
  const editing = block.lang === 'openui-edit';
  const loading = <VisualPlaceholder lang={editing ? 'openui-edit' : 'openui'} />;
  if (block.open || (editing && editingPending)) return loading;
  return <Suspense fallback={loading}>
    <ErrorBoundary key={block.text} view="agent-openui" fallback={code}>
      {editing ? <OpenUiEditView source={block.text} messageId={messageId} /> : <OpenUiDashboardView source={block.text} />}
    </ErrorBoundary>
  </Suspense>;
}

function MarkdownPart({ text, streaming, references, columns, dashboards, messageId, editingPending }: { text: string; streaming: boolean; editingPending: boolean; dashboards?: boolean; messageId?: number; references: ReadonlyMap<string, string>; columns: ReadonlyMap<string, string[]> }) {
  const onPreview = useContext(FilePreviewContext);
  const [expandedTable, setExpandedTable] = useState<number | null>(null);
  const renderInline = (value: string, key: string) => inline(value, key, onPreview, references);
  const blocks = visibleBlocks(text, streaming);
  return (
    <>
      {blocks.map((block, index) => {
        const key = `b${index}`;
        const cursor =
          streaming && index === blocks.length - 1 ? (
            <span className="ml-0.5 animate-pulse text-[var(--text-muted)]">▍</span>
          ) : null;
        switch (block.kind) {
          case 'h': {
            const Heading = block.level <= 2 ? 'h3' : 'h4';
            return (
              <Heading key={key} className="font-semibold">
                {renderInline(block.text, key)}
                {cursor}
              </Heading>
            );
          }
          case 'table': {
            const clipboard = streaming && index === blocks.length - 1 ? null : tableClipboard(block.headers, block.rows);
            const writingRow = streaming && index === blocks.length - 1 && !text.endsWith('\n');
            const completeRows = writingRow ? block.rows.slice(0, -1) : block.rows;
            const layout = linkListLayout(block.headers, completeRows);
            const kinds = tableColumnKinds(block.headers, completeRows);
            const cellProps = (n: number) => ({
              className: kinds[n] ? `is-${kinds[n]}` : undefined,
              style: { textAlign: kinds[n] === 'numeric' && block.align[n] === 'left' ? 'right' as const : block.align[n] },
            });
            if (layout) {
              return (
                <ul key={key} className="agent-link-list">
                  {completeRows.map((row, r) => {
                    const destination = linkDestination(row[layout.link] ?? '');
                    const title = plainCell(row[layout.title] ?? '').replace(/[[\]]/g, '') || plainCell(row[layout.link] ?? '');
                    const meta = layout.meta.map((n) => row[n]?.trim()).filter(Boolean);
                    return (
                      <li key={r}>
                        {destination ? renderInline(`[${title}]${destination}`, `${key}-${r}-t`) : title}
                        {meta.length > 0 && (
                          <span className="agent-link-list__meta">{renderInline(meta.join(' · '), `${key}-${r}-m`)}</span>
                        )}
                        {layout.notes.map((n) => row[n]?.trim() && (
                          <span key={n} className="agent-link-list__note">{renderInline(row[n], `${key}-${r}-${n}`)}</span>
                        ))}
                      </li>
                    );
                  })}
                  {cursor}
                </ul>
              );
            }
            return (
              <div key={key} className="agent-markdown-table-block">
                <FittedTable
                  table={
                    <table className="w-full border-collapse text-left">
                      {columns.has(tableKey(block.headers)) && (
                        <colgroup>
                          {columns.get(tableKey(block.headers))!.map((width, n) => <col key={n} style={{ width }} />)}
                        </colgroup>
                      )}
                      <thead>
                        <tr>
                          {block.headers.map((cell, n) => (
                            <th key={n} scope="col" {...cellProps(n)}>
                              {renderInline(cell, `${key}-h${n}`)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {block.rows.map((row, r) => (
                          <tr key={r}>
                            {block.headers.map((_, n) => (
                              <td key={n} {...cellProps(n)}>
                                {renderInline(row[n] ?? '', `${key}-${r}-${n}`)}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  }
                  stacked={() => {
                    const title = Math.max(0, kinds.indexOf('prose'));
                    return (
                      <ul className="agent-markdown-cards">
                        {block.rows.map((row, r) => (
                          <li key={r}>
                            <p className="agent-markdown-cards__title">{renderInline(row[title] ?? '', `${key}-${r}-t`)}</p>
                            <dl>
                              {block.headers.map((header, n) => n !== title && (
                                <div key={n} className={kinds[n] ? `is-${kinds[n]}` : undefined}>
                                  <dt>{renderInline(header, `${key}-${r}-h${n}`)}</dt>
                                  <dd>{row[n]?.trim() ? renderInline(row[n], `${key}-${r}-${n}`) : '—'}</dd>
                                </div>
                              ))}
                            </dl>
                          </li>
                        ))}
                      </ul>
                    );
                  }}
                  cursor={cursor}
                />
                {clipboard && (
                  <div className="agent-markdown-table-actions -ml-3 mt-1 flex items-center gap-1">
                    <CopyTableButton text={clipboard.text} html={clipboard.html} />
                    {block.rows.length > 8 && (
                      <Button size="sm" variant="ghost" onClick={() => setExpandedTable(index)}>
                        <Maximize2 size={14} /> Ampliar tabla
                      </Button>
                    )}
                  </div>
                )}
                {expandedTable === index && (
                  <TablePanel props={{ title: 'Tabla de la respuesta', columns: block.headers.map(plainCell), rows: block.rows.map((row) => row.map(plainCell)) }}
                    onCloseFull={() => setExpandedTable(null)} />
                )}
              </div>
            );
          }
          case 'ul':
          case 'ol':
            return (
              <MarkdownList
                key={key}
                items={block.items}
                renderInline={renderInline}
                itemKey={key}
                cursor={cursor}
              />
            );
          case 'code': {
            if (isOpenUiLanguage(block.lang)) {
              return <OpenUiBlock key={key} block={block} enabled={dashboards} streaming={streaming}
                editingPending={editingPending} cursor={cursor} messageId={messageId} />;
            }
            const framed = !block.lang || !VISUAL_LABELS[block.lang];
            const pre = (
              <pre
                key={key}
                className={`overflow-x-auto whitespace-pre p-2.5 font-mono text-sm leading-normal ${framed ? '' : 'rounded-xl bg-[color:color-mix(in_srgb,var(--text-primary)_7%,transparent)]'}`}
              >
                {block.text}
                {cursor}
              </pre>
            );
            if (!block.lang || !VISUAL_LABELS[block.lang]) {
              return <MarkdownCodeBlock key={key} lang={block.lang} text={block.text} open={block.open} cursor={cursor} />;
            }
            if (block.open) return streaming ? <VisualPlaceholder key={key} lang={block.lang} /> : pre;
            return (
              <Suspense key={key} fallback={<VisualPlaceholder lang={block.lang} />}>
                <ErrorBoundary key={block.text} view="agent-chat-visual" fallback={pre}>
                  <ChatVisual lang={block.lang} source={block.text} fallback={pre} />
                </ErrorBoundary>
              </Suspense>
            );
          }
          case 'hr':
            return <hr key={key} className="border-[var(--border-medium)]" />;
          case 'quote':
            return (
              <p key={key} className="whitespace-pre-wrap border-l-2 border-[var(--border-medium)] pl-2.5 text-[var(--text-secondary)]">
                {renderInline(block.text, key)}
                {cursor}
              </p>
            );
          default:
            return (
              <p key={key} className="whitespace-pre-wrap break-words">
                {renderInline(block.text, key)}
                {cursor}
              </p>
            );
        }
      })}
    </>
  );
}

const MemoMarkdownPart = memo(MarkdownPart);

function MessageMarkdown({ text, streaming = false, dashboards, messageId }: { text: string; streaming?: boolean; dashboards?: boolean; messageId?: number }) {
  const references = useMemo(() => referencesIn(text), [text]);
  const columns = useMemo(() => tableColumnsIn(text), [text]);
  const parts = splitMarkdownBlocks(text);
  return (
    <div className="agent-markdown min-w-0">
      {parts
        ? parts.map((part, index) => (
          <MemoMarkdownPart
            key={index}
            dashboards={dashboards}
            messageId={messageId}
            editingPending={streaming}
            text={part}
            references={part.includes('][') ? references : NO_REFERENCES}
            columns={part.includes('|') ? columns : NO_COLUMNS}
            streaming={streaming && index === parts.length - 1}
          />
        ))
        : <MemoMarkdownPart dashboards={dashboards} messageId={messageId} editingPending={streaming} text={text} references={references} columns={columns} streaming={streaming} />}
    </div>
  );
}

export default memo(MessageMarkdown);
