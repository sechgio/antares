import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import Button from '../Button';

describe('Button pendingLabel', () => {
  it('mantiene ambas etiquetas montadas y expone solo la activa', () => {
    const { rerender } = render(<Button pendingLabel="Guardando…">Guardar cambios</Button>);
    expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeInTheDocument();
    expect(screen.getByText('Guardando…')).toHaveClass('invisible');

    rerender(
      <Button pending pendingLabel="Guardando…">
        Guardar cambios
      </Button>,
    );
    expect(screen.getByRole('button', { name: 'Guardando…' })).toBeInTheDocument();
    expect(screen.getByText('Guardar cambios')).toHaveClass('invisible');
  });

  it('sin pendingLabel renderiza los hijos tal cual', () => {
    render(<Button>Enviar</Button>);
    expect(screen.getByRole('button', { name: 'Enviar' }).firstChild?.textContent).toBe('Enviar');
  });
});
