import type { ComponentProps } from 'react';
import { Search, X } from 'lucide-react';
import type { AgentSession } from '../../api/agentApi';
import SidebarItemMenu from './SidebarItemMenu';
import type { useAgentSidebar } from './useAgentSidebar';

type SidebarMenuProps = Omit<ComponentProps<typeof SidebarItemMenu>, 'className' | 'children'>;

export function SessionRow({
  session,
  active,
  onSelect,
  menu,
}: {
  session: AgentSession;
  active: boolean;
  onSelect: () => void;
  menu: SidebarMenuProps;
}) {
  return (
    <SidebarItemMenu
      {...menu}
      className={`group relative flex h-9 shrink-0 items-center rounded-lg px-2.5 transition-colors ${
        active ? 'bg-[var(--bg-input)]' : 'hover:bg-[color:color-mix(in_srgb,var(--text-primary)_5%,transparent)]'
      } ${menu.hidden ? 'opacity-60' : ''}`}
    >
      <button
        type="button"
        className={`flex h-full min-w-0 flex-1 items-center gap-1.5 text-left text-[13px] leading-[18px] group-hover:pr-6 group-focus-within:pr-6 group-data-[open]:pr-6 ${active || menu.unread ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'} ${menu.unread ? 'font-medium' : ''}`}
        title={session.title || 'Conversación'}
        aria-current={active ? 'page' : undefined}
        onClick={onSelect}
      >
        {session.last_error && (
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-yellow)]" title={session.last_error} />
        )}
        <span className="truncate">{session.title || 'Conversación'}</span>
        {menu.unread && (
          <span aria-hidden="true" className="ml-auto h-2 w-2 shrink-0 rounded-full bg-[var(--accent-primary)]" />
        )}
      </button>
    </SidebarItemMenu>
  );
}

export function SidebarGroupLabel({ children }: { children: string }) {
  return <span className="px-1.5 pb-1 pt-3 text-[12px] font-medium text-[var(--text-muted)]">{children}</span>;
}

export function SidebarSearch({
  sidebar,
}: {
  sidebar: Pick<ReturnType<typeof useAgentSidebar>, 'sessionSearchRef' | 'search' | 'setSearch' | 'setSearchOpen'>;
}) {
  const { sessionSearchRef, search, setSearch, setSearchOpen } = sidebar;
  return (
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
  );
}

const ACTIVITY_AGE_UNITS: [limit: number, size: number, suffix: string][] = [
  [60, 1, 'm'],
  [1440, 60, 'h'],
  [43_200, 1440, 'd'],
  [525_600, 10_080, 'sem'],
];

export function botActivityAge(at: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  const [, size, suffix] = ACTIVITY_AGE_UNITS.find(([limit]) => minutes < limit) ?? [0, 525_600, 'a'];
  return `${Math.floor(minutes / size)}${suffix}`;
}
