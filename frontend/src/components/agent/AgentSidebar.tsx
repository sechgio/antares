import { Fragment, lazy, Suspense, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChartNoAxesColumn, ChevronDown, ChevronRight, EyeOff, Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import { type AgentProfile, type AgentSession } from '../../api/agentApi';
import { type AiProviderSpec } from '../../api/aiProvidersApi';
import Button from '../ui/Button';
import { BotAvatar } from './AgentAvatar';
import AgentEditor from './AgentEditor';
import SidebarItemMenu, { arrangeSidebar, toggleId } from './SidebarItemMenu';
import type { useAgentSidebar } from './useAgentSidebar';
import { DEFAULT_BOT } from './useAgentSidebar';
import { SessionRow, SidebarGroupLabel, botActivityAge } from './AgentSidebarRows';

const AGENT_LIMIT = 6;

const BOT_HEADER_BUTTON =
  'flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--agent-sidebar-muted)] hover:bg-[var(--agent-sidebar-hover)] hover:text-[var(--agent-sidebar-title)]';

const UsagePanel = lazy(() => import('./UsagePanel'));

export function AgentSidebar({
  sidebar,
  provider,
  readyProviders,
  newSession,
  activeProfile,
  openProfileSession,
  sessionId,
  selectSession,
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
  renameSession: (id: string, title: string) => Promise<void>;
  removeSession: (id: string) => Promise<void>;
}) {
  const {
    editing,
    setEditing,
    setProfiles,
    sidebarOpen,
    searchOpen,
    sessionSearchRef,
    search,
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
  return (
    <>
      <Suspense fallback={null}>
        {usageOpen && <UsagePanel profiles={profiles} onClose={() => setUsageOpen(false)}
          onConfigure={(profile) => { setUsageOpen(false); setEditing(profile); }} />}
      </Suspense>
      {editing && (
        <AgentEditor
          key={editing === 'new' ? 'new' : editing.id}
          profile={editing === 'new' ? null : editing}
          canStartChat={Boolean(provider)}
          providers={readyProviders}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setProfiles((prev) =>
              [...prev.filter((p) => p.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name, 'es')),
            );
            setEditing(null);
            if (editing === 'new' && provider) void newSession(saved);
          }}
          onDeleted={(id) => {
            setProfiles((prev) => prev.filter((p) => p.id !== id));
            setEditing(null);
          }}
        />
      )}
      <aside
        aria-label="Bots"
        hidden={!sidebarOpen}
        className={`agent-sidebar w-[282px] max-w-full shrink-0 flex-col pl-[7px] pr-[5px] pt-1.5 max-md:absolute max-md:bottom-0 max-md:left-0 max-md:top-9 max-md:z-20 md:h-full ${sidebarOpen ? 'flex' : 'hidden'}`}
      >
        {searchOpen && (
          <div className="shrink-0 p-1">
            <label className="agent-search flex h-9 min-w-0 items-center gap-2 rounded-lg bg-[var(--bg-input)] px-3">
              <Search size={14} className="shrink-0 text-[var(--text-secondary)]" />
              <input
                ref={sessionSearchRef}
                autoFocus
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearch('');
                    setSearchOpen(false);
                  }
                }}
                placeholder="Buscar…"
                aria-label="Buscar en Bots"
                className="min-w-0 flex-1 bg-transparent text-[14px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
              />
              <button
                type="button"
                className="flex size-5 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                aria-label="Cerrar búsqueda"
                onClick={() => {
                  setSearch('');
                  setSearchOpen(false);
                }}
              >
                <X size={12} />
              </button>
            </label>
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col px-1">
          {(() => {
            const query = search.trim();
            const textQuery = query.toLocaleLowerCase('es');
            const matches = (value: string) => value.toLocaleLowerCase('es').includes(textQuery);
            const chatsFor = (id: string) =>
              (botChats.get(id) ?? []).filter((item) => matches(item.title || 'Conversación'));
            const visibleProfiles = profiles.filter(
              (profile) => matches(`${profile.name} ${profile.description}`) || chatsFor(profile.id).length > 0,
            );
            const hasDefaultChatMatches = chatsFor(DEFAULT_BOT).length > 0;
            const activityFor = (profile: AgentProfile) =>
              botChats
                .get(profile.id)
                ?.find((item) => item.last_reply && !item.incognito && !sidebarPrefs.hidden.includes(item.id))
                ?.last_reply;
            const orderedProfiles = sortBotsByActivity
              ? [...visibleProfiles].sort((a, b) => (activityFor(b)?.at ?? 0) - (activityFor(a)?.at ?? 0))
              : visibleProfiles;
            const arrangedProfiles = arrangeSidebar(orderedProfiles, sidebarPrefs, Boolean(query));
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
            let agentBudget = agentsExpanded || query ? agentTotal : AGENT_LIMIT;
            const shownAgentGroups = agentGroups
              .map((group) => {
                const items = group.items.slice(0, agentBudget);
                agentBudget -= items.length;
                return { ...group, items };
              })
              .filter((group) => group.items.length > 0);
            const historyFor = (id: string) => arrangeSidebar(chatsFor(id), sidebarPrefs, Boolean(query));
            const historyExpanded = (id: string) => (query ? chatsFor(id).length > 0 : expandedBotChats.includes(id));
            const historyToggle = (id: string, name: string, className: string) =>
              !query &&
              chatsFor(id).some((item) => !sidebarPrefs.hidden.includes(item.id)) && (
                <button
                  type="button"
                  aria-label={`Historial de ${name}`}
                  aria-expanded={historyExpanded(id)}
                  className={className}
                  onClick={() => setExpandedBotChats((previous) => toggleId(previous, id, !previous.includes(id)))}
                >
                  {historyExpanded(id) ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
              );
            const profileRow = (profile: AgentProfile) => {
              const menu = sidebarMenu(profile.id, profile.name, 'agente');
              const reply = activityFor(profile);
              const startConversation = () => {
                markRead(profile.id);
                void newSession(profile);
              };
              return (
                <Fragment key={profile.id}>
                  <SidebarItemMenu
                    {...menu}
                    onSettings={() => setEditing(profile)}
                    onNewConversation={startConversation}
                    onRename={(name) => renameProfile(profile, name)}
                    onDelete={() => void removeProfile(profile)}
                    className={`group relative flex h-12 shrink-0 items-center gap-1 rounded-lg pl-1 pr-8 transition-colors ${activeProfile?.id === profile.id ? 'bg-[var(--agent-sidebar-hover)]' : 'hover:bg-[var(--agent-sidebar-hover)]'} ${menu.hidden ? 'opacity-60' : ''}`}
                  >
                    <button
                      type="button"
                      className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
                      title={`Abrir conversación con ${profile.name}`}
                      onClick={() => void openProfileSession(profile)}
                    >
                      <BotAvatar seed={profile.id} name={profile.name} color={profile.color} size={32} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex min-w-0 items-center justify-between gap-1.5">
                          <span
                            className={`truncate text-[13px] leading-[18px] text-[var(--agent-sidebar-title)] ${menu.unread ? 'font-semibold' : ''}`}
                          >
                            {profile.name}
                          </span>
                          {reply && (
                            <time
                              dateTime={new Date(reply.at).toISOString()}
                              className="shrink-0 text-[10px] leading-none tabular-nums text-[var(--agent-sidebar-secondary)]"
                            >
                              {botActivityAge(reply.at, botClock)}
                            </time>
                          )}
                        </span>
                        <span className="truncate text-[12px] leading-4 text-[var(--agent-sidebar-secondary)]">
                          {reply?.text.replace(/\s+/g, ' ') || profile.description || 'Agente personalizado'}
                        </span>
                      </span>
                    </button>
                    {historyToggle(profile.id, profile.name, BOT_HEADER_BUTTON)}
                    {menu.unread && (
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent-primary)] group-hover:hidden"
                      />
                    )}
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
                  onDelete={() => void removeProfile(profile)}
                  className={`group relative flex min-w-0 flex-col items-center rounded-2xl px-1 pb-2 pt-2.5 transition-colors ${active ? 'bg-[var(--bg-input)]' : 'hover:bg-[color:color-mix(in_srgb,var(--text-primary)_5%,transparent)]'} ${menu.hidden ? 'opacity-60' : ''}`}
                >
                  <button
                    type="button"
                    className="flex w-full min-w-0 flex-col items-center gap-1.5"
                    title={`Abrir conversación con ${profile.name}`}
                    onClick={() => void openProfileSession(profile)}
                  >
                    <span className="relative">
                      <BotAvatar seed={profile.id} name={profile.name} color={profile.color} size={48} />
                      {menu.unread && (
                        <span
                          aria-hidden="true"
                          className="absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-[var(--bg-base)] bg-[var(--accent-primary)]"
                        />
                      )}
                    </span>
                    <span
                      className={`w-full truncate pr-[18px] text-center text-[12px] leading-4 text-[var(--text-primary)] ${menu.unread ? 'font-semibold' : 'font-medium'}`}
                    >
                      {profile.name}
                    </span>
                  </button>
                  {historyToggle(profile.id, profile.name, `${BOT_HEADER_BUTTON} absolute bottom-1.5 right-0.5 !size-5`)}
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
                <div className="ml-6 flex flex-col" key={id} role="group" aria-label={`Historial de ${name}`}>
                  {[...(pinned.length ? [{ label: 'Fijados', items: pinned }] : []), ...sections].map((group) => (
                    <section key={group.label} aria-label={group.label} className="flex flex-col">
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
                    className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pl-1 text-left text-[12px] font-semibold text-[var(--agent-sidebar-muted)] hover:text-[var(--agent-sidebar-title)]"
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
                  <button
                    type="button"
                    className={BOT_HEADER_BUTTON}
                    aria-label="Buscar en Bots"
                    title="Buscar en Bots (Ctrl+K)"
                    onClick={() => setSearchOpen(true)}
                  >
                    <Search size={14} />
                  </button>
                  <button
                    ref={botOptions.triggerRef}
                    type="button"
                    className={BOT_HEADER_BUTTON}
                    aria-label="Opciones de Bots"
                    title="Opciones de Bots"
                    aria-expanded={botOptions.isOpen}
                    onClick={botOptions.toggle}
                  >
                    <SlidersHorizontal size={14} />
                  </button>
                  <button
                    type="button"
                    className={BOT_HEADER_BUTTON}
                    aria-label="Uso y costo"
                    title="Uso y costo"
                    onClick={() => setUsageOpen(true)}
                  >
                    <ChartNoAxesColumn size={14} />
                  </button>
                  <button
                    type="button"
                    className={BOT_HEADER_BUTTON}
                    aria-label="Crear agente"
                    title="Crear un agente para una tarea repetitiva"
                    onClick={() => {
                      setAgentsCollapsed(false);
                      setEditing('new');
                    }}
                  >
                    <Plus size={13} />
                  </button>
                </div>
                {botOptions.isOpen &&
                  botOptions.position &&
                  createPortal(
                    <div
                      ref={botOptions.popupRef}
                      className="fixed z-[300] grid gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-[13px] text-[var(--text-primary)] shadow-lg"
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
                <div
                  id={botListId}
                  hidden={agentsCollapsed && !searchOpen}
                  className="custom-scrollbar min-h-0 overflow-y-auto"
                >
                  {query && !hasDefaultChatMatches && visibleProfiles.length === 0 && (
                    <p className="px-2.5 py-2 text-[12px] text-[var(--text-muted)]">Sin resultados para «{query}».</p>
                  )}
                  {query && renderHistory(DEFAULT_BOT, 'Antares')}
                  {shownAgentGroups.map((group, index) =>
                    group.label ? (
                      <section key={group.label} aria-label={group.label} className="flex flex-col gap-0.5">
                        <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
                        {group.items.map(profileRow)}
                      </section>
                    ) : 'grid' in group && group.grid ? (
                      <Fragment key={`agents-${index}`}>
                        <div role="group" aria-label="Agentes fijados" className="mb-1 grid grid-cols-3 gap-1">
                          {group.items.map(profileTile)}
                        </div>
                        {group.items.map((profile) => renderHistory(profile.id, profile.name))}
                      </Fragment>
                    ) : (
                      <div key={`agents-${index}`} className="flex flex-col">
                        {group.items.map(profileRow)}
                      </div>
                    ),
                  )}
                  {agentTotal > AGENT_LIMIT && !query && (
                    <button
                      type="button"
                      aria-expanded={agentsExpanded}
                      onClick={() => setAgentsExpanded((v) => !v)}
                      className="flex h-8 items-center gap-2 rounded-lg px-2.5 text-left text-[12px] text-[var(--text-muted)] transition-colors hover:bg-[color:color-mix(in_srgb,var(--text-primary)_5%,transparent)] hover:text-[var(--text-primary)]"
                    >
                      <ChevronDown size={14} className={agentsExpanded ? 'rotate-180' : ''} />
                      {agentsExpanded ? 'Ver menos' : `Ver todos (${agentTotal})`}
                    </button>
                  )}
                  {hiddenCount > 0 && !query && (
                    <div className="mt-2 border-t border-[var(--agent-sidebar-divider)] pt-1">
                      <Button
                        variant="none"
                        size="none"
                        aria-label={`Ocultos (${hiddenCount})`}
                        aria-expanded={showHidden}
                        aria-controls={hiddenItemsId}
                        onClick={() => setShowHidden((v) => !v)}
                        className="agent-hidden-toggle flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[12px] font-medium text-[var(--agent-sidebar-secondary)] hover:bg-[var(--agent-sidebar-hover)] hover:text-[var(--agent-sidebar-title)] aria-expanded:bg-[var(--agent-sidebar-hover)]"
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
                </div>
              </section>
            );
          })()}
        </div>
      </aside>
    </>
  );
}
