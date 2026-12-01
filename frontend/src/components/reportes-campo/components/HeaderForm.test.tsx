import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import HeaderForm from './HeaderForm';
import { REPORT_TYPES } from '../constants';

describe('HeaderForm in reportes-campo', () => {
    const config = REPORT_TYPES.find((t) => t.id === 'panel-fotografico')!;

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
