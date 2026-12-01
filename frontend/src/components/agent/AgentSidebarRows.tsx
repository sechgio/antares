import type { ComponentProps } from 'react';
import type { AgentSession } from '../../api/agentApi';
import SidebarItemMenu from './SidebarItemMenu';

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

export function botActivityAge(at: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  const days = Math.floor(minutes / 1440);
  if (days < 30) return `${days}d`;
  if (days < 365) return `${Math.floor(days / 7)}sem`;
  return `${Math.floor(days / 365)}a`;
}
