import { createContext } from 'react';

export type MessageReply = { author: string; excerpt: string };
export type ReplyToMessage = (text: string, side: 'user' | 'assistant') => void;
export const MessageReplyContext = createContext<ReplyToMessage | null>(null);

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
