import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type MouseEvent, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { Search, X } from 'lucide-react';
import type { AgentProfile, AgentSession } from '../../api/agentApi';
import { computeTooltipPosition } from '../ui/HoverTooltip';
import { BotAvatar } from './AgentAvatar';
import { plainInlineText } from './markdownSyntax';
import SidebarItemMenu from './SidebarItemMenu';
import type { useAgentSidebar } from './useAgentSidebar';
import { prefetchTranscript } from './transcriptCache';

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
  const title = session.title.trim() || 'Conversación';
  const prefetch = active ? undefined : () => prefetchTranscript(session.id);
  return (
    <SidebarItemMenu
      {...menu}
      className={`group relative flex h-8 shrink-0 items-center rounded-lg px-2 transition-colors duration-100 ${
        active ? 'bg-[var(--bg-input)]' : 'hover:bg-[color:color-mix(in_srgb,var(--text-primary)_5%,transparent)]'
      } ${menu.hidden ? 'opacity-60' : ''}`}
    >
      <button
        type="button"
        className={`flex h-full min-w-0 flex-1 items-center gap-1.5 pe-6 text-left text-sm leading-normal ${active || menu.unread ? 'text-[var(--text-primary)] font-medium' : 'text-[var(--text-secondary)]'}`}
        title={title}
        aria-current={active ? 'page' : undefined}
        onClick={onSelect}
        onPointerEnter={prefetch}
        onFocus={prefetch}
      >
        {session.last_error && (
          <span className="agent-session-error size-1.5 shrink-0 rounded-full bg-[var(--accent-yellow)]" title={session.last_error} />
        )}
        <span className="truncate">{title}</span>
        {menu.unread && (
          <span aria-hidden="true" className="ml-auto h-2 w-2 shrink-0 rounded-full bg-[var(--accent-primary)]" />
        )}
      </button>
    </SidebarItemMenu>
  );
}

export function SidebarGroupLabel({ children }: { children: string }) {
  return <span className="px-1.5 pb-1 pt-3 text-sm font-medium text-[var(--text-muted)]">{children}</span>;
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
          className="min-w-0 flex-1 bg-transparent text-base text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
        />
        <button
          type="button"
          className="agent-search-clear flex size-6 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)]"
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

const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86_400_000],
  ['month', 30 * 86_400_000],
  ['week', 7 * 86_400_000],
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
];

export function botActivityRelative(at: number, now: number) {
  const elapsed = Math.max(0, now - at);
  const format = new Intl.RelativeTimeFormat('es', { numeric: 'auto' });
  for (const [unit, size] of RELATIVE_UNITS) {
    if (elapsed >= size) return format.format(-Math.floor(elapsed / size), unit);
  }
  return 'ahora';
}

const HOVER_CARD_DELAY = 450;

export function botReplyPreview(reply: AgentSession['last_reply']) {
  return reply && plainInlineText(reply.text).replace(/\s+/g, ' ').trim();
}

export function BotHoverCard({
  profile,
  reply,
  now,
  children,
}: {
  profile: AgentProfile;
  reply?: AgentSession['last_reply'];
  now: number;
  children: (handlers: {
    onMouseEnter: (event: MouseEvent<HTMLElement>) => void;
    onMouseLeave: () => void;
    onMouseDown: () => void;
  }) => ReactElement;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const cardRef = useRef<HTMLDivElement>(null);
  const hide = () => {
    window.clearTimeout(timer.current);
    setAnchor(null);
    setPosition(null);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!anchor || !card) return;
    const { top, left } = computeTooltipPosition(
      anchor.getBoundingClientRect(),
      { width: card.offsetWidth, height: card.offsetHeight },
      'right',
      { width: window.innerWidth, height: window.innerHeight },
    );
    setPosition({ top, left });
    window.addEventListener('scroll', hide, true);
    return () => window.removeEventListener('scroll', hide, true);
  }, [anchor]);
  const preview = botReplyPreview(reply);
  return (
    <>
      {children({
        onMouseEnter: (event) => {
          const row = event.currentTarget.parentElement;
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setAnchor(row), HOVER_CARD_DELAY);
        },
        onMouseLeave: hide,
        onMouseDown: hide,
      })}
      {anchor &&
        !anchor.closest('[data-open]') &&
        createPortal(
          <div
            ref={cardRef}
            role="tooltip"
            className={`agent-bot-hover-card pointer-events-none fixed z-tooltip flex w-[300px] max-w-[calc(100vw-16px)] flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-[var(--text-primary)] shadow-[0_8px_24px_rgba(0,0,0,0.28)] transition-opacity duration-100 motion-reduce:transition-none ${position ? 'opacity-100' : 'opacity-0'}`}
            style={position ?? { top: 0, left: 0 }}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <BotAvatar seed={profile.id} mascot={profile.mascot} name={profile.name} color={profile.color} size={40} />
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate text-base font-semibold leading-relaxed">{profile.name}</span>
                <span className="truncate text-sm leading-snug text-[var(--text-secondary)]">
                  {profile.description || 'Agente personalizado'}
                </span>
              </div>
            </div>
            <p className="line-clamp-4 text-sm leading-relaxed text-[var(--text-secondary)] [overflow-wrap:anywhere]">
              {reply && preview ? (
                <>
                  {botActivityRelative(reply.at, now)} ·{' '}
                  <span className="font-medium text-[var(--text-primary)]">{preview}</span>
                </>
              ) : (
                'Sin actividad todavía.'
              )}
            </p>
          </div>,
          document.body,
        )}
    </>
  );
}
