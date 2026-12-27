import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import FormatosView from './FormatosView';
import type { FormatInfo } from '../../types';
import { DialogProvider } from '../../hooks/useDialog';
import { ToastProvider } from '../../hooks/useToast';
import { invalidateApiCache } from '../../api';
import ToastContainer from '../ui/Toast';

const simpleOverlay: FormatInfo = {
  id: 'simple-overlay',
  nombre: 'Formato prueba',
  origen: 'builtin',
  enabled: true,
  persisted: true,
  strategy: 'simple_overlay',
  mapping: null,
  filename_pattern: '{n}.pdf',
  max_pages: 500,
  number_min: 1,
  number_max: 9999999,
  has_mapping: true,
};

function renderFormatosView(
  formats: FormatInfo[] = [simpleOverlay],
  respond?: (method: string, params?: Record<string, unknown>) => unknown,
) {
  invalidateApiCache();
  const invoke = vi.spyOn(window.electronAPI!, 'invoke').mockImplementation(async (method, params) => {
    if (method === 'formatos_list') return { formats };
    const response = respond?.(method, params);
    if (response !== undefined) return response;
    if (method === 'formatos_generate') return { pdf_base64: 'JVBERi0=', filename: 'preview.pdf' };
    if (method === 'formatos_render_template_page') {
      return { image_base64: 'aW1n', page_width: 595, page_height: 842, mime_type: 'image/png' };
    }
    return {};
  });
  const { container } = render(
    <ToastProvider>
      <DialogProvider>
        <FormatosView />
      </DialogProvider>
      <ToastContainer />
    </ToastProvider>,
  );
  return { container, invoke };
}

describe('FormatosView', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reserva el rango y el resumen hasta recibir el catálogo', async () => {
    const { container } = renderFormatosView();
    const placeholder = container.querySelector('[data-surface-part="sidebar"] section[aria-hidden="true"]');
    expect(placeholder).toHaveClass('animate-pulse');
    expect(placeholder?.querySelectorAll('.divide-y > div')).toHaveLength(4);
    await screen.findByText('Rango de números');
    expect(placeholder).not.toBeInTheDocument();
    expect(screen.getAllByRole('spinbutton')).toHaveLength(2);
  });

  it('abre el formato solicitado desde una tarjeta de Agent después de cargar el catálogo', async () => {
    sessionStorage.setItem('agent:open:formatos', 'second');
    renderFormatosView([
      { ...simpleOverlay, id: 'first', nombre: 'Primero' },
      { ...simpleOverlay, id: 'second', nombre: 'Segundo' },
    ]);
    const selected = await screen.findByRole('button', { name: /Segundo/ });
    await waitFor(() => expect(selected.className).toContain('bg-[var(--accent-primary)]'));
    expect(sessionStorage.getItem('agent:open:formatos')).toBeNull();
  });

  it('places the Formatos PDF label in the preview metadata bar', async () => {
    renderFormatosView([]);

    expect(await screen.findByTestId('formatos-context-title')).toHaveTextContent('FORMATOS PDF');
    expect(screen.queryByTestId('formatos-sidebar-heading')).not.toBeInTheDocument();
  });

  it('fits the available panel height and does not show the max pages footer hint', async () => {
    const { container } = renderFormatosView();

    await screen.findByText('Generar PDF');

    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveClass('h-full');
    expect(root.style.height).toBe('');
    expect(screen.queryByText(/máx\.\s*500 páginas\s*\/\s*descarga/i)).not.toBeInTheDocument();
  });

  it('enables sidebar scrolling only in the mapping editor and shows the template controls', async () => {
    renderFormatosView();

    const mappingToggle = await screen.findByText('Personalizar posición');
    expect(mappingToggle.closest('.overflow-y-auto')).toBeNull();

    fireEvent.click(mappingToggle);

    const mappingEditorTitle = await screen.findByText('Mapping Visual');
    expect(mappingEditorTitle.closest('.overflow-y-auto')).not.toBeNull();
    expect(await screen.findByText('Vista template · arrastra el recuadro')).toBeInTheDocument();
    expect(screen.getByDisplayValue('500')).toBeInTheDocument();
    expect(screen.getByText('Color del número')).toBeInTheDocument();
    expect(screen.queryByText(/R, G, B: 0-1/i)).not.toBeInTheDocument();
  });

  it('shows restart guidance when template IPC is blocked in mapping mode', async () => {
    const uploaded: FormatInfo = {
      ...simpleOverlay,
      id: 'upload-visual',
      nombre: 'VIA PUBLICA - VES',
      origen: 'uploaded',
      strategy: 'visual_overlay',
      has_mapping: false,
    };
    renderFormatosView([uploaded], (method) => {
      if (method === 'formatos_render_template_page' || method === 'formatos_get_template') {
        throw new Error(`Error invoking remote method 'ipc-call': Error: IPC method not allowed: ${method}`);
      }
    });

    fireEvent.click(await screen.findByText('Configurar mapping'));

    expect(await screen.findByText(/reinicia la aplicación.*npm run dev/i)).toBeInTheDocument();
  });

  it('calls formatos_generate only once when saving mapping (no duplicate auto-preview refetch)', async () => {
    const { invoke } = renderFormatosView([simpleOverlay], (method, params) => {
      if (method === 'formatos_update_mapping') {
        return { format: { ...simpleOverlay, strategy: 'visual_overlay', mapping: params?.mapping } };
      }
    });
    const generateCallCount = () => invoke.mock.calls.filter(([method]) => method === 'formatos_generate').length;
    await waitFor(() => expect(generateCallCount()).toBeGreaterThanOrEqual(1), { timeout: 3000 });
    const countBeforeSave = generateCallCount();

    fireEvent.click(await screen.findByText('Personalizar posición'));
    await screen.findByText('Mapping Visual');

    fireEvent.click(screen.getByText('Guardar'));

    await waitFor(() => {
      expect(screen.queryByText('Editando mapping')).not.toBeInTheDocument();
    });

    await waitFor(() => expect(generateCallCount()).toBe(countBeforeSave + 1), { timeout: 3000 });

    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(generateCallCount()).toBe(countBeforeSave + 1);
  });

  it('saves generated PDFs directly to disk instead of downloading base64 through IPC', async () => {
    const outputPath = 'C:\\tmp\\simple-overlay_0000001.pdf';
    const { invoke } = renderFormatosView([simpleOverlay], (method, params) => {
      if (method === 'dialog_save') return { paths: [outputPath] };
      if (method === 'history_save') return { id: 1 };
      if (method === 'formatos_generate' && params?.output_path) {
        return { saved_path: params.output_path, filename: 'simple-overlay_0000001.pdf' };
      }
    });

    const [, hasta] = await screen.findAllByRole('spinbutton');
    fireEvent.change(hasta, { target: { value: '500' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Generar 500 páginas' }));
    expect(await screen.findByText('PDF guardado: simple-overlay_0000001.pdf')).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith('formatos_generate', {
      format_id: 'simple-overlay',
      desde: 1,
      hasta: 500,
      output_path: outputPath,
    });
  });
});
