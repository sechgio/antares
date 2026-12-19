import { lazy, startTransition, useCallback, useEffect, useOptimistic, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import AfterFirstPaint from './AfterFirstPaint';
import { createPortal } from 'react-dom';
import { useTranslation } from '../../i18n';
import {
  Blocks,
  Bot,
  Camera,
  ClipboardList,
  ClipboardPen,
  FileBarChart2,
  FileStack,
  FileText,
  FolderKanban,
  Grid2X2,
  House,
  Image,
  LayoutDashboard,
  LogIn,
  LogOut,
  MapPin,
  Megaphone,
  Paintbrush,
  PanelLeft,
  PenTool,
  Pin,
  RefreshCw,
  ScrollText,
  Settings,
  Stamp,
  User,
  Wrench,
  Zap,
} from 'lucide-react';
import { HoverTooltip } from '@/components/ui/HoverTooltip';
import { cn } from '@/lib/utils';
import { TAB_DEFINITIONS, type TabId } from '../../navigation';
import { useAuth } from '../../auth/AuthContext';
import { useToastAction } from '../../hooks/useToastAction';
import { useKeyboardShortcut } from '../../hooks/useKeyboardShortcut';
import { useAnchoredPopover, type PopoverPosition } from '../../hooks/useAnchoredPopover';
import Button from '@/components/ui/Button';
import { useSidebarPeek } from './useSidebarPeek';
import { placeRailPopover, isCompactRail, subscribeCompactRail } from './railPopoverPosition';

const TaskNotificationsBell = lazy(() => import('./TaskNotificationsBell'));

const RAIL_WIDTH = 52;
const PANEL_WIDTH = 232;
const ACCOUNT_MENU_WIDTH = 264;
const PEEK_INSET = 6;
const PANEL_TRANSITION_MS = 260;

interface SidebarProps {
  activeTab: TabId;
  onTabChange: (tab: TabId) => void;
  onPrefetchTab?: (tab: TabId) => void;
  onOpenSettings?: () => void;
  children?: ReactNode;
}

type IconComponent = ComponentType<{ className?: string; strokeWidth?: number }>;

const ICONS: Record<TabId, IconComponent> = {
  espacios: FolderKanban,
  convert: Zap,
  formatos: FileBarChart2,
  sellador: Stamp,
  padron: ScrollText,
  volantes: Megaphone,
  reportesCampo: Camera,
  technicalReports: ClipboardList,
  informesV2: ClipboardPen,
  imageOptimizer: Image,
  previewPanel: LayoutDashboard,
  canvas: Paintbrush,
  agent: Bot,
  complementos: Blocks,
  panelAvisoCorte: FileStack,
  ubicaciones: MapPin,
  evidenciaVolanteo: Grid2X2,
  autoimg: RefreshCw,
  fichasTecnicas: FileText,
  design: PenTool,
};

const NAV_GROUPS: { id: string; label: string; icon: IconComponent; tabs: TabId[] }[] = [
  { id: 'general', label: 'General', icon: House, tabs: ['espacios'] },
  {
    id: 'produccion',
    label: 'Producción',
    icon: Zap,
    tabs: ['convert', 'formatos', 'sellador', 'padron', 'volantes'],
  },
  {
    id: 'reportes',
    label: 'Reportes',
    icon: FileBarChart2,
    tabs: [
      'reportesCampo',
      'technicalReports',
      'informesV2',
      'previewPanel',
      'canvas',
      'panelAvisoCorte',
      'evidenciaVolanteo',
      'fichasTecnicas',
    ],
  },
  {
    id: 'herramientas',
    label: 'Herramientas',
    icon: Wrench,
    tabs: ['imageOptimizer', 'ubicaciones', 'autoimg'],
  },
  {
    id: 'agent',
    label: 'Agent',
    icon: Bot,
    tabs: ['agent'],
  },
  {
    id: 'design',
    label: 'Design',
    icon: PenTool,
    tabs: ['design'],
  },
  {
    id: 'complementos',
    label: 'Complementos',
    icon: Blocks,
    tabs: ['complementos'],
  },
];

const RAIL_DIRECT_TABS: Partial<Record<string, TabId>> = { agent: 'agent', design: 'design', complementos: 'complementos' };

const TAB_BY_ID = Object.fromEntries(TAB_DEFINITIONS.map((tab) => [tab.id, tab])) as Record<
  TabId,
  (typeof TAB_DEFINITIONS)[number]
>;

const RAIL_BG = 'bg-[color:color-mix(in_srgb,var(--text-primary)_4%,var(--bg-base))]';
const RAIL_ICON = 'flex size-10 shrink-0 items-center justify-center rounded-lg sm:size-9 transition-[color,background-color,box-shadow,transform] duration-150 ease-[var(--ease-out)] active:scale-[0.96] motion-reduce:active:scale-100';
const RAIL_ICON_IDLE = 'text-[var(--text-secondary)] hover:bg-[color:color-mix(in_srgb,var(--text-primary)_6%,transparent)] hover:text-[var(--text-primary)]';
const RAIL_ICON_ON = 'bg-[color:color-mix(in_srgb,var(--text-primary)_8%,transparent)] text-[var(--text-primary)]';
const PANEL_ROW = 'flex h-11 w-full shrink-0 items-center gap-2.5 rounded-md px-2.5 text-left text-base sm:h-8 transition-[color,background-color,transform] duration-150 ease-[var(--ease-out)] active:scale-[0.99] motion-reduce:active:scale-100';
const MENU_ITEM = 'flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-base text-[var(--text-primary)] transition-colors duration-150 hover:bg-[color:color-mix(in_srgb,var(--text-primary)_7%,transparent)] disabled:pointer-events-none disabled:opacity-45';
const MENU_ICON = 'size-[15px] shrink-0 text-[var(--text-secondary)]';

function initialsOf(name: string | null, email: string) {
  const source = name?.trim() || email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?';
}

function placeBesideRail(trigger: DOMRect, popup: HTMLElement | null): PopoverPosition {
  return placeRailPopover(trigger, popup, ACCOUNT_MENU_WIDTH, 220);
}

function useSidebarPanelTransition(expanded: boolean) {
  const [snapPanel, setSnapPanel] = useState(false);
  const [panelClosing, setPanelClosing] = useState(false);
  const [prevExpanded, setPrevExpanded] = useState(expanded);
  if (prevExpanded !== expanded) {
    setPrevExpanded(expanded);
    setPanelClosing(!expanded && !snapPanel);
  }
  useEffect(() => {
    if (!panelClosing) return;
    const id = window.setTimeout(() => setPanelClosing(false), PANEL_TRANSITION_MS);
    return () => window.clearTimeout(id);
  }, [panelClosing]);
  return {
    setSnapPanel,
    showPanelBody: expanded || panelClosing,
    snapPanelClass: snapPanel && 'transition-none',
  };
}

function useSidebarPrefetch(load: SidebarProps['onPrefetchTab']) {
  const timer = useRef<number | undefined>(undefined);
  const cancel = useCallback(() => window.clearTimeout(timer.current), []);
  useEffect(() => cancel, [cancel, load]);
  function schedule(tab: TabId) {
    cancel();
    timer.current = window.setTimeout(() => load?.(tab), 120);
  }
  function focus(tab: TabId) {
    cancel();
    load?.(tab);
  }
  return { schedule, focus, cancel };
}

export default function Sidebar({ activeTab, onTabChange, onPrefetchTab, onOpenSettings, children }: SidebarProps) {
  const prefetch = useSidebarPrefetch(onPrefetchTab);
  const { t } = useTranslation();
  const { user, signOut } = useAuth();
  const toastAction = useToastAction();
  const [expanded, setExpanded] = useState(false);
  const compact = useSyncExternalStore(subscribeCompactRail, isCompactRail, () => false);
  const [signingOut, setSigningOut] = useState(false);
  const [browsed, setBrowsed] = useState<{ tab: TabId; group: string } | null>(null);
  if (browsed && browsed.tab !== activeTab) setBrowsed(null);
  const [highlightedTab, highlightTab] = useOptimistic(activeTab);
  const account = useAnchoredPopover<HTMLButtonElement, HTMLDivElement>({
    positioner: placeBesideRail,
    stopEscapePropagation: true,
  });

  const activeGroupId = NAV_GROUPS.find((group) => group.tabs.includes(activeTab))?.id ?? NAV_GROUPS[0].id;
  const shownGroupId = browsed?.group ?? activeGroupId;
  const shownGroup = NAV_GROUPS.find((group) => group.id === shownGroupId) ?? NAV_GROUPS[0];

  const { peeking, cancelPeekTimer, closePeek, schedulePeekClose, peekGroup } = useSidebarPeek(
    expanded,
    (group) => setBrowsed({ tab: activeTab, group }),
  );
  const { setSnapPanel, showPanelBody, snapPanelClass } = useSidebarPanelTransition(expanded);

  const toggleExpanded = useCallback((snap: boolean) => {
    closePeek();
    setSnapPanel(snap);
    setExpanded((value) => !value);
  }, [closePeek, setSnapPanel]);

  useKeyboardShortcut('b', () => toggleExpanded(true), { ctrl: true, preventDefault: true });
  useEffect(() => {
    if (!expanded) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && compact) setExpanded(false);
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [compact, expanded]);

  const closeCompactPanel = () => {
    if (compact) setExpanded(false);
  };

  const showGroup = (groupId: string) => {
    closePeek();
    setSnapPanel(false);
    setBrowsed({ tab: activeTab, group: groupId });
    setExpanded(groupId !== shownGroupId || !expanded);
  };

  const openTab = (tabId: TabId) => {
    prefetch.cancel();
    closePeek();
    closeCompactPanel();
    startTransition(() => {
      highlightTab(tabId);
      onTabChange(tabId);
    });
  };

  const handleSignOut = useCallback(async () => {
    if (signingOut) return;
    account.close();
    setSigningOut(true);
    try {
      await toastAction(signOut, {
        success: t('auth.signedOut'),
        error: 'No se pudo cerrar la sesión. Vuelve a intentarlo.',
        rethrow: false,
      });
    } finally {
      setSigningOut(false);
    }
  }, [account, toastAction, signOut, signingOut, t]);

  const runFromMenu = (action: () => void) => {
    account.close();
    closeCompactPanel();
    action();
  };

  const initials = user ? initialsOf(user.displayName, user.email) : '';

  const panelVisible = expanded || peeking;

  const renderPanelBody = (pinned: boolean) => (
    <>
      <div className="flex h-11 shrink-0 items-center justify-between pl-3.5 pr-1.5">
        <h2 className="truncate text-base font-semibold tracking-tight">{shownGroup.label}</h2>
        <div className="relative shrink-0">
          <Button variant="none" size="none"
            data-testid="sidebar-toggle"
            aria-label={pinned ? 'Alternar barra lateral' : 'Fijar panel'}
            aria-expanded={pinned}
            onClick={() => toggleExpanded(false)}
            className="flex size-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-[color,background-color,transform] duration-150 ease-[var(--ease-out)] hover:bg-[color:color-mix(in_srgb,var(--text-primary)_8%,transparent)] hover:text-[var(--text-primary)] active:scale-[0.94] motion-reduce:active:scale-100"
          >
            {pinned ? <PanelLeft className="size-[15px]" /> : <Pin className="size-[15px]" />}
          </Button>
          <HoverTooltip label={pinned ? 'Ocultar panel' : 'Fijar panel'} shortcut="Ctrl+B" />
        </div>
      </div>

      <nav aria-label={shownGroup.label} className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto overflow-x-hidden px-1.5 pb-1.5">
        {shownGroup.tabs.map((tabId) => {
          const tab = TAB_BY_ID[tabId];
          const isActive = highlightedTab === tabId;
          const Icon = ICONS[tabId];
          return (
            <Button variant="none" size="none"
              key={tabId}
              onClick={() => openTab(tabId)}
              onMouseEnter={() => prefetch.schedule(tabId)}
              onMouseLeave={prefetch.cancel}
              onFocus={() => prefetch.focus(tabId)}
              aria-current={isActive ? 'page' : undefined}
              data-active={isActive ? 'true' : undefined}
              className={cn(
                PANEL_ROW,
                isActive
                  ? 'bg-[color:color-mix(in_srgb,var(--text-primary)_9%,transparent)] font-medium text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[color:color-mix(in_srgb,var(--text-primary)_5%,transparent)] hover:text-[var(--text-primary)]',
              )}
            >
              <Icon className={cn('size-[15px] shrink-0', isActive && 'text-[var(--accent-text)]')} strokeWidth={1.75} />
              <span className="min-w-0 truncate">{tab.label}</span>
            </Button>
          );
        })}
      </nav>
    </>
  );

  return (
    <div data-slot="sidebar-shell" className={cn('relative flex min-h-0 min-w-0 flex-1 flex-col sm:flex-row sm:pb-2', RAIL_BG)}>
      <aside
        data-testid="app-sidebar"
        data-expanded={expanded ? 'true' : 'false'}
        data-peeking={peeking ? 'true' : 'false'}
        data-slot="sidebar"
        aria-label="Barra lateral de navegación"
        className="flex min-w-0 shrink-0 items-center gap-1 px-1 py-1 sm:w-[52px] sm:flex-col sm:gap-1.5 sm:px-0 sm:py-2"
        onMouseLeave={schedulePeekClose}
      >
        <nav aria-label="Grupos" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] sm:flex-none sm:flex-col sm:gap-1.5 sm:overflow-visible">
          {NAV_GROUPS.map((group) => {
            const Icon = group.icon;
            const isShown = panelVisible && group.id === shownGroupId;
            const hasActive = group.id === activeGroupId;
            const directTab = RAIL_DIRECT_TABS[group.id];
            return (
              <div key={group.id} className="flex flex-col items-center gap-1.5">
                <div className="relative">
                  <Button variant="none" size="none"
                    data-testid={`sidebar-group-${group.id}`}
                    aria-label={group.label}
                    aria-pressed={isShown}
                    onClick={() => (directTab ? openTab(directTab) : showGroup(group.id))}
                    onMouseEnter={directTab ? () => prefetch.schedule(directTab) : () => !compact && peekGroup(group.id)}
                    onMouseLeave={prefetch.cancel}
                    onFocus={directTab ? () => prefetch.focus(directTab) : () => !compact && peekGroup(group.id, true)}
                    className={cn(RAIL_ICON, isShown || (!panelVisible && hasActive) ? RAIL_ICON_ON : RAIL_ICON_IDLE)}
                  >
                    <Icon className="size-[18px]" strokeWidth={1.6} />
                  </Button>
                  {expanded && <HoverTooltip label={group.label} />}
                </div>
              </div>
            );
          })}
        </nav>

        <div className="flex shrink-0 items-center justify-end gap-1 self-stretch sm:flex-1 sm:flex-col sm:gap-1.5" onMouseEnter={schedulePeekClose}>
          <AfterFirstPaint fallback={<div className="size-9" aria-hidden />}>
            <TaskNotificationsBell
              triggerClassName={cn(RAIL_ICON, RAIL_ICON_IDLE)}
              onOpenEspacios={() => openTab('espacios')}
            />
          </AfterFirstPaint>

          <div className="relative">
            <Button variant="none" size="none"
              ref={account.triggerRef}
              data-testid="sidebar-account-button"
              aria-label="Abrir menú de cuenta"
              aria-haspopup="menu"
              aria-expanded={account.isOpen}
              onClick={account.toggle}
              className={cn(
                'flex size-10 items-center justify-center rounded-full bg-[var(--accent-primary)] sm:size-7 text-xs font-semibold text-[var(--text-on-accent)] transition-[filter,box-shadow,transform] duration-150 ease-[var(--ease-out)] hover:brightness-110 active:scale-[0.96] motion-reduce:active:scale-100',
                account.isOpen && 'ring-2 ring-[color:color-mix(in_srgb,var(--accent-primary)_45%,transparent)] ring-offset-2 ring-offset-transparent',
              )}
            >
              {user ? initials : <User className="size-[15px]" />}
            </Button>
            {!account.isOpen && <HoverTooltip label="Cuenta" />}
          </div>
        </div>
      </aside>

      <div className="relative isolate flex min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--bg-base)] sm:rounded-l-2xl sm:after:pointer-events-none sm:after:absolute sm:after:inset-0 sm:after:z-10 sm:after:rounded-l-2xl sm:after:border sm:after:border-r-0 sm:after:border-[color:color-mix(in_srgb,var(--text-primary)_8%,transparent)]">
        {expanded && (
          <Button variant="none" size="none" aria-label="Cerrar navegación" tabIndex={-1}
            onClick={() => setExpanded(false)}
            className="absolute inset-0 z-10 bg-[color:color-mix(in_srgb,var(--bg-base)_70%,transparent)] sm:hidden"
          />
        )}
        <div
          aria-hidden={!expanded}
          inert={!expanded ? true : undefined}
          className={cn(
            'absolute inset-y-0 left-0 z-20 shrink-0 sm:relative sm:inset-auto sm:z-auto sm:rounded-l-2xl',
            expanded ? 'sm:w-[232px]' : 'pointer-events-none w-0',
          )}
        >
          <div
            className={cn(
              'flex h-full w-[min(232px,80vw)] flex-col border-r border-[var(--sidebar-border)] bg-[var(--bg-surface)] text-[var(--sidebar-foreground)] absolute inset-y-0 left-0 z-[5] sm:w-[232px] sm:rounded-l-2xl transition-transform duration-[260ms] ease-[var(--ease-drawer)] motion-reduce:transition-none',
              expanded ? 'translate-x-0' : '-translate-x-full',
              snapPanelClass,
            )}
          >
            {showPanelBody && renderPanelBody(true)}
          </div>
        </div>

        <div className="contents" inert={compact && expanded ? true : undefined}>{children}</div>
      </div>

      {!expanded && (
        <div
          data-testid="sidebar-peek"
          aria-hidden={!peeking}
          inert={!peeking ? true : undefined}
          onMouseEnter={cancelPeekTimer}
          onMouseLeave={schedulePeekClose}
          className={cn(
            'absolute z-40 hidden flex-col rounded-lg sm:flex [-webkit-app-region:no-drag] border border-[color:color-mix(in_srgb,var(--text-primary)_7%,transparent)] bg-[color:color-mix(in_srgb,var(--text-primary)_4%,var(--bg-surface))] text-[var(--sidebar-foreground)] shadow-lg transition-[opacity,transform] duration-200 ease-[var(--ease-out)] motion-reduce:transition-none',
            peeking ? 'translate-x-0 opacity-100' : 'pointer-events-none -translate-x-2 opacity-0',
          )}
          style={{ top: PEEK_INSET, bottom: PEEK_INSET + 8, left: RAIL_WIDTH + PEEK_INSET, width: PANEL_WIDTH }}
        >
          {renderPanelBody(false)}
        </div>
      )}

      {account.isOpen && createPortal(
        <div
          ref={account.popupRef}
          role="menu"
          aria-label="Cuenta"
          data-testid="sidebar-account-menu"
          className="sidebar-menu-in fixed z-50 flex flex-col overflow-y-auto rounded-xl border border-[var(--border-medium)] bg-[color:color-mix(in_srgb,var(--text-primary)_4%,var(--bg-surface))] p-1 text-[var(--popover-foreground)] shadow-lg"
          style={{
            top: account.position?.top ?? -9999,
            maxHeight: account.position?.maxHeight,
            left: account.position?.left ?? -9999,
            width: account.position?.width ?? ACCOUNT_MENU_WIDTH,
            visibility: account.position ? 'visible' : 'hidden',
          }}
        >
          <div className="flex items-center gap-2.5 px-2.5 pb-2.5 pt-2">
            <span
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-sm font-semibold text-[var(--text-on-accent)]"
              aria-hidden="true"
            >
              {user ? initials : <User className="size-4" />}
            </span>
            {user ? (
              <div className="flex min-w-0 flex-col">
                {user.displayName && <span className="truncate text-base font-semibold">{user.displayName}</span>}
                <span className="truncate text-sm text-[var(--text-secondary)]">{user.email}</span>
              </div>
            ) : (
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-base font-semibold">Sin sesión</span>
                <span className="truncate text-sm text-[var(--text-secondary)]">Inicia sesión para usar Espacios</span>
              </div>
            )}
          </div>
          <div className="-mx-1 mb-1 h-px bg-[var(--border-subtle)]" />
          <Button variant="none" size="none" role="menuitem" disabled className={MENU_ITEM}>
            <User className={MENU_ICON} />
            Cuenta
          </Button>
          {onOpenSettings && (
            <Button variant="none" size="none" role="menuitem" onClick={() => runFromMenu(onOpenSettings)} className={MENU_ITEM}>
              <Settings className={MENU_ICON} />
              Configuración
            </Button>
          )}
          <div className="-mx-1 my-1 h-px bg-[var(--border-subtle)]" />
          {user ? (
          <Button variant="none" size="none"
            role="menuitem"
            data-testid="sidebar-signout-button"
            disabled={signingOut}
            onClick={handleSignOut}
            className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-base text-[var(--accent-red)] transition-colors duration-150 hover:bg-[color:color-mix(in_srgb,var(--accent-red)_12%,transparent)] disabled:opacity-50"
          >
            <LogOut className="size-[15px]" />
            {t('auth.signOut')}
          </Button>
          ) : (
            <Button variant="none" size="none"
              role="menuitem"
              data-testid="sidebar-signin-button"
              onClick={() => runFromMenu(() => onTabChange('espacios'))}
              className={MENU_ITEM}
            >
              <LogIn className={MENU_ICON} />
              Iniciar sesión
            </Button>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
