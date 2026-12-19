import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DialogProvider } from '../../hooks/useDialog';
import { ToastProvider } from '../../hooks/useToast';
import HistoryView from './HistoryView';
import type { HistoryRun } from './RunList';

function makeRun(id: number): HistoryRun {
  return {
    id,
    run_type: 'conversion',
    timestamp: new Date(2026, 0, 1, 8, id % 60).toISOString(),
    formato: `JPEG-${id}`,
    calidad: 90,
    ok_count: 1,
    err_count: 0,
    patron: '{codigo}{ext}',
    files_json: JSON.stringify([`foto-${id}.jpg`]),
    options_json: '{}',
  };
}

function renderHistoryView() {
  return render(
    <ToastProvider>
      <DialogProvider>
        <HistoryView />
      </DialogProvider>
    </ToastProvider>,
  );
}

describe('HistoryView', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads history in pages instead of fetching every run at once', async () => {
    const firstResponse = Array.from({ length: 51 }, (_, index) => makeRun(index + 1));
    const secondResponse = [makeRun(51), makeRun(52), makeRun(53)];
    const electronApi = window.electronAPI!;
    const invoke = vi.spyOn(electronApi, 'invoke').mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      if (method !== 'history_list') return {};
      return {
        runs: params?.offset === 50 ? secondResponse : firstResponse,
      };
    });

    renderHistoryView();

    expect(await screen.findByText('JPEG-1')).toBeInTheDocument();
    expect(screen.getByText('Cargar más')).toBeInTheDocument();
    expect(screen.queryByText('JPEG-51')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Cargar más'));

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('history_list', { limit: 51, offset: 50 });
    });
    expect(await screen.findByText('JPEG-53')).toBeInTheDocument();
  });

  it('finds a stored filename on an unloaded page by date, module and unaccented filename', async () => {
    const target = {
      ...makeRun(51),
      run_type: 'sellador',
      timestamp: new Date(2026, 0, 2, 8).toISOString(),
      files_json: JSON.stringify(['C:\\Informes\\Áctas especiales.pdf']),
    };
    const rows = [...Array.from({ length: 50 }, (_, index) => makeRun(index + 1)), target];
    const invoke = vi.spyOn(window.electronAPI!, 'invoke').mockImplementation(async (method, params) => {
      if (method !== 'history_list') return {};
      const offset = Number(params?.offset);
      return { runs: rows.slice(offset, offset + Number(params?.limit)) };
    });
    renderHistoryView();
    await screen.findByText('JPEG-1');
    fireEvent.change(screen.getByRole('textbox', { name: /buscar en historial/i }), {
      target: { value: 'actas especiales.pdf sellador 02/01/2026' },
    });

    expect(await screen.findByText('#51')).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith('history_list', { limit: 51, offset: 50 });
    expect(screen.queryByText('#1')).not.toBeInTheDocument();
  });

  it('finds stored output metadata without indexing arbitrary settings', async () => {
    const rows = [{
      ...makeRun(1),
      options_json: JSON.stringify({ output_path: 'C:/Reportes/vista final.pdf', unrelated_setting: 'no-indizar' }),
    }];
    vi.spyOn(window.electronAPI!, 'invoke').mockImplementation(async (method) => {
      return method === 'history_list' ? { runs: rows } : {};
    });
    renderHistoryView();
    await screen.findByText('JPEG-1');

    const input = screen.getByRole('textbox', { name: /buscar en historial/i });
    fireEvent.change(input, { target: { value: 'vista final.pdf' } });
    expect(await screen.findByText('#1')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'no-indizar' } });
    expect(await screen.findByText('No se encontraron ejecuciones')).toBeInTheDocument();
    expect(screen.queryByText('#1')).not.toBeInTheDocument();
  });

  it('keeps partial results visible and retries after a page read fails', async () => {
    const firstPage = Array.from({ length: 51 }, (_, index) => makeRun(index + 1));
    let fail = true;
    vi.spyOn(window.electronAPI!, 'invoke').mockImplementation(async (method, params) => {
      if (method !== 'history_list') return {};
      if (params?.offset === 50) {
        if (fail) throw new Error('DB unavailable');
        return { runs: [makeRun(51), makeRun(52)] };
      }
      return { runs: firstPage };
    });
    renderHistoryView();
    await screen.findByText('JPEG-1');
    fireEvent.change(screen.getByRole('textbox', { name: /buscar en historial/i }), {
      target: { value: 'foto-' },
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo completar la búsqueda');
    expect(screen.getByText('#1')).toBeInTheDocument();
    expect(screen.queryByText('No se encontraron ejecuciones')).not.toBeInTheDocument();

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    const next = await screen.findByRole('button', { name: 'Siguiente' });
    fireEvent.click(next);
    expect(screen.getByText('#52')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('discards an old page when the query is cleared', async () => {
    const rows = Array.from({ length: 51 }, (_, index) => makeRun(index + 1));
    let release!: (page: { runs: HistoryRun[] }) => void;
    const delayedPage = new Promise<{ runs: HistoryRun[] }>((resolve) => { release = resolve; });
    const invoke = vi.spyOn(window.electronAPI!, 'invoke').mockImplementation(async (method, params) => {
      if (method !== 'history_list') return {};
      return params?.offset === 50 ? delayedPage : { runs: rows };
    });
    renderHistoryView();
    await screen.findByText('JPEG-1');

    const input = screen.getByRole('textbox', { name: /buscar en historial/i });
    fireEvent.change(input, { target: { value: 'foto-51.jpg' } });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('history_list', { limit: 51, offset: 50 }));
    fireEvent.change(input, { target: { value: '' } });
    release({ runs: [makeRun(51)] });

    expect(screen.getByText('JPEG-1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cargar más' })).toBeInTheDocument();
    expect(screen.queryByText('#51')).not.toBeInTheDocument();
  });

  it('shows a bulk bar with delete button when rows are selected', async () => {
    const rows = [makeRun(1), makeRun(2)];
    const electronApi = window.electronAPI!;
    vi.spyOn(electronApi, 'invoke').mockImplementation(async (method: string) => {
      if (method === 'history_list') return { runs: rows };
      return {};
    });

    renderHistoryView();
    expect(await screen.findByText('JPEG-1')).toBeInTheDocument();

    const checkboxes = screen.getAllByRole('checkbox');
    expect(checkboxes.length).toBe(2);

    fireEvent.click(checkboxes[0]);
    expect(await screen.findByTestId('history-bulk-bar')).toBeInTheDocument();
  });

  it('selects a run when its row button is clicked', async () => {
    const rows = [makeRun(1), makeRun(2)];
    const electronApi = window.electronAPI!;
    vi.spyOn(electronApi, 'invoke').mockImplementation(async (method: string) => {
      if (method === 'history_list') return { runs: rows };
      return {};
    });

    renderHistoryView();
    expect(await screen.findByText('JPEG-1')).toBeInTheDocument();

    const rowButtons = screen.getAllByRole('button');
    fireEvent.click(rowButtons[0]);

    expect(await screen.findByText('#1')).toBeInTheDocument();
  });

  it('calls history_export when Exportar CSV button is clicked', async () => {
    const rows = [makeRun(1), makeRun(2)];
    const electronApi = window.electronAPI!;
    const invoke = vi.spyOn(electronApi, 'invoke').mockImplementation(async (method: string) => {
      if (method === 'history_list') return { runs: rows };
      if (method === 'history_export') return { csv: 'Y29kaWdvLG5pcw==', count: 2 };
      return {};
    });

    renderHistoryView();
    expect(await screen.findByText('JPEG-1')).toBeInTheDocument();

    const exportBtn = screen.getByRole('button', { name: /Exportar CSV/i });
    expect(exportBtn).toBeInTheDocument();

    fireEvent.click(exportBtn);

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('history_export', { run_type: undefined });
    });
  });

  it('calls history_export with selected IDs when export selection is clicked in bulk bar', async () => {
    const rows = [makeRun(1), makeRun(2)];
    const electronApi = window.electronAPI!;
    const invoke = vi.spyOn(electronApi, 'invoke').mockImplementation(async (method: string) => {
      if (method === 'history_list') return { runs: rows };
      if (method === 'history_export') return { csv: 'Y29kaWdvLG5pcw==', count: 1 };
      return {};
    });

    renderHistoryView();
    expect(await screen.findByText('JPEG-1')).toBeInTheDocument();

    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.click(checkboxes[0]);

    const bulkBar = await screen.findByTestId('history-bulk-bar');
    expect(bulkBar).toBeInTheDocument();

    const bulkExportBtn = within(bulkBar).getByRole('button', { name: /Exportar CSV/i });
    fireEvent.click(bulkExportBtn);

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('history_export', { ids: [1] });
    });
  });
});
