import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TaskReplyBox } from './AgentQueuePanel';

it.each([true, false])('conserva el borrador durante la espera y lo limpia al responder con inline=%s', (inline) => {
  const onSubmit = vi.fn();
  const box = (busy: boolean) => <TaskReplyBox busy={busy} inline={inline} question="¿Cuándo?" onSubmit={onSubmit} />;
  const { rerender } = render(box(false));
  expect(screen.getByText(inline ? '¿Cuándo?' : 'Espera tu respuesta: ¿Cuándo?')).toBeVisible();
  const input = screen.getByLabelText('Respuesta para el encargo');
  const submit = screen.getByRole('button', { name: 'Responder' });
  fireEvent.change(input, { target: { value: '   ' } });
  expect(submit).toBeDisabled();
  fireEvent.change(input, { target: { value: '  Hoy  ' } });
  rerender(box(true));
  fireEvent.click(submit);
  expect(onSubmit).not.toHaveBeenCalled();
  expect(input).toHaveValue('  Hoy  ');
  rerender(box(false));
  fireEvent.click(submit);
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith('Hoy');
  expect(input).toHaveValue('');
  expect(submit).toBeDisabled();
});
