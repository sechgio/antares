import { useEffect, useMemo, useRef, useState } from 'react';
import { mcpApi, type McpServer } from '../../api/mcpApi';
import { hasProviderGlyph } from '../connections/connectionIcons';
import { agentApi, type AgentProfile, type AgentSkill } from '../../api/agentApi';
import { errorMessage } from '../../utils/errors';
import { useToast } from '../../hooks/useToast';
import { useConversationDrafts } from './useConversationDrafts';
import { type AgentComposerInputHandle } from './AgentComposerInput';
import { useComposerAutocomplete, type ComposerSuggestion } from './useComposerAutocomplete';

export type ConnectorMention = { mention: string; label: string; detail: string; brand: string | null };

type ComposerOption =
  | { kind: 'bot'; profile: AgentProfile }
  | { kind: 'skill'; skill: AgentSkill }
  | ({ kind: 'connector' } & ConnectorMention);

const CONNECTOR_MENTIONS = [
  ['drive', 'Google Drive', 'google', 'Buscar, descargar y subir archivos'],
  ['sheets', 'Hojas de Google', 'google', 'Leer y actualizar hojas de cálculo'],
  ['gmail', 'Gmail', 'google', 'Buscar y leer correos'],
  ['onedrive', 'OneDrive', 'microsoft', 'Buscar, descargar y subir archivos'],
  ['excel', 'Excel', 'microsoft', 'Leer y actualizar libros en OneDrive'],
  ['outlook', 'Outlook', 'microsoft', 'Buscar y leer correos'],
  ['github', 'GitHub', 'github', 'Consultar ejecuciones de GitHub Actions'],
] as const;

function fuzzyGaps(query: string, text: string): number | null {
  let at = -1;
  let gaps = 0;
  for (const char of query) {
    const next = text.indexOf(char, at + 1);
    if (next < 0) return null;
    gaps += next - at - 1;
    at = next;
  }
  return gaps;
}
const normalizeBotName = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase('es')
    .trim()
    .replace(/[\s_]+/g, '-');

function reportSkillCatalogError(open: boolean, report: () => void) {
  if (open) report();
}

export function useAgentComposerSuggestions({
  draft,
  drafts,
  sessionId,
  profiles,
  addToast,
}: {
  draft: string;
  drafts: ReturnType<typeof useConversationDrafts>;
  sessionId: string;
  profiles: AgentProfile[];
  addToast: ReturnType<typeof useToast>['addToast'];
}) {
  const [skills, setSkills] = useState<AgentSkill[] | null>(null);
  const [mcpServers, setMcpServers] = useState<McpServer[]>([]);

  const draftRef = useRef<AgentComposerInputHandle>(null);

  const suggestionsRef = useRef<HTMLDivElement | null>(null);

  const connectors = useMemo<ConnectorMention[]>(
    () => [
      ...CONNECTOR_MENTIONS.map(([mention, label, brand, detail]) => ({ mention, label, detail, brand })),
      ...mcpServers.map((server) => {
        const mention = normalizeBotName(server.name);
        return {
          mention,
          label: server.name,
          detail: `Servidor MCP${server.tools_count === null ? '' : ` · ${server.tools_count} herramientas`}`,
          brand: hasProviderGlyph(mention) ? mention : null,
        };
      }),
    ],
    [mcpServers],
  );
  const composer = useComposerAutocomplete<ComposerOption>(draft, [
    {
      id: 'bot',
      pattern: /(?:^|\s)@(?:"([^"\n]*)|([\p{L}\p{N}_-]*))$/u,
      options: (match) => {
        const query = normalizeBotName(match[1] ?? match[2] ?? '');
        const bots = profiles
          .filter((profile) => normalizeBotName(profile.name).includes(query))
          .slice(0, 6)
          .map((profile) => ({ kind: 'bot' as const, profile }));
        const matches = connectors
          .filter((item) => item.mention.includes(query) || normalizeBotName(item.label).includes(query))
          .slice(0, 10);
        return [...bots, ...matches.map((item) => ({ kind: 'connector' as const, ...item }))];
      },
    },
    {
      id: 'skill',
      pattern: /(?:^|\s)\/([\p{L}\p{N}_-]*)$/u,
      options: (match) => {
        const query = match[1].toLocaleLowerCase('es');
        const ranked: { skill: AgentSkill; gaps: number }[] = [];
        for (const skill of skills ?? []) {
          const gaps = fuzzyGaps(query, skill.name.toLocaleLowerCase('es'));
          if (gaps !== null) ranked.push({ skill, gaps });
        }
        return ranked
          .sort((a, b) => a.gaps - b.gaps)
          .slice(0, 6)
          .map(({ skill }) => ({ kind: 'skill' as const, skill }));
      },
    },
  ]);
  const autocomplete = composer.suggestion;
  const optionId = (option: ComposerOption) =>
    option.kind === 'bot'
      ? `agent-mention-${option.profile.id}`
      : option.kind === 'connector'
        ? `agent-connector-${option.mention}`
        : `agent-skill-${option.skill.id}`;
  const selectedOptionId = autocomplete?.selected ? optionId(autocomplete.selected) : undefined;
  const listboxId = autocomplete?.id === 'bot' ? 'agent-bot-mentions' : 'agent-skill-options';
  // Scrolls only the listbox: scrollIntoView would also scroll the chat and the view behind the palette.
  useEffect(() => {
    const list = suggestionsRef.current;
    const option = Array.from(list?.children ?? []).find(
      (item): item is HTMLElement => item.getAttribute('aria-selected') === 'true',
    );
    if (!list || !option) return;
    const top = option.offsetTop - list.offsetTop;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + option.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = top + option.offsetHeight - list.clientHeight;
  }, [selectedOptionId]);
  const skillsOpen = autocomplete?.id === 'skill';
  const mentionsOpen = autocomplete?.id === 'bot';
  // Also loads on mount so a restored draft can show its MCP mentions as chips.
  useEffect(() => {
    let alive = true;
    mcpApi
      .mcpServersList()
      .then((res) => {
        if (alive) setMcpServers(res.servers);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [mentionsOpen]);
  // Prefetched on mount so «/» shows the catalog at once; reopening refreshes it in place.
  const skillsRequested = useRef(false);
  useEffect(() => {
    if (!skillsOpen && skillsRequested.current) return;
    skillsRequested.current = true;
    let alive = true;
    agentApi
      .agentSkillsList()
      .then((res) => {
        if (alive) setSkills(res.skills.filter((skill) => skill.review_status !== 'pending'));
      })
      .catch((err: unknown) => {
        if (!alive) return;
        reportSkillCatalogError(skillsOpen, () => {
          setSkills((current) => current ?? []);
          addToast({ message: errorMessage(err, 'No se pudo cargar el catálogo de skills'), type: 'error' });
        });
      });
    return () => {
      alive = false;
    };
  }, [skillsOpen]);
  const pickSuggestion = (option: ComposerOption, active: ComposerSuggestion<ComposerOption>) => {
    const token =
      option.kind === 'bot' ? `@bot:${option.profile.id} ` : option.kind === 'connector' ? `@${option.mention} ` : '';
    const caret = active.start + token.length;
    draftRef.current?.replace(active.start, active.end, token);
    drafts.update(
      sessionId,
      (current) => ({
        text: `${draft.slice(0, active.start)}${token}${draft.slice(active.end)}`,
        skill: option.kind === 'skill' ? option.skill : current.skill,
      }),
      true,
    );
    composer.close(caret);
  };
  return {
    composer,
    autocomplete,
    optionId,
    selectedOptionId,
    listboxId,
    suggestionsRef,
    skills,
    pickSuggestion,
    draftRef,
    connectors,
  };
}
