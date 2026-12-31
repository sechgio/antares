import { Fragment, lazy, Suspense, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Bell, ChartNoAxesColumn, ChevronDown, ChevronRight, EyeOff, Plus, Search, SlidersHorizontal } from 'lucide-react';
import { type AgentInboxItem, type AgentProfile, type AgentSession } from '../../api/agentApi';
import { type AiProviderSpec } from '../../api/aiProvidersApi';
import Button from '../ui/Button';
import { WithHoverTooltip } from '../ui/HoverTooltip';
import { BotAvatar } from './AgentAvatar';
import SidebarItemMenu, { arrangeSidebar, toggleId } from './SidebarItemMenu';
import type { useAgentSidebar } from './useAgentSidebar';
import { DEFAULT_BOT, profileEditorProps } from './useAgentSidebar';
import { canDeleteProfile } from './profileDefaults';
import { BotHoverCard, SessionRow, SidebarGroupLabel, SidebarSearch, botActivityAge, botReplyPreview } from './AgentSidebarRows';

const AGENT_ROW_HEIGHT = 56;
const AGENT_TOGGLE_HEIGHT = 32;
const AGENT_MIN_SHOWN = 3;

const BOT_HEADER_BUTTON =
  'flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--agent-sidebar-muted)] transition-colors hover:bg-[color:color-mix(in_srgb,var(--text-primary)_8%,transparent)] hover:text-[var(--agent-sidebar-title)]';

const UsagePanel = lazy(() => import('./UsagePanel'));
const AgentEditor = lazy(() => import('./AgentEditor'));

function DecisionBell({ name, decisions, onOpen, className = '' }: {
  name: string;
  decisions: AgentInboxItem[];
  onOpen: (sessionId: string, decision: AgentInboxItem) => void;
  className?: string;
}) {
  const first = decisions[0];
  if (!first?.session_id) return null;
  const count = decisions.length;
  const label = `${name} · ${count} ${count === 1 ? 'decisión pendiente' : 'decisiones pendientes'}`;
  return (
    <WithHoverTooltip label={label} className={`shrink-0 ${className}`}>
      <Button variant="none" size="none" aria-label={label}
        className="inline-flex h-5 shrink-0 items-center gap-0.5 rounded-md bg-[var(--bg-elevated)] px-1 text-2xs tabular-nums text-[var(--agent-sidebar-title)] hover:bg-[var(--bg-input)]"
        onClick={() => onOpen(first.session_id ?? '', first)}>
        <Bell size={12} aria-hidden="true" />
        {count}
      </Button>
    </WithHoverTooltip>
  );
}

function FittedAgentList({ total, shown, resetKey, onFit, children, ...props }: {
  id: string;
  hidden: boolean;
  className: string;
  total: number;
  shown: number;
  resetKey: string;
  onFit: (limit: number) => void;
  children: ReactNode;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  const overflowAt = useRef(Infinity);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    setAvailable(list.clientHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setAvailable(list.clientHeight));
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    overflowAt.current = Infinity;
  }, [available, total, resetKey]);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!available || !content) return;
    const base = content.offsetHeight - (content.querySelector('[data-agent-toggle]') ? AGENT_TOGGLE_HEIGHT : 0);
    if (overflowAt.current > total && base + (total - shown) * AGENT_ROW_HEIGHT <= available) {
      onFit(total);
      return;
    }
    const room = available - AGENT_TOGGLE_HEIGHT - base;
    if (room < 0) overflowAt.current = Math.min(overflowAt.current, shown);
    const fit = shown + Math.floor(room / AGENT_ROW_HEIGHT);
    onFit(Math.max(AGENT_MIN_SHOWN, Math.min(fit, total - 1, overflowAt.current - 1)));
  });

  return (
    <div ref={listRef} {...props}>
      <div ref={contentRef} data-agent-list-content>
        {children}
      </div>
    </div>
  );
}

function decisionChat(item: AgentInboxItem) {
  return item.session_id ?? '';
}

export function AgentSidebar({
  sidebar,
  provider,
  readyProviders,
  newSession,
  activeProfile,
  openProfileSession,
  sessionId,
  selectSession,
  openDecision,
  flows,
  pending,
  decisions,
  renameSession,
  removeSession,
}: {
  sidebar: ReturnType<typeof useAgentSidebar>;
  provider: string;
  readyProviders: AiProviderSpec[];
  newSession: (profile?: AgentProfile, adoptDraft?: boolean) => Promise<string | null>;
  activeProfile: AgentProfile | null;
  openProfileSession: (profile: AgentProfile) => Promise<void>;
  sessionId: string;
  selectSession: (id: string) => void;
  flows: ReactNode;
  pending: ReactNode;
  openDecision: (id: string, decision: AgentInboxItem) => void;
  decisions: AgentInboxItem[];
  renameSession: (id: string, title: string) => Promise<void>;
  removeSession: (id: string) => Promise<void>;
}) {
  const {
    editing,
    setEditing,
    setProfiles,
    saveProfile,
    sidebarOpen,
    searchOpen,
    setSearch,
    setSearchOpen,
    botChats,
    profiles,
    sidebarPrefs,
    sortBotsByActivity,
    agentsExpanded,
    expandedBotChats,
    setExpandedBotChats,
    sidebarMenu,
    markRead,
    renameProfile,
    removeProfile,
    botClock,
    agentsCollapsed,
    botListId,
    setAgentsCollapsed,
    botOptions,
    setSortBotsByActivity,
    keepAwake,
    keepAwakeSaving,
    changeKeepAwake,
    showHidden,
    setShowHidden,
    setAgentsExpanded,
    hiddenItemsId,
  } = sidebar;
  const [usageOpen, setUsageOpen] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const { query, filtering, chatsFor, visibleProfiles, empty } = sidebarMatches(sidebar, unreadOnly, activeProfile?.id);
  const [agentLimit, setAgentLimit] = useState(Infinity);
  const editor = profileEditorProps(editing, provider);
  const bell = (id: string, name: string, className?: string) => {
    const chats = new Set(botChats.get(id)?.map((chat) => chat.id));
    return <DecisionBell name={name} decisions={decisions.filter((item) => chats.has(decisionChat(item)))}
      onOpen={openDecision} className={className} />;
  };
  return (
    <>
      <Suspense fallback={null}>
        {usageOpen && <UsagePanel profiles={profiles} onClose={() => setUsageOpen(false)}
          onConfigure={(profile) => { setUsageOpen(false); setEditing(profile); }} />}
      </Suspense>
      {editor && (
        <Suspense fallback={null}>
          <AgentEditor
            {...editor.props}
            key={editor.key}
            providers={readyProviders}
            onClose={() => setEditing(null)}
            onSaved={(saved) => {
              saveProfile(saved, editor.props.proposal?.id);
              if (editing === 'new' && provider) void newSession(saved);
            }}
            onDeleted={(id) => {
              setProfiles((prev) => prev.filter((p) => p.id !== id));
              setEditing(null);
            }}
          />
        </Suspense>
      )}
      <aside
        aria-label="Bots"
        hidden={!sidebarOpen}
        className={`agent-sidebar w-[282px] max-w-full shrink-0 flex-col pl-[7px] pr-[5px] pt-1.5 max-md:absolute max-md:bottom-0 max-md:left-0 max-md:top-9 max-md:z-20 md:h-full ${sidebarOpen ? 'flex' : 'hidden'}`}
      >
        {searchOpen && <SidebarSearch sidebar={sidebar} />}

        <div className="flex min-h-0 flex-1 flex-col px-1">
          {(() => {
            const activityFor = (profile: AgentProfile) =>
              botChats
                .get(profile.id)
                ?.find((item) => item.last_reply && !item.incognito && !sidebarPrefs.hidden.includes(item.id))
                ?.last_reply;
            const orderedProfiles = (
              sortBotsByActivity
                ? [...visibleProfiles].sort((a, b) => (activityFor(b)?.at ?? 0) - (activityFor(a)?.at ?? 0))
                : [...visibleProfiles]
            ).sort((a, b) => Number(b.primary === true) - Number(a.primary === true));
            const arrangedProfiles = arrangeSidebar(orderedProfiles, sidebarPrefs, filtering);
            const hiddenChats = orderedProfiles.flatMap((profile) =>
              (botChats.get(profile.id) ?? []).filter((item) => sidebarPrefs.hidden.includes(item.id)),
            );
            const hiddenCount = arrangedProfiles.hiddenCount + hiddenChats.length;
            const agentGroups = [
              { label: '', items: arrangedProfiles.pinned, grid: true },
              ...arrangedProfiles.sections,
              { label: '', items: arrangedProfiles.rest },
            ];
            const agentTotal = agentGroups.reduce((total, group) => total + group.items.length, 0);
            const agentsCollapsible = agentLimit < agentTotal && !filtering;
            let agentBudget = agentsExpanded || !agentsCollapsible ? agentTotal : agentLimit;
            const agentsShown = agentBudget;
            const shownAgentGroups = agentGroups
              .map((group) => {
                const items = group.items.slice(0, agentBudget);
                agentBudget -= items.length;
                return { ...group, items };
              })
              .filter((group) => group.items.length > 0);
            const historyFor = (id: string) => arrangeSidebar(chatsFor(id), sidebarPrefs, filtering);
            const historyExpanded = (id: string) => (filtering ? chatsFor(id).length > 0 : expandedBotChats.includes(id));
            const historyToggle = (id: string, name: string, className: string) =>
              !filtering &&
              chatsFor(id).some((item) => !sidebarPrefs.hidden.includes(item.id)) && (
                <button
                  type="button"
                  aria-label={`Historial de ${name}`}
                  aria-expanded={historyExpanded(id)}
                  className={className}
                  onClick={() => setExpandedBotChats((previous) => toggleId(previous, id, !previous.includes(id)))}
                >
                  {historyExpanded(id) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
              );
            const profileRow = (profile: AgentProfile) => {
              const menu = sidebarMenu(profile.id, profile.name, 'agente');
              const reply = activityFor(profile);
              const startConversation = () => {
                markRead(profile.id);
                void newSession(profile);
              };
              const history = historyExpanded(profile.id) ? historyFor(profile.id) : null;
              const sessionShownBelow =
                !!history &&
                [...history.pinned, ...history.sections.flatMap((g) => g.items), ...history.rest].some((s) => s.id === sessionId);
              const rowFill =
                activeProfile?.id === profile.id && !sessionShownBelow
                  ? 'bg-[var(--agent-sidebar-hover)]'
                  : 'hover:bg-[var(--agent-sidebar-hover)]';
              return (
                <Fragment key={profile.id}>
                  <SidebarItemMenu
                    {...menu}
                    onSettings={() => setEditing(profile)}
                    onNewConversation={startConversation}
                    onRename={(name) => renameProfile(profile, name)}
                    onDelete={canDeleteProfile(profile) ? () => void removeProfile(profile) : undefined}
                    className={`agent-profile-row group relative mb-1 flex h-[52px] shrink-0 items-center gap-0.5 rounded-xl ps-2 pe-9 transition-colors duration-100 ${rowFill} ${menu.hidden ? 'opacity-60' : ''}`}
                  >
                    <BotHoverCard profile={profile} reply={reply} now={botClock}>
                      {function renderProfileRowButton(hover) {
                        return <button
                          type="button"
                          className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
                          aria-label={`Abrir conversación con ${profile.name}`}
                          {...hover}
                          onClick={() => void openProfileSession(profile)}
                        >
                          <BotAvatar seed={profile.id} mascot={profile.mascot} name={profile.name} color={profile.color} size={32} />
                          <span className="flex min-w-0 flex-1 flex-col gap-0.5 pe-1">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                className={`truncate text-base leading-snug text-[var(--agent-sidebar-title)] ${menu.unread ? 'font-semibold' : 'font-medium'}`}
                              >
                                {profile.name}
                              </span>
                              {profile.primary && (
                                <span className="shrink-0 rounded px-1 text-2xs leading-tight text-[var(--agent-sidebar-secondary)] ring-1 ring-[var(--border-subtle)]">
                                  Principal
                                </span>
                              )}
                              {reply && (
                                <time
                                  dateTime={new Date(reply.at).toISOString()}
                                  className="agent-profile-age ms-auto shrink-0 text-2xs leading-none tabular-nums text-[var(--agent-sidebar-muted)]"
                                >
                                  {botActivityAge(reply.at, botClock)}
                                </time>
                              )}
                            </span>
                            <span className="truncate text-sm leading-snug text-[var(--agent-sidebar-secondary)]">
                              {botReplyPreview(reply) || profile.description || 'Agente personalizado'}
                            </span>
                          </span>
                        </button>;
                      }}
                    </BotHoverCard>
                    {bell(profile.id, profile.name)}
                    {historyToggle(profile.id, profile.name, `${BOT_HEADER_BUTTON} focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent-primary)]`)}
                    {menu.unread && <ThreadCount name={profile.name} count={sidebar.pendingFor(profile.id).length} />}
                  </SidebarItemMenu>
                  {renderHistory(profile.id, profile.name)}
                </Fragment>
              );
            };
            const profileTile = (profile: AgentProfile) => {
              const menu = sidebarMenu(profile.id, profile.name, 'agente');
              const active = activeProfile?.id === profile.id;
              return (
                <SidebarItemMenu
                  key={profile.id}
                  {...menu}
                  onSettings={() => setEditing(profile)}
                  onNewConversation={() => {
                    markRead(profile.id);
                    void newSession(profile);
                  }}
                  onRename={(name) => renameProfile(profile, name)}
                  onDelete={canDeleteProfile(profile) ? () => void removeProfile(profile) : undefined}
                  tile
                  className={`group relative flex min-w-0 flex-col items-center rounded-2xl px-1 pb-2 pt-2.5 transition-colors ${active ? 'bg-[var(--bg-input)]' : 'hover:bg-[color:color-mix(in_srgb,var(--text-primary)_5%,transparent)]'} ${menu.hidden ? 'opacity-60' : ''}`}
                >
                  <BotHoverCard profile={profile} reply={activityFor(profile)} now={botClock}>
                    {function renderProfileTileButton(hover) {
                      return <button
                        type="button"
                        className="flex w-full min-w-0 flex-col items-center gap-1.5 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
                        aria-label={`Abrir conversación con ${profile.name}`}
                        {...hover}
                        onClick={() => void openProfileSession(profile)}
                      >
                        <span className="relative">
                          <BotAvatar seed={profile.id} mascot={profile.mascot} name={profile.name} color={profile.color} size={48} />
                          {menu.unread && <ThreadCount name={profile.name} count={sidebar.pendingFor(profile.id).length} pinned />}
                        </span>
                        <span
                          className={`line-clamp-2 w-full px-0.5 text-center text-sm leading-snug text-[var(--text-primary)] [overflow-wrap:anywhere] ${menu.unread ? 'font-semibold' : 'font-medium'}`}
                        >
                          {profile.name}
                        </span>
                      </button>;
                    }}
                  </BotHoverCard>
                  {bell(profile.id, profile.name, 'mt-1')}
                </SidebarItemMenu>
              );
            };
            const sessionRow = (s: AgentSession) => (
              <SessionRow
                key={s.id}
                session={s}
                active={s.id === sessionId}
                onSelect={() => selectSession(s.id)}
                menu={{
                  ...sidebarMenu(s.id, s.title || 'Conversación', 'conversación'),
                  onRename: (title) => renameSession(s.id, title),
                  onDelete: () => void removeSession(s.id),
                }}
              />
            );
            const renderHistory = (id: string, name: string) => {
              if (!historyExpanded(id)) return null;
              const { pinned, sections, rest } = historyFor(id);
              if (!pinned.length && !sections.length && !rest.length) return null;
              return (
                <div className="agent-bot-history relative mb-1 flex flex-col gap-1 ps-10" key={id} role="group" aria-label={`Historial de ${name}`}>
                  {[...(pinned.length ? [{ label: 'Fijados', items: pinned }] : []), ...sections].map((group) => (
                    <section key={group.label} aria-label={group.label} className="flex flex-col gap-1">
                      <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
                      {group.items.map(sessionRow)}
                    </section>
                  ))}
                  {rest.map(sessionRow)}
                </div>
              );
            };
            return (
              <section aria-label="Agentes" className="flex min-h-0 flex-1 flex-col">
                <div className="mb-[5px] flex h-6 shrink-0 items-center justify-between gap-1 pr-0.5 md:h-8">
                  <button
                    type="button"
                    aria-expanded={!agentsCollapsed || searchOpen}
                    aria-controls={botListId}
                    className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pl-1 text-left text-sm font-semibold text-[var(--agent-sidebar-muted)] hover:text-[var(--agent-sidebar-title)]"
                    onClick={() => {
                      if (searchOpen) {
                        setSearch('');
                        setSearchOpen(false);
                      }
                      setAgentsCollapsed((current) => searchOpen || !current);
                    }}
                  >
                    {agentsCollapsed && !searchOpen ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    Bots
                  </button>
                  {bell(DEFAULT_BOT, 'Antares')}
                  <WithHoverTooltip label="Buscar en Bots" shortcut="Ctrl+K">
                    <button
                      type="button"
                      className={BOT_HEADER_BUTTON}
                      aria-label="Buscar en Bots"
                      onClick={() => setSearchOpen(true)}
                    >
                      <Search size={14} />
                    </button>
                  </WithHoverTooltip>
                  <WithHoverTooltip label="Opciones de Bots">
                    <button
                      ref={botOptions.triggerRef}
                      type="button"
                      className={BOT_HEADER_BUTTON}
                      aria-label="Opciones de Bots"
                      aria-expanded={botOptions.isOpen}
                      onClick={botOptions.toggle}
                    >
                      <SlidersHorizontal size={14} />
                    </button>
                  </WithHoverTooltip>
                  <WithHoverTooltip label="Uso y costo">
                    <button
                      type="button"
                      className={BOT_HEADER_BUTTON}
                      aria-label="Uso y costo"
                      onClick={() => setUsageOpen(true)}
                    >
                      <ChartNoAxesColumn size={14} />
                    </button>
                  </WithHoverTooltip>
                  <WithHoverTooltip label="Crear un agente para una tarea repetitiva">
                    <button
                      type="button"
                      className={BOT_HEADER_BUTTON}
                      aria-label="Crear agente"
                      onClick={() => {
                        setAgentsCollapsed(false);
                        setEditing('new');
                      }}
                    >
                      <Plus size={14} />
                    </button>
                  </WithHoverTooltip>
                </div>
                {botOptions.isOpen &&
                  botOptions.position &&
                  createPortal(
                    <div
                      ref={botOptions.popupRef}
                      className="fixed z-menu-raised grid gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-base text-[var(--text-primary)] shadow-lg"
                      style={{
                        top: botOptions.position.top,
                        left: botOptions.position.left,
                        width: botOptions.position.width,
                      }}
                    >
                      <label className="flex items-center gap-2 p-1">
                        <input
                          type="checkbox"
                          checked={sortBotsByActivity}
                          onChange={(e) => setSortBotsByActivity(e.target.checked)}
                        />
                        Ordenar por actividad
                      </label>
                      <label className="flex items-center gap-2 p-1">
                        <input type="checkbox" checked={unreadOnly} onChange={(event) => {
                          setUnreadOnly(event.target.checked);
                          setAgentsCollapsed(false);
                        }} />
                        Solo no leídos
                      </label>
                      <label className="flex items-center gap-2 p-1">
                        <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />
                        Mostrar elementos ocultos
                      </label>
                      <label className="flex items-center gap-2 p-1">
                        <input
                          type="checkbox"
                          checked={keepAwake ?? true}
                          disabled={keepAwake === null || keepAwakeSaving}
                          onChange={(e) => void changeKeepAwake(e.target.checked)}
                        />
                        Mantener el equipo despierto para los Bots
                      </label>
                    </div>,
                    document.body,
                  )}
                <FittedAgentList
                  id={botListId}
                  hidden={agentsCollapsed && !searchOpen}
                  className="custom-scrollbar min-h-0 flex-1 overflow-y-auto"
                  total={agentTotal}
                  shown={agentsShown}
                  resetKey={`${query}|${unreadOnly}|${expandedBotChats.join()}|${showHidden}|${hiddenCount}`}
                  onFit={setAgentLimit}
                >
                  <SidebarHint query={query} unreadOnly={unreadOnly} onClear={() => setUnreadOnly(false)}
                    empty={empty} onCreate={() => setEditing('new')} />
                  {filtering && renderHistory(DEFAULT_BOT, 'Antares')}
                  {shownAgentGroups.map((group, index) =>
                    group.label ? (
                      <section key={group.label} aria-label={group.label} className="flex flex-col">
                        <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
                        {group.items.map(profileRow)}
                      </section>
                    ) : 'grid' in group && group.grid ? (
                      <Fragment key={`agents-${index}`}>
                        <div role="group" aria-label="Agentes fijados" className="mb-1 grid grid-cols-3 gap-1">
                          {group.items.map(profileTile)}
                        </div>
                        {filtering && group.items.map((profile) => renderHistory(profile.id, profile.name))}
                      </Fragment>
                    ) : (
                      <div key={`agents-${index}`} className="flex flex-col">
                        {group.items.map(profileRow)}
                      </div>
                    ),
                  )}
                  {agentsCollapsible && (
                    <button
                      type="button"
                      data-agent-toggle
                      aria-expanded={agentsExpanded}
                      onClick={() => setAgentsExpanded((v) => !v)}
                      className="flex h-8 w-full shrink-0 items-center gap-2 rounded-lg px-2.5 text-left text-sm text-[var(--agent-sidebar-secondary)] transition-colors hover:bg-[var(--agent-sidebar-hover)] hover:text-[var(--agent-sidebar-title)]"
                    >
                      <ChevronDown size={14} aria-hidden="true" className={agentsExpanded ? 'rotate-180' : ''} />
                      {agentsExpanded ? 'Ver menos' : `Ver ${agentTotal - agentLimit} más`}
                    </button>
                  )}
                  {hiddenCount > 0 && !filtering && (
                    <div className="mt-2 border-t border-[var(--agent-sidebar-divider)] pt-1">
                      <Button
                        variant="none"
                        size="none"
                        aria-label={`Ocultos (${hiddenCount})`}
                        aria-expanded={showHidden}
                        aria-controls={hiddenItemsId}
                        onClick={() => setShowHidden((v) => !v)}
                        className="agent-hidden-toggle flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm font-medium text-[var(--agent-sidebar-secondary)] hover:bg-[var(--agent-sidebar-hover)] hover:text-[var(--agent-sidebar-title)] aria-expanded:bg-[var(--agent-sidebar-hover)]"
                      >
                        <EyeOff size={14} aria-hidden="true" />
                        <span className="flex-1">Ocultos</span>
                        <span aria-hidden="true" className="rounded-md bg-[var(--bg-elevated)] px-1.5 tabular-nums">
                          {hiddenCount}
                        </span>
                        {showHidden ? (
                          <ChevronDown size={14} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={14} aria-hidden="true" />
                        )}
                      </Button>
                      <div id={hiddenItemsId} role="group" aria-label="Elementos ocultos" hidden={!showHidden}>
                        {showHidden &&
                          orderedProfiles.filter((profile) => sidebarPrefs.hidden.includes(profile.id)).map(profileRow)}
                        {showHidden && hiddenChats.map(sessionRow)}
                      </div>
                    </div>
                  )}
                </FittedAgentList>
              </section>
            );
          })()}
        </div>
        <div role="group" aria-label="Accesos de Bots" className="mx-1 mb-1 flex shrink-0 gap-1 whitespace-nowrap">
          {flows}
          {pending}
        </div>
      </aside>
    </>
  );
}

function ThreadCount({ name, count, pinned }: { name: string; count: number; pinned?: boolean }) {
  const location = pinned
    ? 'absolute -bottom-0.5 -right-0.5 ring-2 ring-[var(--bg-base)]'
    : 'pointer-events-none absolute start-11 bottom-1.5 -translate-x-full ring-2 ring-[var(--bg-surface)]';
  if (!count) return <span aria-hidden="true" className={`${location} size-2 shrink-0 rounded-full bg-[var(--accent-primary)]`} />;
  return (
    <span role="img" aria-label={`${count} ${count === 1 ? 'hilo' : 'hilos'} sin leer de ${name}`}
      className={`${location} min-w-4 shrink-0 rounded-full bg-[var(--accent-primary)] px-1 text-center text-2xs font-semibold tabular-nums text-[var(--text-on-accent)]`}>
      {count}
    </span>
  );
}

function sidebarMatches(
  { profiles, botChats, search, sidebarPrefs, showHidden, unread }: ReturnType<typeof useAgentSidebar>,
  unreadOnly: boolean,
  currentId?: string,
) {
  const query = search.trim();
  const text = query.toLocaleLowerCase('es');
  const filtering = unreadOnly || Boolean(query);
  const visible = (id: string) => !unreadOnly || showHidden || !sidebarPrefs.hidden.includes(id);
  const matches = (label: string) => label.toLocaleLowerCase('es').includes(text);
  const chatsFor = (id: string) => (botChats.get(id) ?? []).filter(
    (chat) => visible(chat.id) && (!unreadOnly || unread.has(chat.id)) && matches(chat.title || 'Conversación'),
  );
  const matchingProfiles = profiles.filter((profile) => visible(profile.id) &&
    ((!unreadOnly || unread.has(profile.id)) && matches(`${profile.name} ${profile.description}`) || chatsFor(profile.id).length > 0));
  const empty = matchingProfiles.length === 0 && (!filtering || chatsFor(DEFAULT_BOT).length === 0);
  const current = unreadOnly && !query && profiles.find((profile) => profile.id === currentId && visible(profile.id));
  if (current && !matchingProfiles.includes(current)) matchingProfiles.unshift(current);
  return { query, filtering, chatsFor, visibleProfiles: matchingProfiles, empty };
}

function SidebarHint({ query, empty, unreadOnly, onClear, onCreate }: {
  query: string; empty: boolean; unreadOnly: boolean; onClear: () => void; onCreate: () => void;
}) {
  if (query || unreadOnly) return (
    <div className="text-sm text-[var(--agent-sidebar-secondary)]">
      {unreadOnly && (
        <button type="button" aria-label="Quitar filtro de no leídos" onClick={onClear}
          className="my-1 rounded-full bg-[var(--bg-input)] px-2.5 py-1">
          Solo no leídos ×
        </button>
      )}
      {empty && <p className="px-2.5 py-2">{query ? `Sin resultados para «${query}».` : 'No hay elementos sin leer.'}</p>}
    </div>
  );
  if (!empty) return null;
  return (
    <div className="flex flex-col items-start gap-2 px-2.5 py-3 text-sm text-[var(--agent-sidebar-secondary)]">
      <p>Todavía no tienes bots. Crea uno para una tarea que repites a menudo.</p>
      <button
        type="button"
        className="flex h-7 items-center gap-1.5 rounded-md px-2 font-medium text-[var(--agent-sidebar-title)] hover:bg-[var(--agent-sidebar-hover)]"
        onClick={onCreate}
      >
        <Plus size={13} aria-hidden="true" />
        Crear bot
      </button>
    </div>
  );
}
