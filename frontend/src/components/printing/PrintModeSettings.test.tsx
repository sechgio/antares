import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import PrintModeSettings from './PrintModeSettings';

describe('Opciones de impresión compatibles', () => {
  it('muestra los valores fijos sin ofrecer botones para modos inexistentes', () => {
    const onChange = vi.fn();
    render(
      <PrintModeSettings
        supportedColors={['monochrome']}
        sides={['none']}
        color="monochrome"
        duplex="none"
        disabled={false}
        onChange={onChange}
      />,
    );
    expect(screen.getByText('Blanco y negro')).toBeVisible();
    expect(screen.getByText('Una cara')).toBeVisible();
    expect(screen.queryByText('Color')).not.toBeInTheDocument();
    expect(screen.queryByText('Doble cara')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('elige directamente el único borde compatible y permite volver a una cara', () => {
    const onChange = vi.fn();
    const options = {
      supportedColors: ['color', 'monochrome'] as const,
      sides: ['none', 'short_edge'] as const,
      disabled: false,
      onChange,
    };
    const view = render(<PrintModeSettings {...options} sides={['none']} color="color" duplex="none" />);
    expect(screen.queryByText('Doble cara')).not.toBeInTheDocument();
    view.rerender(<PrintModeSettings {...options} color="monochrome" duplex="none" />);
    fireEvent.click(screen.getByRole('button', { name: 'Doble cara' }));
    expect(onChange).toHaveBeenLastCalledWith({ color: 'monochrome', duplex: 'short_edge' });
    view.rerender(
      <PrintModeSettings {...options} supportedColors={['monochrome']} color="monochrome" duplex="short_edge" />,
    );
    expect(screen.getByText('Borde corto')).toBeVisible();
    expect(screen.queryByText('Borde largo')).not.toBeInTheDocument();
    expect(screen.queryByText('Color')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Una cara' }));
    expect(onChange).toHaveBeenLastCalledWith({ color: 'monochrome', duplex: 'none' });
  });
});
