import { createContext } from 'react';

export type MessageReply = { author: string; excerpt: string };
export type ReplyToMessage = (text: string, side: 'user' | 'assistant' | 'preview') => void;
export const MessageReplyContext = createContext<ReplyToMessage | null>(null);

export function selectedExcerpt(range: Range): string {
  const common = range.commonAncestorContainer;
  const element = common instanceof Element ? common : common.parentElement;
  if (!element?.closest('table') && !element?.querySelector('table')) return range.toString().trim();
  const fragment = range.cloneContents();
  const rows = Array.from(fragment.querySelectorAll('tr'));
  const cells = (row: ParentNode) => Array.from(row.querySelectorAll('th, td'), cell => cell.textContent.trim()).join(' | ');
  if (rows.length) {
    rows.forEach((row, i) => row.replaceWith((i ? ' / ' : ' ') + cells(row) + ' '));
    return fragment.textContent.trim();
  }
  return cells(fragment) || range.toString().trim();
}

const QUOTE_START = '\n\n> En respuesta a ';
const QUOTE_ONLY = QUOTE_START.trimStart();
const QUOTE_LIMIT = 280;
const QUOTE = /^(?<author>[^:\r\n]{1,80}): (?<excerpt>[^\r\n]+)$/u;

export function messageReply(author: string, source: string): MessageReply {
  const { text, reply } = splitMessageReply(source);
  const characters = [...(text || reply?.excerpt || source).replace(/\s+/gu, ' ').trim()];
  return {
    author:
      author
        .replace(/[\r\n:@]/g, ' ')
        .trim()
        .slice(0, 80) || 'Agente',
    excerpt:
      characters.length > QUOTE_LIMIT ? `${characters.slice(0, QUOTE_LIMIT - 1).join('')}…` : characters.join(''),
  };
}

export function textWithMessageReply(text: string, reply: MessageReply | null): string {
  if (!reply) return text;
  const excerpt = reply.excerpt.replaceAll('@', '＠');
  return `${text}${QUOTE_START}${reply.author}: ${excerpt}`.trimStart();
}

export function splitMessageReply(content: string): { text: string; reply: MessageReply | null } {
  const index = content.lastIndexOf(QUOTE_START);
  const quoteOnly = index < 0 && content.startsWith(QUOTE_ONLY);
  if (index < 0 && !quoteOnly) return { text: content, reply: null };
  const groups = QUOTE.exec(content.slice(quoteOnly ? QUOTE_ONLY.length : index + QUOTE_START.length))?.groups;
  if (!groups || [...groups.excerpt].length > QUOTE_LIMIT) return { text: content, reply: null };
  return { text: quoteOnly ? '' : content.slice(0, index), reply: { author: groups.author, excerpt: groups.excerpt } };
}
