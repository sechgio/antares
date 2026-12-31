import type { RenderInline } from './MarkdownList';
import { lazy, memo, Suspense, useContext, useMemo, useState, type ReactNode } from 'react';
import { Check, Copy, Globe, Maximize2 } from 'lucide-react';
import { useCopy } from './CopyButton';
import { cn } from '../../lib/utils';
import { escapeAttr } from '../../utils/html';
import Button from '../ui/Button';
import MarkdownCodeBlock from './MarkdownCodeBlock';
import MarkdownList from './MarkdownList';
import MarkdownLink, { bareUrlLabel } from './MarkdownLink';
import { TablePanel } from './TablePanel';
import ErrorBoundary from '../ui/ErrorBoundary';
import { httpsSource, NO_REFERENCES, plainInlineText as plainCell, referencesIn } from './markdownSyntax';
import { parseBlocks, splitMarkdownBlocks, visibleBlocks, type Block } from './markdownBlocks';
import { isOpenUiLanguage, OpenUiBlock, VisualPlaceholder, VISUAL_LABELS } from './markdownVisuals';
import { VerifiedFiles, useVerifiedFiles } from './verifiedFiles';
import { FilePreviewContext, HtmlOpenContext, localPreviewResource } from './filePreviewContext';

const ChatVisual = lazy(() => import('./ChatVisual'));

const INLINE =
  /(`[^`\n]+`|~~[^~\n]+~~|\*\*(?:\*[^*\n]+\*|[^*\n])+\*\*|(?<![\p{L}\p{N}_])__[^_\n]+__(?![\p{L}\p{N}_])|\*[^*\n]+\*|(?<![\p{L}\p{N}_])_[^_\n]+_(?![\p{L}\p{N}_])|\[[^\]\n]+\](?:\((?:<[^>\n]+>|[^)\s]+)\)|\[[^\]\n]*\])|https:\/\/[^\s<>`]*[^\s<>`.,;:!?'")\]*_~]|(?<![\p{L}\p{N}_@./:-])(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+(?:com|net|org|tv|io|app|dev|ai|gg|vip|info|edu|gov|es|mx|ar|cl|pe|co|uk|de|fr)(?![\p{L}\p{N}_@-])(?:\/[^\s<>`]*[^\s<>`.,;:!?'")\]*_~])?)/gu;

type MarkdownData = { references: ReadonlyMap<string, string>; columns: ReadonlyMap<string, string[]> };
const HTML_NAME = /(?<![^\s(¿¡"'«“])([\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.html?)(?=$|[\s),;:!?"'»”]|\.(?=\s|$))/giu;

function useInline(references: MarkdownData['references']): RenderInline {
  const verified = useContext(VerifiedFiles);
  const preview = useContext(FilePreviewContext);
  const openHtml = useContext(HtmlOpenContext);
  function resource(key: string, href: string, label: string, content: ReactNode, className?: string, title?: string) {
    const local = localPreviewResource(href);
    if (local && verified && !verified.has(local)) return <span key={key}>{content}</span>;
    if (openHtml && local && /\.html?$/i.test(local)) {
      return <Button key={key} variant="none" size="none" className="agent-link max-w-full text-left [overflow-wrap:anywhere]"
        data-html-link="" title="Abrir en el navegador" aria-label={`Abrir ${label} en el navegador`} onClick={() => openHtml(local)}>
        <Globe size={13} className="agent-link-icon" aria-hidden="true" /><span className="agent-link-label">{label}</span>
      </Button>;
    }
    if (!local || !preview) return <span key={key} className={className} title={title}>{content}</span>;
    return <Button key={key} variant="none" size="none" className={cn('max-w-full text-left', className)} title={title}
      aria-label={`Previsualizar ${label}`} onClick={() => preview(local)}>{content}</Button>;
  }
  function link(token: string, key: string) {
    const end = token.indexOf(']');
    const label = token.slice(1, end);
    const target = token.slice(end + 2, -1);
    const href = token[end + 1] === '[' ? references.get((target || label).toLowerCase()) : target;
    if (!href) return token;
    const url = httpsSource(href);
    return url ? <MarkdownLink key={key} href={url} label={label} />
      : resource(key, href, label, label, 'underline decoration-dotted underline-offset-2', href);
  }
  function inline(text: string, prefix: string): ReactNode[] {
    return text.split(INLINE).map((token, index) => {
      const key = `${prefix}-${index}`;
      if (index % 2 === 0) {
        if (verified) return token.split(/(?<![\p{L}\p{N}_./\\-])([\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.[a-z0-9]{2,5})(?![\p{L}\p{N}_])/giu)
          .map((part, i) => verified.has(part) ? resource(key + '-' + i, part, part, part) : part);
        if (!openHtml || !/\.htm/i.test(token)) return token;
        return token.split(HTML_NAME).map((part, i) => i % 2 ? resource(`${key}-${i}`, part, part, part) : part);
      }
      const value = token.slice(1, -1);
      if (token[0] === '`') return resource(key, value, value,
        <code className="rounded-md bg-[color:color-mix(in_srgb,var(--text-primary)_8%,transparent)] px-1 py-px font-mono text-sm">{value}</code>);
      if (token[0] === '[') return link(token, key);
      if (token[0] === '~') return <del key={key} className="text-[var(--text-muted)]">{token.slice(2, -2)}</del>;
      if (/^[*_]/.test(token)) return token[0] === token[1]
        ? <strong key={key} className="font-semibold">{inline(token.slice(2, -2), key)}</strong>
        : <em key={key}>{inline(value, key)}</em>;
      const protocol = token.startsWith('https://');
      const url = httpsSource(protocol ? token : `https://${token}`);
      return url ? <MarkdownLink key={key} href={url} label={protocol ? bareUrlLabel(url) : token} /> : token;
    });
  }
  return inline;
}

const cellAt = (row: string[], n: number) => row[n] ?? '';
const LINK_CELL = /^(?:\[[^\]\n]+\](?:\([^)\s]+\)|\[[^\]\n]+\])|https:\/\/\S+)$/;
const META_MAX_AVERAGE = 36;
const TITLE_HEADER = /t[íi]tulo|nombre|title|name/i;
const LINK_HEADER = /^(enlaces?|links?|urls?|ver|v[íi]deos?)$/i;

export function linkListLayout(headers: string[], rows: string[][]) {
  const cells = (n: number) => rows.map(row => cellAt(row, n).trim());
  const link = rows.length
    ? headers.findIndex((_, n) => rows.every(row => LINK_CELL.test(cellAt(row, n).trim())))
    : headers.findIndex(header => LINK_HEADER.test(plainCell(header).trim()));
  if (link < 0) return null;
  const rest = headers.map((_, n) => n).filter(n => n !== link && plainCell(headers[n]).trim() !== '#'
    && !(rows.length && cells(n).every(cell => /^\d*$/.test(cell))));
  const title = rest.find(n => TITLE_HEADER.test(headers[n])) ?? rest[0];
  if (title === undefined) return null;
  const meta: number[] = [], notes: number[] = [];
  if (rows.length) rest.filter(n => n !== title).forEach(n => {
    const length = cells(n).reduce((sum, value) => sum + plainCell(value).length, 0);
    (length <= META_MAX_AVERAGE * rows.length ? meta : notes).push(n);
  });
  return { link, title, meta, notes };
}

export function tableClipboard(headers: string[], rows: string[][]) {
  const body = [headers, ...rows].map(row => headers.map((_, n) => plainCell(cellAt(row, n))));
  const tr = (row: string[], tag: 'td' | 'th') => `<tr>${row.map(cell => `<${tag}>${escapeAttr(cell)}</${tag}>`).join('')}</tr>`;
  const html = `<table><thead>${tr(body[0], 'th')}</thead><tbody>${body.slice(1).map(row => tr(row, 'td')).join('')}</tbody></table>`;
  return { text: body.map(row => row.join('\t')).join('\n'), html };
}

const tableKey = (headers: string[]) => headers.map(plainCell).join('|');

const NUMERIC_CELL = /^[-+−]?(?:S\/\.?|US\$|\$|€)?\s?[\d.,\s]*\d(?:[.,]\d+)?\s?%?$/;
const PROSE_MIN_LENGTH = 32;

export function tableColumnKinds(headers: string[], rows: string[][]): ('numeric' | 'prose' | null)[] {
  return headers.map((_, n) => {
    const cells = rows.map((row) => plainCell(cellAt(row, n)).trim()).filter(Boolean);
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
    const current = weights.get(key) ?? block.headers.map(() => 3);
    block.headers.forEach((header, n) => {
      const longest = block.rows.reduce((max, row) => Math.max(max, plainCell(cellAt(row, n)).length), plainCell(header).length);
      current[n] = Math.max(current[n], Math.min(longest, 40));
    });
    weights.set(key, current);
  }
  return new Map([...weights].map(([key, values]) => {
    const total = values.reduce((sum, value) => sum + value, 0);
    return [key, values.map((value) => `${((value / total) * 100).toFixed(2)}%`)];
  }));
}

type TableBlock = Extract<Block, { kind: 'table' }>;
function CopyTableButton({ headers, rows }: Pick<TableBlock, 'headers' | 'rows'>) {
  const { copied, copy, error } = useCopy();
  function copyTable() {
    const { text, html } = tableClipboard(headers, rows);
    return copy(text, html);
  }
  return <>
    <Button size="sm" variant="ghost" aria-label={copied ? 'Copiado' : 'Copiar tabla'} title="Se pega en Excel con sus columnas"
      onClick={copyTable} aria-busy={false} pending={copied} pendingLabel={<><Check size={14} className="text-[var(--accent-green)]" />Copiado</>}>
      <Copy size={14} />Copiar tabla
    </Button>
    {error}
  </>;
}

function MarkdownTable({ headers, rows, align, columns, cursor, writing, inline }: TableBlock & {
  columns: MarkdownData['columns']; cursor: ReactNode; writing: boolean; inline: RenderInline;
}) {
  const [expanded, setExpanded] = useState(false);
  const [required, setRequired] = useState(0);
  const complete = writing ? rows.slice(0, -1) : rows;
  const layout = linkListLayout(headers, complete);
  if (layout) return <ul className="agent-link-list">
    {complete.map((row, r) => {
      const link = row[layout.link].trim();
      const target = link.replace(/^\[[^\]]+\]/, '').replace(/^https:\/\/\S+$/, '($&)');
      const title = plainCell(cellAt(row, layout.title)).replace(/[[\]]/g, '') || plainCell(row[layout.link]);
      const meta = layout.meta.map(n => row[n]?.trim()).filter(Boolean).join(' · ');
      return <li key={r}>
        {inline(`[${title}]${target}`, 'title')}
        {meta && <span className="agent-link-list__meta">{inline(meta, 'meta')}</span>}
        {layout.notes.map(n => row[n]?.trim() && <span key={n} className="agent-link-list__note">{inline(row[n], 'note')}</span>)}
      </li>;
    })}{cursor}
  </ul>;
  function observe(node: HTMLDivElement | null) {
    if (!node) return;
    const measure = () => {
      const width = node.clientWidth;
      const grid = node.querySelector('table');
      const needed = grid?.scrollWidth ?? required;
      const tolerance = grid ? 1 : 0;
      setRequired(needed > width + tolerance ? needed : 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }
  const widths = columns.get(tableKey(headers));
  const kinds = tableColumnKinds(headers, complete);
  const title = Math.max(0, kinds.indexOf('prose'));
  const cells = headers.map((header, n) => ({
    label: inline(header, 'header'), className: kinds[n] ? `is-${kinds[n]}` : undefined,
    style: { textAlign: kinds[n] === 'numeric' && align[n] === 'left' ? 'right' as const : align[n] },
  }));
  const table = () => <table className="w-full border-collapse text-left">
    {widths && <colgroup>{widths.map((width, n) => <col key={n} style={{ width }} />)}</colgroup>}
    <thead><tr>{cells.map(({ label, ...props }, n) => <th key={n} scope="col" {...props}>{label}</th>)}</tr></thead>
    <tbody>{rows.map((row, r) => <tr key={r}>{cells.map(({ className, style }, n) =>
      <td key={n} className={className} style={style}>{inline(cellAt(row, n), 'cell')}</td>)}</tr>)}</tbody>
  </table>;
  const cards = () => <ul className="agent-markdown-cards">
    {rows.map((row, r) => <li key={r}>
      <p className="agent-markdown-cards__title">{inline(cellAt(row, title), 'title')}</p>
      <dl>{cells.map(({ label, className }, n) => n !== title && <div key={n} className={className}>
        <dt>{label}</dt><dd>{row[n]?.trim() ? inline(row[n], 'cell') : '—'}</dd>
      </div>)}</dl>
    </li>)}
  </ul>;
  return <div className="agent-markdown-table-block">
    <div ref={observe} role="region" aria-label="Tabla de la respuesta" className="agent-markdown-table">
      {required ? cards() : table()}{cursor}
    </div>
    {!cursor && <div className="agent-markdown-table-actions -ml-3 mt-1 flex items-center gap-1">
      <CopyTableButton headers={headers} rows={rows} />
      {rows.length > 8 && <Button size="sm" variant="ghost" onClick={() => setExpanded(true)}><Maximize2 size={14} /> Ampliar tabla</Button>}
    </div>}
    {expanded && <TablePanel props={{ title: 'Tabla de la respuesta', columns: headers.map(plainCell), rows: rows.map(row => row.map(plainCell)) }}
      onCloseFull={() => setExpanded(false)} />}
  </div>;
}

type MessageProps = { text: string; staticCode?: boolean; streaming?: boolean; dashboards?: boolean; messageId?: number };
const MarkdownPart = memo(function MarkdownPart({ text, streaming, references, columns, ...options }:
  MessageProps & MarkdownData & { streaming: boolean; editingPending: boolean }) {
  const inline = useInline(references);
  const blocks = visibleBlocks(text, streaming);
  const renderStep = (body: string, key: string, tail: boolean): ReactNode => (
    <div className="mt-1 min-w-0 space-y-1">
      <MarkdownPart key={key} text={body} streaming={tail} references={references} columns={columns} {...options} />
    </div>
  );
  return blocks.map((block, index) => {
    const key = `b${index}`;
    const last = streaming && index === blocks.length - 1;
    const cursor = last ? <span className="ml-0.5 animate-pulse text-[var(--text-muted)]">▍</span> : null;
    switch (block.kind) {
      case 'table':
        return <MarkdownTable key={key} {...block} columns={columns} cursor={cursor} inline={inline} writing={last && !text.endsWith('\n')} />;
      case 'ul':
      case 'ol':
        return <MarkdownList key={key} items={block.items} renderStep={renderStep} renderInline={inline} itemKey={key} cursor={cursor} />;
      case 'code': {
        const { lang, open, text: source } = block;
        if (options.staticCode) return <MarkdownCodeBlock key={key} {...block} cursor={cursor} />;
        if (isOpenUiLanguage(lang)) return <OpenUiBlock key={key} block={block} enabled={options.dashboards}
          streaming={streaming} editingPending={options.editingPending} cursor={cursor} messageId={options.messageId} />;
        if (!lang || !VISUAL_LABELS[lang]) return <MarkdownCodeBlock key={key} {...block} cursor={cursor} />;
        const pre = <pre key={key} className="overflow-x-auto whitespace-pre p-2.5 font-mono text-sm leading-normal rounded-xl bg-[color:color-mix(in_srgb,var(--text-primary)_7%,transparent)]">{source}{cursor}</pre>;
        const placeholder = <VisualPlaceholder key={key} lang={lang} />;
        if (open) return streaming ? placeholder : pre;
        return <Suspense key={key} fallback={placeholder}>
          <ErrorBoundary key={source} view="agent-chat-visual" fallback={pre}>
            <ChatVisual lang={lang} source={source} fallback={pre} />
          </ErrorBoundary>
        </Suspense>;
      }
      case 'hr': return <hr key={key} className="border-[var(--border-medium)]" />;
      case 'h': {
        const Heading = block.level <= 2 ? 'h3' : 'h4';
        return <Heading key={key} className="font-semibold">{inline(block.text, key)}{cursor}</Heading>;
      }
      default: {
        const style = block.kind === 'quote' ? 'border-l-2 border-[var(--border-medium)] pl-2.5 text-[var(--text-secondary)]' : 'break-words';
        return <p key={key} className={`whitespace-pre-wrap ${style}`}>{inline(block.text, key)}{cursor}</p>;
      }
    }
  });
});

function MessageMarkdown({ text, streaming = false, ...options }: MessageProps) {
  text = text.replace(/\[([^\]\n]*)\]\(<?((?:attachment|adj|sandbox):[^)\n]+?)>?\)/gi,
    (_, label: string, href: string) => {
      const name = localPreviewResource(href);
      return name ? '[' + (label || name) + '](<' + encodeURI(name) + '>)' : label || href.split('/').pop() || '';
    });
  const verified = useVerifiedFiles(text, streaming);
  const references = useMemo(() => referencesIn(text), [text]);
  const columns = useMemo(() => tableColumnsIn(text), [text]);
  const parts = splitMarkdownBlocks(text) ?? [text];
  function renderPart(part: string, index: number) {
    return <MarkdownPart key={index} {...options} editingPending={streaming} text={part}
      references={part.includes('][') ? references : NO_REFERENCES} columns={part.includes('|') ? columns : NO_COLUMNS}
      streaming={streaming && index === parts.length - 1} />;
  }
  return <VerifiedFiles.Provider value={verified}><div className="agent-markdown min-w-0">{parts.map(renderPart)}</div></VerifiedFiles.Provider>;
}

export default memo(MessageMarkdown);
