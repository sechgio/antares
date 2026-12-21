import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import ToastContainer from '../../ui/Toast';
import Sidebar from '../Sidebar';
import { TAB_DEFINITIONS, type TabId } from '../../../navigation';
import { ToastProvider } from '../../../hooks/useToast';

const mockSignOut = vi.fn(async () => {});
const TEST_USER = { id: 'u1', email: 'user@test.com', displayName: 'Test User', isAdmin: false, createdAt: '' };
let mockUser: typeof TEST_USER | null = TEST_USER;

vi.mock('../../../auth/AuthContext', () => ({
  useAuth: () => ({
    user: mockUser,
    signOut: mockSignOut,
  }),
}));

vi.mock('../TaskNotificationsBell', () => ({
  default: ({ onOpenEspacios }: { onOpenEspacios?: () => void }) => (
    <button type="button" data-testid="titlebar-notifications-button" onClick={onOpenEspacios}>Notificaciones</button>
  ),
}));

const GROUP_IDS = ['general', 'produccion', 'reportes', 'herramientas', 'agent', 'design', 'complementos'];

function renderSidebar(props: { activeTab?: TabId; onTabChange?: (tab: TabId) => void; onPrefetchTab?: (tab: TabId) => void; onOpenSettings?: () => void; expanded?: boolean } = {}) {
  const view = render(
    <ToastProvider>
      <Sidebar activeTab={props.activeTab ?? 'convert'} onTabChange={props.onTabChange ?? vi.fn()}
        onPrefetchTab={props.onPrefetchTab} onOpenSettings={props.onOpenSettings} />
    </ToastProvider>,
  );
  if (props.expanded ?? true) fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
  return view;
}

function panel() {
  return screen.getByRole('navigation', { name: (name) => name !== 'Grupos' });
}

describe('Sidebar', () => {
  beforeEach(() => {
    localStorage.clear();
    mockSignOut.mockClear();
    mockUser = TEST_USER;
  });

  it('shows the notifications bell in the rail and opens Espacios from it', async () => {
    const onTabChange = vi.fn();
    renderSidebar({ onTabChange });

    const aside = screen.getByTestId('app-sidebar');
    fireEvent.click(await within(aside).findByTestId('titlebar-notifications-button'));

    expect(onTabChange).toHaveBeenCalledWith('espacios');
  });

  it('keeps the account avatar and menu without a session, offering sign-in', () => {
    mockUser = null;
    const onTabChange = vi.fn();
    renderSidebar({ onTabChange });

    fireEvent.click(screen.getByTestId('sidebar-account-button'));
    const menu = screen.getByRole('menu', { name: 'Cuenta' });

    expect(within(menu).getByText('Sin sesión')).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-signout-button')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Iniciar sesión' }));
    expect(onTabChange).toHaveBeenCalledWith('espacios');
  });

  it('does not show the removed brand tagline', () => {
    const removedTagline = ['Precision', 'tools'].join(' ');

    renderSidebar();

    expect(screen.queryByText(removedTagline)).not.toBeInTheDocument();
  });

  it('does not render the removed sidebar search shortcut', () => {
    renderSidebar();

    expect(screen.queryByText('Buscar')).not.toBeInTheDocument();
    expect(screen.queryByText('Ctrl+K')).not.toBeInTheDocument();
  });

  it('renders the panel toggle with the expected label and tooltip', () => {
    renderSidebar();

    const toggle = screen.getByRole('button', { name: 'Alternar barra lateral' });
    expect(toggle).not.toHaveAttribute('title');
    fireEvent.focus(toggle);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Ocultar panel');
  });

  it('shows the group of the active tab in the panel', () => {
    renderSidebar({ activeTab: 'sellador' });

    expect(screen.getByRole('heading', { name: 'Producción' })).toBeInTheDocument();
    const items = within(panel()).getAllByRole('button').map((node) => node.textContent);
    expect(items).toEqual(['Conversión', 'Formatos PDF', 'Sellador', 'Generar Padrones', 'Generar Volantes']);
    expect(within(panel()).getByRole('button', { name: 'Sellador' })).toHaveAttribute('aria-current', 'page');
  });

  it('keeps the current item when a pending navigation is cancelled', () => {
    renderSidebar();
    const current = within(panel()).getByRole('button', { name: 'Conversión' });
    fireEvent.click(within(panel()).getByRole('button', { name: 'Sellador' }));
    fireEvent.click(current);
    expect(current).toHaveAttribute('aria-current', 'page');
  });

  it('discards a previously browsed group when returning by shortcut', () => {
    const sidebar = (activeTab: TabId) => (
      <ToastProvider>
        <Sidebar activeTab={activeTab} onTabChange={vi.fn()} />
      </ToastProvider>
    );
    const { rerender } = render(sidebar('technicalReports'));
    fireEvent.click(screen.getByTestId('sidebar-group-produccion'));
    expect(panel()).toHaveAccessibleName('Producción');
    rerender(sidebar('convert'));
    rerender(sidebar('technicalReports'));
    expect(panel()).toHaveAccessibleName('Reportes');
    expect(within(panel()).getByText('Informes técnicos').closest('button')).toHaveAttribute('aria-current', 'page');
  });

  it('switches the panel group from the rail without navigating', () => {
    const onTabChange = vi.fn();
    renderSidebar({ onTabChange });

    fireEvent.click(screen.getByTestId('sidebar-group-herramientas'));

    expect(screen.getByRole('heading', { name: 'Herramientas' })).toBeInTheDocument();
    expect(within(panel()).getByRole('button', { name: 'Optimizador' })).toBeInTheDocument();
    expect(onTabChange).not.toHaveBeenCalled();
  });

  it('reaches every navigation section through its rail group', () => {
    const onTabChange = vi.fn();
    renderSidebar({ onTabChange });

    const seen = new Set<string>();
    for (const id of GROUP_IDS) {
      fireEvent.click(screen.getByTestId(`sidebar-group-${id}`));
      for (const node of within(panel()).getAllByRole('button')) seen.add(node.textContent ?? '');
    }
    const opened = onTabChange.mock.calls.map(([tab]) => TAB_DEFINITIONS.find((item) => item.id === tab)?.label ?? '');

    expect([...seen, ...opened].sort()).toEqual(TAB_DEFINITIONS.map((tab) => tab.label).sort());
  });

  it('shows group name tooltips on the rail', () => {
    renderSidebar();

    const reportes = screen.getByRole('button', { name: 'Reportes' });
    expect(reportes).not.toHaveAttribute('title');
    fireEvent.focus(reportes);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Reportes');
  });

  it('collapses the panel with the toggle and reopens it from the rail', () => {
    renderSidebar();

    const sidebar = screen.getByTestId('app-sidebar');
    expect(sidebar).toHaveAttribute('data-expanded', 'true');

    fireEvent.click(screen.getByTestId('sidebar-toggle'));
    expect(sidebar).toHaveAttribute('data-expanded', 'false');

    fireEvent.click(screen.getByTestId('sidebar-group-reportes'));
    expect(sidebar).toHaveAttribute('data-expanded', 'true');
    expect(screen.getByRole('heading', { name: 'Reportes' })).toBeInTheDocument();
  });

  it('closes compact navigation after opening a module or dismissing it', () => {
    const fallback = window.matchMedia;
    window.matchMedia = (query) => ({ ...fallback(query), matches: query === '(width < 640px)' });
    try {
      const onTabChange = vi.fn();
      renderSidebar({ onTabChange, expanded: false });
      const sidebar = screen.getByTestId('app-sidebar');
      const reports = screen.getByTestId('sidebar-group-reportes');
      fireEvent.focus(reports);
      expect(sidebar).toHaveAttribute('data-peeking', 'false');
      fireEvent.click(reports);
      expect(sidebar).toHaveAttribute('data-expanded', 'true');
      fireEvent.click(within(panel()).getByRole('button', { name: 'Reportes de Campo' }));
      expect(onTabChange).toHaveBeenCalledWith('reportesCampo');
      expect(sidebar).toHaveAttribute('data-expanded', 'false');
      fireEvent.click(reports);
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(sidebar).toHaveAttribute('data-expanded', 'false');
      fireEvent.click(reports);
      fireEvent.click(screen.getByRole('button', { name: 'Cerrar navegación' }));
      expect(sidebar).toHaveAttribute('data-expanded', 'false');
    } finally {
      window.matchMedia = fallback;
    }
  });

  it('keeps the panel content mounted while the collapse transition runs', () => {
    vi.useFakeTimers();
    try {
      renderSidebar();
      const heading = screen.getByRole('heading', { name: 'Producción' });

      fireEvent.click(screen.getByTestId('sidebar-toggle'));
      expect(heading).toBeInTheDocument();

      act(() => { vi.advanceTimersByTime(300); });
      expect(heading).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('collapses instantly when toggled with Ctrl+B', () => {
    renderSidebar();
    const heading = screen.getByRole('heading', { name: 'Producción' });

    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });

    expect(screen.getByTestId('app-sidebar')).toHaveAttribute('data-expanded', 'false');
    expect(heading).not.toBeInTheDocument();
  });

  it('collapses the panel when clicking the group already shown', () => {
    renderSidebar();

    fireEvent.click(screen.getByTestId('sidebar-group-produccion'));

    expect(screen.getByTestId('app-sidebar')).toHaveAttribute('data-expanded', 'false');
  });

  it('peeks the hovered group as a floating panel when the panel is not pinned', () => {
    vi.useFakeTimers();
    try {
      renderSidebar();
      fireEvent.click(screen.getByTestId('sidebar-toggle'));

      fireEvent.mouseEnter(screen.getByTestId('sidebar-group-herramientas'));
      act(() => { vi.advanceTimersByTime(120); });
      const peek = screen.getByTestId('sidebar-peek');
      expect(peek).toHaveAttribute('aria-hidden', 'false');
      expect(within(peek).getByRole('heading', { name: 'Herramientas' })).toBeInTheDocument();
      expect(screen.getByTestId('app-sidebar')).toHaveAttribute('data-expanded', 'false');

      fireEvent.mouseLeave(screen.getByTestId('app-sidebar'));
      fireEvent.mouseEnter(peek);
      act(() => { vi.advanceTimersByTime(500); });
      expect(peek).toHaveAttribute('aria-hidden', 'false');

      fireEvent.mouseLeave(peek);
      act(() => { vi.advanceTimersByTime(500); });
      expect(peek).toHaveAttribute('aria-hidden', 'true');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not peek when the pointer only passes over a rail icon', () => {
    vi.useFakeTimers();
    try {
      renderSidebar();
      fireEvent.click(screen.getByTestId('sidebar-toggle'));

      fireEvent.mouseEnter(screen.getByTestId('sidebar-group-herramientas'));
      fireEvent.mouseLeave(screen.getByTestId('app-sidebar'));
      act(() => { vi.advanceTimersByTime(500); });

      expect(screen.getByTestId('sidebar-peek')).toHaveAttribute('aria-hidden', 'true');
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens Agent from its rail icon without peeking or opening the panel', () => {
    const onTabChange = vi.fn();
    const onPrefetchTab = vi.fn();
    renderSidebar({ onTabChange, onPrefetchTab });
    const sidebar = screen.getByTestId('app-sidebar');
    fireEvent.click(screen.getByTestId('sidebar-toggle'));

    const agentIcon = screen.getByTestId('sidebar-group-agent');
    vi.useFakeTimers();
    try {
      fireEvent.mouseEnter(agentIcon);
      expect(onPrefetchTab).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(120));
      expect(onPrefetchTab).toHaveBeenCalledWith('agent');
    } finally {
      vi.useRealTimers();
    }
    onPrefetchTab.mockClear();
    fireEvent.focus(agentIcon);
    expect(onPrefetchTab).toHaveBeenCalledWith('agent');
    expect(onTabChange).not.toHaveBeenCalled();

    const peek = screen.getByTestId('sidebar-peek');
    expect(peek).toHaveAttribute('aria-hidden', 'true');
    expect(sidebar).toHaveAttribute('data-expanded', 'false');

    fireEvent.click(agentIcon);

    expect(onTabChange).toHaveBeenCalledWith('agent');
    expect(sidebar).toHaveAttribute('data-expanded', 'false');
    expect(peek).toHaveAttribute('aria-hidden', 'true');
  });

  it('cancels speculative loads when crossing items or leaving the sidebar', () => {
    vi.useFakeTimers();
    try {
      const onPrefetchTab = vi.fn();
      const { unmount } = renderSidebar({ onPrefetchTab, activeTab: 'previewPanel' });
      const canvas = within(panel()).getByRole('button', { name: 'Canvas' });
      const agent = screen.getByTestId('sidebar-group-agent');
      fireEvent.mouseEnter(canvas);
      fireEvent.mouseLeave(canvas);
      fireEvent.mouseEnter(agent);
      fireEvent.mouseLeave(agent);
      act(() => vi.advanceTimersByTime(150));
      expect(onPrefetchTab).not.toHaveBeenCalled();
      fireEvent.focus(canvas);
      expect(onPrefetchTab).toHaveBeenCalledExactlyOnceWith('canvas');
      fireEvent.mouseEnter(agent);
      unmount();
      act(() => vi.advanceTimersByTime(150));
      expect(onPrefetchTab).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens Design directly from its own rail entry below Agent', () => {
    const onTabChange = vi.fn();
    renderSidebar({ onTabChange });

    const groups = screen.getAllByTestId(/^sidebar-group-/).map((node) => node.dataset.testid);
    expect(groups.indexOf('sidebar-group-design')).toBe(groups.indexOf('sidebar-group-agent') + 1);
    fireEvent.click(screen.getByTestId('sidebar-group-reportes'));
    expect(within(panel()).queryByRole('button', { name: 'Design' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('sidebar-group-design'));
    expect(onTabChange).toHaveBeenCalledWith('design');
  });

  it('pins the peeked panel from its header button', () => {
    vi.useFakeTimers();
    try {
      renderSidebar();
      fireEvent.click(screen.getByTestId('sidebar-toggle'));

      fireEvent.mouseEnter(screen.getByTestId('sidebar-group-reportes'));
      act(() => { vi.advanceTimersByTime(120); });
      fireEvent.click(within(screen.getByTestId('sidebar-peek')).getByRole('button', { name: 'Fijar panel' }));

      expect(screen.getByTestId('app-sidebar')).toHaveAttribute('data-expanded', 'true');
      expect(screen.queryByTestId('sidebar-peek')).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Reportes' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes the peek after choosing a section', () => {
    vi.useFakeTimers();
    try {
      const onTabChange = vi.fn();
      renderSidebar({ onTabChange });
      fireEvent.click(screen.getByTestId('sidebar-toggle'));

      fireEvent.mouseEnter(screen.getByTestId('sidebar-group-herramientas'));
      act(() => { vi.advanceTimersByTime(120); });
      fireEvent.click(within(screen.getByTestId('sidebar-peek')).getByRole('button', { name: 'Ubicaciones' }));

      expect(onTabChange).toHaveBeenCalledWith('ubicaciones');
      expect(screen.getByTestId('sidebar-peek')).toHaveAttribute('aria-hidden', 'true');
    } finally {
      vi.useRealTimers();
    }
  });

  it('toggles the panel with Ctrl+B', () => {
    renderSidebar();

    const sidebar = screen.getByTestId('app-sidebar');
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(sidebar).toHaveAttribute('data-expanded', 'false');

    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(sidebar).toHaveAttribute('data-expanded', 'true');
  });

  it('starts with the panel hidden', () => {
    renderSidebar({ expanded: false });

    expect(screen.getByTestId('app-sidebar')).toHaveAttribute('data-expanded', 'false');
  });

  it('calls onTabChange when a navigation item is clicked', () => {
    const onTabChange = vi.fn();
    renderSidebar({ onTabChange });

    fireEvent.click(screen.getByRole('button', { name: 'Conversión' }));
    expect(onTabChange).toHaveBeenCalledWith('convert');
  });

  it('does not render history or appearance as sidebar navigation items', () => {
    renderSidebar();

    expect(screen.queryByRole('button', { name: 'Historial' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apariencia' })).not.toBeInTheDocument();
  });

  it('opens the account menu with the user identity', () => {
    renderSidebar();

    expect(screen.queryByTestId('sidebar-account-menu')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('sidebar-account-button'));

    const menu = screen.getByRole('menu', { name: 'Cuenta' });
    expect(within(menu).getByText('Test User')).toBeInTheDocument();
    expect(within(menu).getByText('user@test.com')).toBeInTheDocument();
    expect(screen.getByTestId('sidebar-account-button')).toHaveTextContent('TU');
  });

  it('opens settings from the account menu and closes it', () => {
    const onOpenSettings = vi.fn();
    renderSidebar({ onOpenSettings });

    fireEvent.click(screen.getByTestId('sidebar-account-button'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Configuración' }));

    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('sidebar-account-menu')).not.toBeInTheDocument();
  });

  it('lists only the account menu entries the app supports', () => {
    renderSidebar({ onOpenSettings: vi.fn() });

    fireEvent.click(screen.getByTestId('sidebar-account-button'));
    const items = screen.getAllByRole('menuitem').map((node) => node.textContent);

    expect(items).toEqual(['Cuenta', 'Configuración', 'Cerrar sesión']);
    expect(screen.getByRole('menuitem', { name: 'Cuenta' })).toBeDisabled();
  });

  it('shows a failed sign-out and lets the user retry', async () => {
    mockSignOut.mockRejectedValueOnce(new Error('No se pudo cerrar la sesión'));
    render(<ToastProvider><Sidebar activeTab="convert" onTabChange={vi.fn()} /><ToastContainer /></ToastProvider>);
    const signOut = () => {
      fireEvent.click(screen.getByTestId('sidebar-account-button'));
      fireEvent.click(screen.getByTestId('sidebar-signout-button'));
    };
    signOut();
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo cerrar la sesión');
    signOut();
    expect(mockSignOut).toHaveBeenCalledTimes(2);
  });

  it('calls signOut from the account menu', () => {
    renderSidebar();

    fireEvent.click(screen.getByTestId('sidebar-account-button'));
    fireEvent.click(screen.getByTestId('sidebar-signout-button'));

    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });
});
