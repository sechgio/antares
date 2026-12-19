import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import TitleBar from './TitleBar';
import { DialogProvider } from '../../hooks/useDialog';
import { setPluginEnabled, TITLEBAR_PLUGINS } from '../../plugins';

vi.mock('./TitleBarPlugins', () => ({
  default: () => <div data-testid="titlebar-plugins" />,
}));

function renderTitleBar() {
  return render(
    <DialogProvider>
      <TitleBar />
    </DialogProvider>,
  );
}

describe('TitleBar', () => {
  it('permite usar los controles de ventana mientras espera para cargar los complementos', async () => {
    let paint!: () => void;
    vi.stubGlobal('PerformanceObserver', class {
      static supportedEntryTypes = ['paint'];
      constructor(callback: (entries: { getEntries: () => { name: string }[] }) => void) {
        paint = () => callback({ getEntries: () => [{ name: 'first-contentful-paint' }] });
      }
      observe() {}
      disconnect() {}
    });
    try {
      renderTitleBar();
      expect(screen.getByRole('button', { name: 'Minimizar' })).toBeEnabled();
      expect(screen.queryByTestId('titlebar-plugins')).toBeNull();
      act(() => paint());
      expect(await screen.findByTestId('titlebar-plugins')).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('updates when each plugin is enabled or disabled without changing hook order', async () => {
    renderTitleBar();
    await screen.findByTestId('titlebar-plugins');

    act(() => setPluginEnabled('radio-live', false));
    expect(screen.queryByTestId('titlebar-plugins')).toBeNull();

    for (const id of TITLEBAR_PLUGINS) {
      act(() => setPluginEnabled(id, true));
      expect(await screen.findByTestId('titlebar-plugins')).toBeInTheDocument();

      act(() => setPluginEnabled(id, false));
      expect(screen.queryByTestId('titlebar-plugins')).toBeNull();
    }
  });

  it('renders a compact window controls bar', () => {
    renderTitleBar();

    const titlebar = screen.getByTestId('app-titlebar');
    expect(titlebar).toHaveClass('app-titlebar', 'sm:h-8');
    expect(titlebar).not.toHaveClass('border-b');
    expect(titlebar).toHaveClass('text-[var(--text-secondary)]');
  });

  it('calls Electron window controls from the custom buttons', () => {
    const minimizeWindow = vi.fn(async () => ({}));
    const maximizeWindow = vi.fn(async () => ({}));
    const closeWindow = vi.fn(async () => ({}));

    const electronAPI = window.electronAPI!;
    window.electronAPI = {
      ...electronAPI,
      minimizeWindow,
      maximizeWindow,
      closeWindow,
    };

    renderTitleBar();

    fireEvent.click(screen.getByRole('button', { name: 'Minimizar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Maximizar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));

    expect(minimizeWindow).toHaveBeenCalledTimes(1);
    expect(maximizeWindow).toHaveBeenCalledTimes(1);
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it('renders window control hover tooltips without native titles', () => {
    renderTitleBar();

    for (const name of ['Minimizar', 'Maximizar', 'Cerrar'] as const) {
      const button = screen.getByRole('button', { name });
      expect(button).not.toHaveAttribute('title');
      fireEvent.focus(button);
      expect(screen.getByText(name)).toBeInTheDocument();
    }
  });
});
