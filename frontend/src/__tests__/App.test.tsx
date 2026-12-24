import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../App';
import { findSidebarTab } from './sidebarNav';
import { TAB_DEFINITIONS } from '../navigation';
import * as idle from '../utils/staggeredIdle';
import { connectionsApi } from '../api/connectionsApi';
import { aiProvidersApi } from '../api/aiProvidersApi';
import { mcpApi } from '../api/mcpApi';
import { agentApi } from '../api/agentApi';
import { api } from '../api';
import { cachedTranscript, storeTranscript, type TranscriptSnapshot } from '../components/agent/transcriptCache';

const { agentViewReady, releaseAgentView } = vi.hoisted(() => {
  let releaseAgentView = () => {};
  const agentViewReady = new Promise<void>((resolve) => { releaseAgentView = resolve; });
  return { agentViewReady, releaseAgentView };
});

vi.mock('../components/agent', async (importOriginal) => {
  await agentViewReady;
  return importOriginal();
});

const { mockSupabase } = vi.hoisted(() => {
  const empty = { data: [] as unknown[], error: null };

  function createThenableChain(): Record<string, unknown> {
    const chain: Record<string, unknown> = {};
    const api = {
      select: vi.fn(() => chain),
      insert: vi.fn(() => chain),
      update: vi.fn(() => chain),
      delete: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      in: vi.fn(() => chain),
      is: vi.fn(() => chain),
      neq: vi.fn(() => chain),
      gte: vi.fn(() => chain),
      lte: vi.fn(() => chain),
      limit: vi.fn(() => chain),
      order: vi.fn(() => chain),
      single: vi.fn(async () => ({ data: null, error: null })),
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve(empty).then(resolve, reject),
    };
    Object.assign(chain, api);
    return chain;
  }

  const channel = {
    on: vi.fn(function (this: unknown) {
      return this;
    }),
    subscribe: vi.fn((cb?: (status: string) => void) => {
      if (typeof cb === 'function') cb('SUBSCRIBED');
      return { unsubscribe: vi.fn() };
    }),
  };
  return {
    mockSupabase: {
      from: vi.fn(() => createThenableChain()),
      rpc: vi.fn(async () => ({ data: [], error: null })),
      channel: vi.fn(() => channel),
      removeChannel: vi.fn(),
    },
  };
});

vi.mock('../lib/supabase', () => ({ supabase: mockSupabase }));

const authUser = vi.hoisted(() => ({ id: 'test' }));

vi.mock('../auth/AuthContext', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
  useAuth: () => ({
    user: { id: authUser.id, email: 'test@test.com', displayName: 'Test', isAdmin: true, createdAt: '' },
    loading: false,
    error: null,
    signIn: async () => ({ error: null }),
    signUp: async () => ({ error: null }),
    signOut: async () => {},
  }),
}));

describe('App', () => {
  it('muestra la importación de la vista inicial en el primer render', () => {
    const { container } = render(<App />);
    expect(container.querySelector('main input[accept=".csv,.xlsx,.xls"]')).toBeInTheDocument();
    expect(screen.queryByText('Cargando...')).not.toBeInTheDocument();
  });

  it('espera a que el usuario se interese por Formatos antes de precargar el catálogo', async () => {
    const list = vi.spyOn(api, 'formatosList').mockResolvedValue({ formats: [] });
    vi.stubEnv('MODE', 'production');
    vi.stubGlobal('requestIdleCallback', (fn: () => void) => { fn(); return 1; });
    vi.stubGlobal('cancelIdleCallback', vi.fn());
    try {
      const { unmount } = render(<App />);
      const tab = await findSidebarTab('Formatos PDF');
      expect(list).not.toHaveBeenCalled();
      fireEvent.focus(tab);
      expect(list).toHaveBeenCalledOnce();
      unmount();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      list.mockRestore();
    }
  });

  it('no programa la descarga de todas las vistas al arrancar', () => {
    const schedule = vi.spyOn(idle, 'runStaggeredIdle').mockReturnValue(() => {});
    vi.stubEnv('MODE', 'production');
    try {
      render(<App />);
      expect(schedule).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      schedule.mockRestore();
    }
  });

  it('shows an Electron-only message when the preload bridge is unavailable', () => {
    const electronAPI = window.electronAPI;
    window.electronAPI = undefined;

    render(<App />);

    expect(screen.getByText('Abre Antares desde la aplicacion de escritorio')).toBeInTheDocument();
    expect(screen.queryByText('Arrastra imágenes o videos aquí')).not.toBeInTheDocument();

    window.electronAPI = electronAPI;
  });

  it('olvida las conversaciones en caché al cambiar de usuario', () => {
    const snapshot = { messages: [{ role: 'user', content: 'hola', ts: 1 }], running: false, pending_approvals: [] } as unknown as TranscriptSnapshot;
    const { rerender } = render(<App />);
    storeTranscript('c1', snapshot);
    rerender(<App />);
    expect(cachedTranscript('c1')).toBeDefined();
    authUser.id = 'otro';
    try {
      rerender(<App />);
      expect(cachedTranscript('c1')).toBeUndefined();
    } finally {
      authUser.id = 'test';
    }
  });

  it('loads the conversation list during Agent navigation and reuses it when the view mounts', async () => {
    const session = { id: 'restored', title: 'Historial', provider: 'local', model: 'test',
      created_at: 1, updated_at: 1, last_error: null };
    const list = vi.spyOn(agentApi, 'agentSessionsList').mockResolvedValue({ sessions: [session] });
    const messages = vi.spyOn(agentApi, 'agentMessagesList').mockResolvedValue({
      messages: [{ role: 'assistant', content: 'Mensaje restaurado', ts: 1 }],
      running: false,
      pending_approvals: [],
    });
    localStorage.setItem('antares-agent-session', session.id);
    try {
      render(<App />);
      const agent = screen.getByTestId('sidebar-group-agent');
      await act(async () => {
        fireEvent.click(agent);
        fireEvent.click(agent);
      });
      expect(list).toHaveBeenCalledExactlyOnceWith(true);
      expect(messages).not.toHaveBeenCalled();

      await act(async () => {
        releaseAgentView();
        await import('../components/agent');
      });
      expect(await screen.findByText('Mensaje restaurado')).toBeVisible();
      expect(list).toHaveBeenCalledTimes(1);
      expect(messages).toHaveBeenCalledWith(session.id);

      fireEvent.click(await findSidebarTab('Conversión'));
      await screen.findByText(/Arrastra imágenes o videos aquí/);
      fireEvent.click(screen.getByTestId('sidebar-group-agent'));
      expect(await screen.findByText('Mensaje restaurado')).toBeVisible();
      expect(list).toHaveBeenCalledTimes(2);
    } finally {
      releaseAgentView();
      localStorage.removeItem('antares-agent-session');
      list.mockRestore();
      messages.mockRestore();
    }
  });

  it('keeps window controls outside the collapsible navigation', async () => {
    render(<App />);
    const toggle = await screen.findByTestId('sidebar-toggle');
    const titlebar = screen.getByTestId('app-titlebar');
    const groups = within(screen.getByRole('navigation', { name: 'Grupos' }));
    expect(groups.getByRole('button', { name: 'Producción' })).toBeInTheDocument();
    expect(groups.getAllByRole('button').length).toBeGreaterThanOrEqual(4);

    expect(titlebar.closest('[data-slot="sidebar-shell"]')).toBeNull();
    expect(screen.getByTestId('app-sidebar')).toHaveAttribute('data-expanded', 'false');
    fireEvent.click(toggle);

    expect(screen.getByTestId('app-sidebar')).toHaveAttribute('data-expanded', 'true');
    expect(within(titlebar).getByRole('button', { name: 'Cerrar' })).toBeVisible();
  });

  it('can open Espacios tab', async () => {
    render(<App />);
    fireEvent.click(await findSidebarTab('Espacios'));
    await waitFor(
      () => {
        expect(screen.queryByText(/Cargando espacios/i)).not.toBeInTheDocument();
      },
      { timeout: 15000 },
    );
    expect(
      await screen.findByRole('button', { name: /Crear primer espacio/i }, { timeout: 15000 }),
    ).toBeInTheDocument();
  }, 30000);

  it('keeps conversion empty-state actions visible before files are selected', async () => {
    render(<App />);
    fireEvent.click(await findSidebarTab('Conversión'));
    await waitFor(
      () => {
        expect(screen.getByText(/Arrastra imágenes o videos aquí/i)).toBeInTheDocument();
      },
      { timeout: 8000 },
    );
    expect(await screen.findByRole('button', { name: /Seleccionar archivos/i }, { timeout: 8000 })).toBeInTheDocument();
  }, 20000);

  it('opens Reportes de Campo from the sidebar', async () => {
    render(<App />);
    fireEvent.click(await findSidebarTab(/Reportes de Campo/i));

    expect(await screen.findByRole('heading', { name: /Paneles/i }, { timeout: 10000 })).toBeInTheDocument();
  }, 15000);

  it('opens Informes tecnicos from the sidebar', async () => {
    render(<App />);
    fireEvent.click(await findSidebarTab(/Informes técnicos|Informes tecnicos/i));

    expect(
      await screen.findByRole('heading', { name: /Informes técnicos|Informes tecnicos/i }, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it('renders the image optimizer without its title in a full-height workspace', async () => {
    render(<App />);
    fireEvent.click(await findSidebarTab(/Optimizador/i));

    const preset = await screen.findByRole('button', { name: /Optimizar web/i }, { timeout: 15000 });
    const routeViewport = preset.closest('main')?.firstElementChild;

    expect(screen.queryByRole('heading', { name: /Image Optimizer/i })).not.toBeInTheDocument();
    expect(routeViewport).toBeInstanceOf(HTMLElement);
    expect(routeViewport).not.toHaveClass('px-6');
    expect(routeViewport).not.toHaveClass('py-6');
  }, 20000);

  it('does not render the removed shared header for any tool', async () => {
    render(<App />);

    for (const tab of TAB_DEFINITIONS) {
      fireEvent.click(await findSidebarTab(tab.label));
      if (tab.id === 'design') {
        expect(await screen.findByLabelText('Describe lo que quieres generar')).toBeVisible();
      }
      await waitFor(
        () => {
          expect(screen.queryByTestId('app-header')).not.toBeInTheDocument();
        },
        { timeout: 5000 },
      );
      if (tab.id === 'canvas') {
        await waitFor(
          () => {
            expect(document.querySelector('.canvas-app')).toBeTruthy();
          },
          { timeout: 15000 },
        );
      }
    }
  }, 90000);

  it('opens providers below plugins in settings and keeps connections in Complementos', async () => {
    vi.spyOn(connectionsApi, 'connectionsProviders').mockResolvedValue({ providers: [], categories: [] });
    vi.spyOn(aiProvidersApi, 'aiProvidersList').mockResolvedValue({ providers: [] });
    vi.spyOn(mcpApi, 'mcpServersList').mockResolvedValue({
      servers: [
        {
          id: 'test-server',
          name: 'Servidor de prueba',
          transport: 'stdio',
          url: '',
          command: 'test',
          args: [],
          secret_keys: [],
          tools_count: null,
        },
      ],
    });
    const deleteServer = vi.spyOn(mcpApi, 'mcpServerDelete');
    render(<App />);
    await findSidebarTab('Conversión');

    expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('sidebar-account-button'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Configuración' }));
    expect(await screen.findByTestId('settings-modal', {}, { timeout: 8000 })).toBeInTheDocument();

    const sections = within(screen.getByTestId('settings-modal-sidebar')).getAllByRole('button');
    const pluginsIndex = sections.indexOf(screen.getByTestId('settings-section-plugins'));
    expect(sections[pluginsIndex + 1]).toBe(screen.getByTestId('settings-section-providers'));
    expect(screen.queryByTestId('settings-section-connections')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('settings-section-providers'));
    expect(await screen.findByRole('region', { name: 'Modelos personalizados' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('settings-modal-close'));

    fireEvent.click(screen.getByTestId('sidebar-group-complementos'));
    expect(await screen.findByRole('textbox', { name: 'Buscar complementos' }, { timeout: 8000 })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Servidores MCP' })).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Eliminar Servidor de prueba' }));
    const confirmation = await screen.findByRole('alertdialog', { name: 'Eliminar servidor' });
    fireEvent.keyDown(confirmation, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(deleteServer).not.toHaveBeenCalled();
  });
});
