import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import HeaderForm from './HeaderForm';
import { REPORT_TYPES } from '../constants';

describe('HeaderForm in reportes-campo', () => {
    const config = REPORT_TYPES.find((t) => t.id === 'panel-fotografico')!;

    it('mantiene los logos y omite las secciones sin campos ni controles', () => {
        render(
            <HeaderForm
                config={config}
                fields={[]}
                header={{}}
                onFieldChange={vi.fn()}
                logoLeft={null}
                logoRight={null}
                onLogoChange={vi.fn()}
                onLogoRemove={vi.fn()}
            />,
        );

        expect(screen.getByRole('button', { name: 'Datos generales, 0 de 0' })).toBeVisible();
        expect(screen.getByRole('button', { name: 'Subir o cambiar logo izquierdo' })).toBeVisible();
        expect(screen.queryByRole('button', { name: /Localización|Orden de trabajo/ })).toBeNull();
    });

    it('conserva el título y el progreso al cerrar y abrir una sección con el teclado', () => {
        render(
            <HeaderForm
                config={config}
                fields={config.fields}
                header={{ titulo: 'Inspección', CENTRO: '  ' }}
                onFieldChange={vi.fn()}
                logoLeft={null}
                logoRight={null}
                onLogoChange={vi.fn()}
                onLogoRemove={vi.fn()}
            />,
        );

        const toggle = screen.getByRole('button', { name: /Datos generales/i });
        const title = () => screen.queryByRole('textbox', { name: /Título del reporte/i });
        expect(title()).toHaveValue('Inspección');
        fireEvent.click(toggle, { detail: 0 });
        expect(toggle).toHaveAttribute('aria-expanded', 'false');
        expect(toggle).toHaveTextContent('1/4');
        expect(title()).toBeNull();
        fireEvent.click(toggle, { detail: 0 });
        expect(toggle).toHaveAttribute('aria-expanded', 'true');
        expect(title()).toHaveValue('Inspección');
    });

    it('permite quitar el logo sin activar el selector de archivo', () => {
        const onLogoRemove = vi.fn();
        render(
            <HeaderForm
                config={config}
                fields={config.fields}
                header={{}}
                onFieldChange={vi.fn()}
                logoLeft={{ url: 'blob:logo', file: new File([], 'logo.png') }}
                logoRight={null}
                onLogoChange={vi.fn()}
                onLogoRemove={onLogoRemove}
            />,
        );

        const upload = screen.getByRole('button', { name: 'Subir o cambiar logo izquierdo' });
        const remove = screen.getByRole('button', { name: 'Quitar logo izquierdo' });
        expect(upload).not.toContainElement(remove);
        fireEvent.click(remove);
        expect(onLogoRemove).toHaveBeenCalledWith('left');
    });

    it('renders custom DatePicker for Fecha de Trabajo and triggers onFieldChange', () => {
        const onFieldChange = vi.fn();
        const header = {
            titulo: 'Panel Fotográfico',
            CENTRO: 'San Juan',
            FECHA_TRABAJO: '2026-08-28',
            ESTADO: 'Activo',
        };

        render(
            <HeaderForm
                config={config}
                fields={config.fields}
                header={header}
                onFieldChange={onFieldChange}
                logoLeft={null}
                logoRight={null}
                onLogoChange={vi.fn()}
                onLogoRemove={vi.fn()}
            />,
        );

        const datePickerTrigger = screen.getByRole('button', { name: 'Fecha de Trabajo' });
        expect(datePickerTrigger).toBeInTheDocument();
        expect(datePickerTrigger).toHaveTextContent('28/08/2026');

        fireEvent.click(datePickerTrigger);
        expect(screen.getByRole('dialog', { name: 'Fecha de Trabajo' })).toBeInTheDocument();
        expect(screen.getByText('Hoy')).toBeInTheDocument();
        expect(screen.getByText('Borrar')).toBeInTheDocument();

        fireEvent.click(screen.getByText('Hoy'));
        expect(onFieldChange).toHaveBeenCalledWith(
            'FECHA_TRABAJO',
            expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        );
    });

    it('clears date field when Borrar is clicked', () => {
        const onFieldChange = vi.fn();
        const header = {
            titulo: 'Panel Fotográfico',
            FECHA_TRABAJO: '2026-08-28',
        };

        render(
            <HeaderForm
                config={config}
                fields={config.fields}
                header={header}
                onFieldChange={onFieldChange}
                logoLeft={null}
                logoRight={null}
                onLogoChange={vi.fn()}
                onLogoRemove={vi.fn()}
            />,
        );

        const datePickerTrigger = screen.getByRole('button', { name: 'Fecha de Trabajo' });
        fireEvent.click(datePickerTrigger);
        fireEvent.click(screen.getByRole('button', { name: 'Borrar' }));

        expect(onFieldChange).toHaveBeenCalledWith('FECHA_TRABAJO', '');
    });
});

it('muestra el título de cada panel en la misma hoja al editarlo y volver a seleccionarlo', async () => {
    const [{ DialogProvider }, { ToastProvider }, { default: ReportesCampoApp }] = await Promise.all([
        import('../../../hooks/useDialog'),
        import('../../../hooks/useToast'),
        import('../ReportesCampoApp'),
    ]);
    const { container } = render(
        <ToastProvider>
            <DialogProvider>
                <ReportesCampoApp />
            </DialogProvider>
        </ToastProvider>,
    );
    const sheet = container.querySelector<HTMLElement>('.preview-paper-scope')!;
    const titles = within(sheet);
    const titleInput = screen.getByPlaceholderText('Panel Fotográfico');

    fireEvent.change(titleInput, { target: { value: 'Primer título' } });
    expect(titles.getByText('Primer título')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Nuevo panel' }));
    expect(titles.getByText('Panel Fotográfico')).toBeVisible();
    expect(titles.queryByText('Primer título')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /#1/ }));
    expect(titles.getByText('Primer título')).toBeVisible();
    expect(titleInput).toHaveValue('Primer título');
});
