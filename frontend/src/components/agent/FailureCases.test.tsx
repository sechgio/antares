import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import TaskResultCard from './TaskResultCard';
import { FailureHistory, caseKey } from './FailureCases';

it('solo registra un fallo con autorización y permite consultarlo y borrarlo sin copiar el chat', () => {
  localStorage.removeItem(caseKey);
  const message = {
    ts: 0,
    content: 'Texto confidencial',
    role: 'assistant' as const,
    outcome: 'fallo' as const,
    tool_calls: [
      { name: 'file_read', params: { path: 'cliente.pdf' }, id: 'dato', gated: false, status: 'failed' as const },
    ],
  };
  const card = render(<TaskResultCard message={message} messages={[message]} />);
  fireEvent.click(screen.getByText('Guardar fallo para pruebas'));
  expect(localStorage.getItem(caseKey)).toBeNull();
  fireEvent.click(screen.getByText('Cancelar'));
  expect(localStorage.getItem(caseKey)).toBeNull();
  fireEvent.click(screen.getByText('Guardar fallo para pruebas'));
  fireEvent.click(screen.getByText('Autorizar y guardar'));
  const raw = localStorage.getItem(caseKey)!;
  expect(raw).toContain('"scenario":"pdf"');
  expect(raw).toContain('"operation":"file_read"');
  expect(raw).not.toContain('1970-01-01');
  expect(raw).not.toMatch(/confidencial|cliente|dato/);
  card.unmount();
  render(<FailureHistory />);
  expect(screen.getByText('Descargar caso')).toBeVisible();
  fireEvent.click(screen.getByText('Eliminar caso'));
  expect(localStorage.getItem(caseKey)).toBeNull();
});

it('no ofrece registro para éxitos ni conversaciones privadas', () => {
  const message = { ts: 100, content: '', role: 'assistant' as const, outcome: 'exito' as const };
  const card = render(<TaskResultCard message={message} messages={[message]} />);
  expect(screen.queryByText('Guardar fallo para pruebas')).toBeNull();
  card.rerender(<TaskResultCard message={{ ...message, outcome: 'fallo' }} messages={[message]} privateChat />);
  expect(screen.queryByText('Guardar fallo para pruebas')).toBeNull();
});
