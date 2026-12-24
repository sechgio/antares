import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import CreateNameModal from '../components/CreateNameModal';

it('evita el doble envío y recupera el formulario si falla la creación', async () => {
  const request = Promise.withResolvers<undefined>();
  const onSubmit = vi.fn().mockReturnValueOnce(request.promise).mockResolvedValueOnce(undefined);
  const onClose = vi.fn();
  render(<CreateNameModal open variant="espacio" onSubmit={onSubmit} onClose={onClose} />);
  const input = screen.getByLabelText('Nombre del espacio');
  const button = screen.getByRole('button', { name: 'Crear espacio' });
  expect(button).toBeDisabled();
  fireEvent.change(input, { target: { value: ' Norte ' } });
  button.focus();
  fireEvent.click(button);
  fireEvent.submit(input.closest('form')!);
  expect(onSubmit).toHaveBeenCalledOnce();
  expect(onSubmit).toHaveBeenCalledWith('Norte');
  expect(button).toHaveFocus();
  expect(button).toHaveAttribute('aria-busy', 'true');
  await act(async () => request.reject(new Error('Error de conexión')));
  expect(screen.getByRole('alert')).toHaveTextContent('Error de conexión');
  expect(onClose).not.toHaveBeenCalled();
  expect(input).toHaveValue(' Norte ');
  await act(async () => {
    fireEvent.click(button);
  });
  expect(onSubmit).toHaveBeenCalledTimes(2);
  expect(onClose).toHaveBeenCalledOnce();
});
