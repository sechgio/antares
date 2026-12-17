import { createContext, useContext, type ReactNode } from 'react';
import { Plug } from 'lucide-react';
import type { AgentProfile } from '../../api/agentApi';
import { ProviderGlyph } from '../connections/connectionIcons';
import { BotAvatar } from './AgentAvatar';

export type ConnectorMention = {
  mention: string;
  label: string;
  detail: string;
  brand: string | null;
};
export type Mentionables = {
  profiles: AgentProfile[];
  connectors: ConnectorMention[];
};

export const MentionablesContext = createContext<Mentionables>({
  profiles: [],
  connectors: [],
});

export const MENTION_PATTERN =
  /```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)|(?<![\p{L}\p{N}_@/])@(?:bot:[a-zA-Z0-9_-]+|[\p{L}\p{N}_-]+(?=\s))/gu;

export function mentionTarget(token: string | undefined, { profiles, connectors }: Mentionables) {
  if (!token) return null;
  const profile = token.startsWith('@bot:') ? profiles.find(({ id }) => token === `@bot:${id}`) : undefined;
  if (profile) {
    return {
      label: profile.name,
      icon: <BotAvatar seed={profile.id} mascot={profile.mascot} color={profile.color} name={profile.name} size={15} />,
    };
  }
  const connector = connectors.find(({ mention }) => token === `@${mention}`);
  if (!connector) return null;
  return {
    label: connector.label,
    icon: connector.brand ? <ProviderGlyph providerId={connector.brand} size={15} /> : <Plug size={15} />,
  };
}

export function MentionIcon({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden="true" className="agent-mention-icon">
      {children}
    </span>
  );
}

export function profileName(agent: string, profiles: AgentProfile[]): string | undefined {
  const key = agent
    .trim()
    .replace(/^@bot:/, '')
    .toLocaleLowerCase('es');
  return profiles.find(({ id, name }) => id === key || name.toLocaleLowerCase('es') === key)?.name;
}

export function MentionText({ text }: { text: string }) {
  const mentionables = useContext(MentionablesContext);
  const parts: ReactNode[] = [];
  let start = 0;
  for (const match of text.matchAll(MENTION_PATTERN)) {
    const target = mentionTarget(match[0], mentionables);
    if (!target) continue;
    parts.push(text.slice(start, match.index));
    parts.push(
      <span key={match.index} className="agent-mention" title={match[0]}>
        <MentionIcon>{target.icon}</MentionIcon>
        {target.label}
      </span>,
    );
    start = match.index + match[0].length;
  }
  parts.push(text.slice(start));
  return <>{parts}</>;
}
