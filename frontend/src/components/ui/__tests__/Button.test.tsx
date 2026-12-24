import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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

it('conserva el foco y bloquea clics y envíos mientras está ocupado', () => {
  const submit = vi.fn((event) => event.preventDefault());
  const click = vi.fn();
  const form = (pending: boolean) => (
    <form onSubmit={submit}><Button type="submit" pending={pending} onClick={click}>Guardar</Button></form>
  );
  const { rerender } = render(form(false));
  const button = screen.getByRole('button');
  button.focus();
  rerender(form(true));
  expect(button).toHaveFocus();
  expect(button).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(button);
  expect(click).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  rerender(form(false));
  fireEvent.click(button);
  expect(submit).toHaveBeenCalledOnce();
});
