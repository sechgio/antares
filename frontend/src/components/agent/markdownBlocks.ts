import type { MarkdownListItem } from './MarkdownList';
import { closesFence, FENCE, REFERENCE } from './markdownSyntax';

export type Block =
  | { kind: 'p'; text: string }
  | { kind: 'h'; level: number; text: string }
  | { kind: MarkdownListItem['kind']; items: MarkdownListItem[] }
  | { kind: 'hr' }
  | { kind: 'code'; text: string; lang?: string; open?: true }
  | { kind: 'table'; headers: string[]; align: ('left' | 'center' | 'right')[]; rows: string[][] }
  | { kind: 'quote'; text: string };

function tableCells(line: string): string[] {
  const text = line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '');
  const cells: string[] = [];
  let cell = '';
  let fence = '';
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\' && text[i + 1] === '|') {
      cell += '|';
      i += 1;
    } else if (text[i] === '`') {
      let end = i + 1;
      while (text[end] === '`') end += 1;
      const run = text.slice(i, end);
      if (!fence) fence = run;
      else if (run === fence) fence = '';
      cell += run;
      i += run.length - 1;
    } else if (text[i] === '|' && !fence) {
      cells.push(cell.trim());
      cell = '';
    } else cell += text[i];
  }
  return [...cells, cell.trim()];
}

function listStep(item: MarkdownListItem, body: string[]) {
  const continuation = body.join('\n').trim();
  return continuation ? { ...item, continuation } : item;
}

const FORMULA = /^(?:=|\$\$|\\\[)/;

function continuation(lines: string[], start: number, depth: number) {
  const body: string[] = [];
  let fence = '';
  let equationEnd = '';
  let indent = 0;
  for (let n = start; n < lines.length; n += 1) {
    const line = lines[n];
    const trimmed = line.trimStart();
    if (equationEnd) {
      if (trimmed.trimEnd() === equationEnd) equationEnd = '';
    } else if (!fence && trimmed) {
      if (/^(?:[-*•]|\d+[.)])\s+/.test(trimmed)) break;
      const width = line.length - trimmed.length;
      if (width <= depth && !FORMULA.test(trimmed)) break;
      if (trimmed.trimEnd() === '$$') equationEnd = '$$';
      if (trimmed.trimEnd() === '\\[') equationEnd = '\\]';
      indent = width;
      fence = FENCE.exec(trimmed)?.[1] ?? '';
    } else if (fence && closesFence(trimmed, fence)) fence = '';
    body.push(line.slice(Math.min(indent, line.length - trimmed.length)));
  }
  return body;
}

export function parseBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: 'p', text: paragraph.join('\n') });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.includes('|') && i + 1 < lines.length) {
      const headers = tableCells(line);
      const separators = tableCells(lines[i + 1]);
      if (headers.length === separators.length && separators.every((cell) => /^:?-{3,}:?$/.test(cell))) {
        flush();
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(tableCells(lines[i++]));
        i -= 1;
        blocks.push({
          kind: 'table',
          headers,
          rows,
          align: separators.map((cell) => (cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'right') : 'left')),
        });
        continue;
      }
    }
    const opening = FENCE.exec(line);
    if (opening) {
      flush();
      const lang = opening[2].trim().toLowerCase();
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !closesFence(lines[i], opening[1])) code.push(lines[i++]);
      blocks.push({
        kind: 'code',
        text: code.join('\n'),
        ...(lang ? { lang } : {}),
        ...(i >= lines.length ? { open: true as const } : {}),
      });
      continue;
    }
    if (REFERENCE.test(line)) {
      flush();
      continue;
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    const bullet = /^(\s*)[-*•]\s+(.+)$/.exec(line);
    const numbered = /^(\s*)(\d+)[.)]\s+(.+)$/.exec(line);
    const previous = blocks[blocks.length - 1];
    if (!line.trim()) {
      flush();
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      blocks.push({ kind: 'hr' });
    } else if (heading) {
      flush();
      blocks.push({ kind: 'h', level: heading[1].length, text: heading[2] });
    } else if (bullet || numbered) {
      flush();
      const kind: MarkdownListItem['kind'] = bullet ? 'ul' : 'ol';
      const indent = bullet ? bullet[1] : numbered![1];
      const item = {
        text: bullet ? bullet[2] : numbered![3],
        depth: [...indent].reduce((width, char) => width + (char === '\t' ? 2 : 1), 0),
        kind,
        ...(numbered ? { start: Number(numbered[2]) } : {}),
      };
      const body = continuation(lines, i + 1, item.depth);
      i += body.length;
      const latest = blocks[blocks.length - 1];
      const step = listStep(item, body);
      if (latest && (latest.kind === 'ul' || latest.kind === 'ol') && (latest.kind === kind || item.depth > 0))
        latest.items.push(step);
      else blocks.push({ kind, items: [step] });
    } else if (line.startsWith('>')) {
      const text = line.replace(/^>\s?/, '');
      if (previous?.kind === 'quote' && lines[i - 1].startsWith('>')) previous.text += `\n${text}`;
      else {
        flush();
        blocks.push({ kind: 'quote', text });
      }
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
}

const BLOCK_CACHE_ENTRIES = 200;
const BLOCK_CACHE_CHARS = 1_048_576;
const blockCache = new Map<string, Block[]>();
let blockCacheChars = 0;

export function cachedBlocks(text: string, streaming: boolean): Block[] {
  if (streaming || text.length > BLOCK_CACHE_CHARS) return parseBlocks(text);
  const hit = blockCache.get(text);
  if (hit) {
    blockCache.delete(text);
    blockCache.set(text, hit);
    return hit;
  }
  const blocks = parseBlocks(text);
  blockCache.set(text, blocks);
  blockCacheChars += text.length;
  while (blockCache.size > BLOCK_CACHE_ENTRIES || blockCacheChars > BLOCK_CACHE_CHARS) {
    const oldest = blockCache.keys().next().value;
    if (oldest === undefined) break;
    blockCache.delete(oldest);
    blockCacheChars -= oldest.length;
  }
  return blocks;
}

const LIST_CONTINUATION = /^(?:[ \t]|[-*•](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$))/;

export function splitMarkdownBlocks(text: string): string[] | null {
  if (text.includes('\r')) return null;
  const blocks: string[] = [];
  let blockStart = 0;
  let lineStart = 0;
  let fence = '';
  let afterBlank = false;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (fence) {
      if (closesFence(line, fence)) fence = '';
    } else if (!trimmed) {
      afterBlank = true;
    } else {
      if (afterBlank && lineStart > blockStart && !LIST_CONTINUATION.test(line) && !FORMULA.test(line)) {
        blocks.push(text.slice(blockStart, lineStart));
        blockStart = lineStart;
      }
      afterBlank = false;
      fence = FENCE.exec(line)?.[1] ?? '';
    }
    lineStart += line.length + 1;
  }
  blocks.push(text.slice(blockStart));
  return blocks.length > 1 ? blocks : null;
}

const OPEN_LINK = /\[([^\]\n]*)\]\(([^)\s]*)$/;
const OPEN_LABEL = /\[([^\]\n]*)\]?$/;

export function closeTrailingInline(text: string): string {
  const start = text.lastIndexOf('\n') + 1;
  let line = text.slice(start);
  if (FENCE.test(line)) return text;
  const link = OPEN_LINK.exec(line);
  if (link) line = link[2] ? `${line})` : line.slice(0, link.index) + link[1];
  else line = line.replace(OPEN_LABEL, '$1');
  const open: [mark: string, at: number][] = [];
  let pendingMark = false;
  for (let i = 0; i < line.length; i += 1) {
    const top = open[open.length - 1]?.[0];
    if (top === '`') {
      if (line[i] === '`') open.pop();
    } else if (line[i] === '`') {
      open.push(['`', i]);
    } else if (line.startsWith('**', i) || line.startsWith('~~', i)) {
      const pair = line.slice(i, i + 2);
      if (top === pair) open.pop();
      else open.push([pair, i]);
      i += 1;
    } else if (line[i] === '*' && top === '*' && line[i - 1] !== ' ') {
      open.pop();
    } else if (line[i] === '*' && line[i + 1] && line[i + 1] !== ' ') {
      open.push(['*', i]);
    } else if ((line[i] === '*' || line[i] === '~') && i === line.length - 1) {
      pendingMark = true;
    }
  }
  if (pendingMark) line = line.slice(0, -1);
  while (open.length && open[open.length - 1][1] + open[open.length - 1][0].length >= line.length) {
    line = line.slice(0, open.pop()![1]);
  }
  return (
    text.slice(0, start) +
    line +
    open
      .reverse()
      .map(([mark]) => mark)
      .join('')
  );
}

function streamingBlocks(text: string): Block[] {
  const raw = parseBlocks(text);
  const last = raw[raw.length - 1];
  const blocks = last?.kind === 'code' && last.open ? raw : parseBlocks(closeTrailingInline(text));
  const tail = blocks[blocks.length - 1];
  return tail?.kind === 'p' && tail.text.trimStart().startsWith('|') ? blocks.slice(0, -1) : blocks;
}

export function visibleBlocks(text: string, streaming: boolean): Block[] {
  return streaming ? streamingBlocks(text) : cachedBlocks(text, false);
}
