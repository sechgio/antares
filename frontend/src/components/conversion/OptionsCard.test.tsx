import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import OptionsCard from './OptionsCard';

const baseProps = {
  formato: 'PNG',
  formatos: ['JPEG', 'PNG', 'WEBP'],
  onFormatoChange: () => {},
  calidad: 95,
  onCalidadChange: () => {},
  resizeEnabled: false,
  onToggleResize: () => {},
  resizeAncho: '',
  resizeAlto: '',
  onResizeAnchoChange: () => {},
  onResizeAltoChange: () => {},
  keepExif: false,
  onToggleExif: () => {},
  conversionEnabled: true,
  onToggleConversion: () => {},
};

describe('OptionsCard', () => {
  it('marks only the chosen format and quality preset as pressed', () => {
    const onFormatoChange = vi.fn();
    render(<OptionsCard {...baseProps} onFormatoChange={onFormatoChange} />);

    const pressed = screen.getAllByRole('button', { pressed: true });
    expect(pressed.map((b) => b.textContent)).toEqual(['PNG', 'AltaRecomendado']);

    fireEvent.click(screen.getByRole('button', { name: /Excelente compresión/ }));
    expect(onFormatoChange).toHaveBeenCalledWith('WEBP');
  });

  it('hides format and quality controls when conversion is off', () => {
    render(<OptionsCard {...baseProps} conversionEnabled={false} />);

    expect(screen.queryByText('Formato de salida')).not.toBeInTheDocument();
    expect(screen.getByText(/La conversión está desactivada/)).toBeInTheDocument();
  });
});
