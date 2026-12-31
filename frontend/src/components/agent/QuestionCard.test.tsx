import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentQuestion } from '../../api/agentApi';
import QuestionCard, { answeredQuestion } from './QuestionCard';
import ConversationMenu from './ConversationMenu';
import { ApprovalCard } from './AgentTimeline';

vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast: vi.fn() }) }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const question: AgentQuestion = {
  id: 'q',
  session_id: 's',
  questions: [
    { id: 'file', prompt: 'Archivo', options: ['Ventas/abril.pdf', 'Compras/abril.pdf'] },
    { id: 'date', prompt: 'Fecha', reason: '03/04 es ambiguo' },
    {
      id: 'format',
      prompt: 'Formato',
      kind: 'format',
      assumption: 'PDF',
      recommended: 'PDF',
      options: ['PDF', 'DOCX'],
    },
    { id: 'title', prompt: 'Título' },
  ],
};

function toggle() {
  fireEvent.click(screen.getByLabelText('Opciones de la conversación'));
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /Continuar con supuestos/ }));
}

it('solo avanza con supuestos visibles al activar la preferencia, sin aprobar ni enviar borradores', async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe() {
        this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
      }
      disconnect() {}
    },
  );
  const send = vi.spyOn(agentApi, 'agentQuestionAnswer').mockResolvedValue({ question });
  const decide = vi.fn();
  const menu = (
    <ConversationMenu
      session={{ id: 's', title: 'Chat', provider: 'p', model: 'm', created_at: 1, updated_at: 1, last_error: null }}
      messages={[]}
      view="normal"
      onView={vi.fn()}
      onRename={vi.fn()}
      onDelete={vi.fn()}
      onCopied={vi.fn()}
    />
  );
  const card = <QuestionCard question={{ ...question, questions: [question.questions[2]] }} onAnswered={vi.fn()} />;
  const view = render(
    <>
      {menu}
      {card}
    </>,
  );
  const tick = async (seconds: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(seconds * 1000);
    });
  await tick(60);
  expect(send).not.toHaveBeenCalled();
  toggle();
  expect(screen.getByRole('timer')).toHaveTextContent('30 s');
  toggle();
  expect(screen.queryByRole('timer')).toBeNull();
  toggle();
  view.unmount();
  render(
    <>
      {card}
      <textarea aria-label="Mensaje" />
      <QuestionCard
        question={{ ...question, id: 'mixed', questions: [question.questions[2], question.questions[1]] }}
        onAnswered={vi.fn()}
      />
      <ApprovalCard
        busy={false}
        onDecide={decide}
        approval={{
          id: 'a',
          session_id: 's',
          call_id: 'c',
          method: 'mail_send',
          params: {},
          status: 'pending',
          created_at: 1,
          decided_at: null,
        }}
      />
    </>,
  );
  const input = screen.getAllByRole('textbox', { name: 'Formato' })[0];
  fireEvent.click(screen.getByRole('button', { name: 'Pausar' }));
  await tick(60);
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Reanudar' }));
  const message = screen.getByLabelText('Mensaje');
  fireEvent.input(message, { target: { value: 'Espera' } });
  await tick(60);
  expect(send).not.toHaveBeenCalled();
  fireEvent.blur(message);
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: 'Borrador' } });
  await tick(60);
  fireEvent.blur(input);
  await tick(60);
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: '' } });
  await tick(29);
  expect(send).not.toHaveBeenCalled();
  await tick(1);
  expect(send).toHaveBeenCalledExactlyOnceWith('s', 'q', { format: '' });
  expect(decide).not.toHaveBeenCalled();
});

it('reúne cuatro dudas y permite omitir una sin convertirla en respuesta', async () => {
  const send = vi.spyOn(agentApi, 'agentQuestionAnswer').mockResolvedValue({ question });
  render(<QuestionCard question={question} onAnswered={vi.fn()} />);
  expect(screen.getAllByRole('group')).toHaveLength(4);
  expect(screen.getByText('03/04 es ambiguo')).toBeVisible();
  expect(screen.getByText(/Si omites.*PDF/)).toBeVisible();
  fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Abril' } });
  fireEvent.click(screen.getByRole('button', { name: /Compras\/abril.pdf/ }));
  fireEvent.click(screen.getByRole('button', { name: /PDF.*Recomendad/ }));
  expect(send).not.toHaveBeenCalled();
  const date = within(screen.getByRole('group', { name: 'Fecha' }));
  fireEvent.click(date.getByRole('button', { name: 'Omitir' }));
  fireEvent.click(date.getByRole('button', { name: /Deshacer/ }));
  expect(screen.getByRole('button', { name: 'Responder' })).toBeDisabled();
  fireEvent.click(date.getByRole('button', { name: 'Omitir' }));
  fireEvent.click(screen.getByRole('button', { name: 'Responder' }));
  expect(send).toHaveBeenCalledExactlyOnceWith('s', 'q', {
    file: 'Compras/abril.pdf',
    date: '',
    format: 'PDF',
    title: 'Abril',
  });
  const items = answeredQuestion({
    id: 'c',
    name: 'ask_user',
    gated: false,
    status: 'done',
    params: { questions: question.questions },
    result: JSON.stringify({
      answers: { file: 'Compras/abril.pdf', title: 'Abril' },
      omitted: ['date', 'format'],
      assumptions: { format: 'PDF' },
    }),
  });
  expect(items?.map((item) => item.answer)).toEqual([
    'Compras/abril.pdf',
    'Omitida',
    'Supuesto aplicado · PDF',
    'Abril',
  ]);
});
