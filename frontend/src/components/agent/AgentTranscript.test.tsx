import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { AgentArtifact, AgentMessage } from '../../api/agentApi';
import { Transcript } from './AgentTranscript.fixture';

const { artifactListRenders } = vi.hoisted(() => ({ artifactListRenders: vi.fn() }));
vi.mock('./ArtifactCard', () => ({
  ArtifactList: ({ artifacts }: { artifacts: AgentArtifact[] }) => {
    artifactListRenders();
    return <p>{artifacts.map((artifact) => artifact.id).join(',')}</p>;
  },
}));
vi.mock('./AgentProactive', () => ({ AgentChatIdeas: () => null }));
vi.mock('./AgentFileCards', () => ({ default: () => null }));

it.each([
  ['exito', 'Éxito'], ['fallo', 'Fallo'], ['requiere_accion', 'Requiere acción'],
] as const)('muestra el resultado %s y su resumen en el turno', (outcome, label) => {
  render(<Transcript messages={[
    { id: 1, role: 'user', content: 'Edita la hoja', ts: 1 },
    { id: 2, role: 'assistant', content: 'Respuesta', ts: 2, outcome, summary: 'Revisión de B2' },
  ]} />);
  expect(screen.getByText(label)).toBeVisible();
  expect(screen.getByText('Revisión de B2')).toBeVisible();
  expect(screen.getByText('Archivos')).toBeVisible();
  expect(screen.getByText('Verificación')).toBeVisible();
  expect(screen.getByText('Siguiente paso')).toBeVisible();
});

it('muestra la respuesta sin la tarjeta genérica de verificación pendiente', () => {
  render(<Transcript messages={[
    { id: 1, role: 'user', content: 'Compara estas opciones', ts: 1 },
    { id: 2, role: 'assistant', content: 'Estas son las alternativas.', ts: 2, outcome: 'requiere_accion',
      summary: 'Falta comprobar el resultado en el destino solicitado.' },
  ]} />);
  expect(screen.getByText('Estas son las alternativas.')).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Resultado de la tarea' })).toBeNull();
  expect(screen.queryByText('Guardar fallo para pruebas')).toBeNull();
});

it('conserva el resultado al ocultar el aviso de detención', () => {
  const stop = '⏹ Turno detenido por el usuario. Una herramienta ya iniciada puede seguir ejecutándose; comprueba su resultado antes de repetirla.';
  render(<Transcript messages={[
    { id: 1, role: 'user', content: 'Edita la hoja', ts: 1 },
    { id: 2, role: 'assistant', content: stop, ts: 2, notice: true, outcome: 'requiere_accion', summary: 'Revisa B2' },
  ]} />);
  expect(screen.getByText('Requiere acción')).toBeVisible();
  expect(screen.getByText('Revisa B2')).toBeVisible();
  expect(screen.queryByText(stop)).not.toBeInTheDocument();
});

it('ofrece solo la última preferencia explícita en el chat activo y respeta el descarte y la privacidad', async () => {
  const session = { id: 's1', title: 'Chat', provider: 'local', model: 'local', created_at: 0, updated_at: 0, last_error: null };
  const profile = { id: 'antares-personal', name: 'Personal', instructions: '', starter: '', description: '',
    tools: null, created_at: 0, updated_at: 0 };
  const preferences = { session, profiles: [profile], onPreferenceSaved: vi.fn() };
  const messages: AgentMessage[] = [
    { id: 1, role: 'user', content: 'Desde ahora responde más corto', ts: 1 },
    { id: 2, role: 'assistant', content: 'De acuerdo', ts: 2 },
  ];
  const offer = /guardar esta preferencia/;
  const { rerender } = render(<Transcript messages={messages} preferences={preferences} />);
  expect(screen.getByText(offer)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Guardar para mí' })).toBeEnabled();
  fireEvent.click(screen.getByText('Ahora no'));
  rerender(<Transcript messages={[...messages]} preferences={preferences} />);
  expect(screen.queryByText(offer)).toBeNull();
  const next: AgentMessage[] = [...messages, { id: 3, role: 'user', content: 'Desde ahora usa usted', ts: 3 }];
  rerender(<Transcript messages={next} preferences={preferences} />);
  expect(screen.getByText(offer)).toBeVisible();
  rerender(<Transcript messages={next} preferences={{ ...preferences, session: { ...session, incognito: true } }} />);
  expect(screen.queryByText(offer)).toBeNull();
  rerender(<Transcript messages={next} sessionId="s2" preferences={preferences} />);
  expect(screen.queryByText(offer)).toBeNull();
  rerender(<Transcript messages={[...next, { id: 4, role: 'user', content: 'Solo esta vez responde corto', ts: 4 }]} preferences={preferences} />);
  expect(screen.queryByText(offer)).toBeNull();
  await act(async () => {});
  expect(preferences.onPreferenceSaved).not.toHaveBeenCalled();
});

it('la respuesta terminada ofrece copia desde el chat', () => {
  render(<Transcript messages={[
    { id: 1, role: 'user', content: '¿Está listo?', ts: 1 },
    { id: 2, role: 'assistant', content: 'El informe está listo.', ts: 2 },
  ]} />);

  expect(screen.queryByRole('button', { name: 'Copiar respuesta' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Opciones de la respuesta' })).toBeInTheDocument();
});

it('marca la hora al empezar el día y al retomar el chat después de una pausa', () => {
  const morning = new Date(2020, 11, 21, 10, 0).getTime();
  const resumed = new Date(2020, 11, 21, 10, 31).getTime();
  const nextDay = new Date(2020, 11, 22, 10, 0).getTime();
  render(<Transcript messages={[
    { role: 'user', content: 'Prepara el informe', ts: morning },
    { role: 'user', content: 'Incluye las observaciones', ts: morning + 60_000 },
    { role: 'user', content: 'Añade la fecha de inspección', ts: resumed },
    { role: 'assistant', content: 'Ya está listo', ts: nextDay },
  ]} />);

  expect(screen.getAllByRole('separator').map((separator) => separator.textContent)).toEqual([
    '21 de diciembre · 10:00', '10:31', '22 de diciembre · 10:00',
  ]);
  expect(screen.getByRole('separator', { name: '10:31' }).querySelector('time'))
    .toHaveAttribute('datetime', new Date(resumed).toISOString());
  const followUp = screen.getByText('Incluye las observaciones').closest('.agent-transcript-turn');
  expect(followUp).toHaveAttribute('data-message-role', 'user');
  expect(followUp?.querySelector('time')).toBeNull();
});

it('al recibir texto en streaming no vuelve a renderizar los turnos anteriores', () => {
  const history: AgentMessage[] = [
    { id: 1, role: 'user', content: 'Prepara el informe', ts: 1 },
    {
      id: 2,
      role: 'assistant',
      content: 'Listo.',
      ts: 2,
      tool_calls: [
        {
          id: 'doc',
          name: 'document_create',
          params: {},
          gated: false,
          status: 'done',
          result: JSON.stringify({ artifact: { id: 'informe' } }),
        },
      ],
    },
    { id: 3, role: 'user', content: 'Resúmelo', ts: 3 },
  ];
  const partial = (content: string): AgentMessage => ({ role: 'assistant', content, ts: 4, partial: true });
  const view = render(<Transcript messages={[...history, partial('El informe')]} />);
  expect(screen.getByText('informe')).toBeVisible();
  const parse = vi.spyOn(JSON, 'parse');
  artifactListRenders.mockClear();

  act(() => view.rerender(<Transcript messages={[...history, partial('El informe resume')]} />));

  expect(screen.getByText('El informe resume')).toBeVisible();
  expect(artifactListRenders).not.toHaveBeenCalled();
  expect(parse).not.toHaveBeenCalled();
  parse.mockRestore();
});

it('muestra los avances antes de la entrega y conserva su orden al terminar', () => {
  const request: AgentMessage = { id: 1, role: 'user', content: 'Prepara el informe', ts: 1 };
  const start: AgentMessage = {
    id: 2, role: 'assistant', content: 'Primero revisaré los datos de las órdenes.', ts: 2,
    tool_calls: [{ id: 'read', name: 'fs_read', params: {}, status: 'done', gated: false }],
  };
  const milestone: AgentMessage = {
    role: 'assistant', content: 'Verifiqué las 12 órdenes. Ahora preparo el informe.', ts: 3, partial: true,
  };
  const final: AgentMessage = { id: 4, role: 'assistant', content: 'El informe está listo para revisar.', ts: 4 };
  const firstCall = { id: 'read', name: 'fs_read', params: {}, status: 'running', gated: false } as const;
  const { rerender } = render(<Transcript messages={[request, { ...start, tool_calls: [firstCall] }]} />);
  expect(screen.getByText(start.content)).toBeVisible();
  expect(screen.queryByText(milestone.content)).not.toBeInTheDocument();

  rerender(<Transcript messages={[request, start, milestone]} />);
  expect(screen.getByText(start.content)).toBeVisible();
  expect(screen.getByText(milestone.content)).toBeVisible();
  expect(screen.queryByText(final.content)).not.toBeInTheDocument();

  rerender(<Transcript messages={[request, start, { ...milestone, id: 3, partial: false }, final]} />);
  const turn = screen.getByRole('group', { name: 'Agente' });
  expect([...turn.querySelectorAll('.agent-message-answer')].map((answer) => answer.textContent))
    .toEqual([start.content, milestone.content, final.content]);
});

it('conserva el estado de una ronda con varias herramientas en paralelo', () => {
  const batch: AgentMessage = {
    role: 'assistant', ts: 1, content: '', tool_calls: [
      { id: 's', name: 'status_set', params: { status: 'validando las facturas' }, status: 'done', gated: false },
      { id: 'a', name: 'fs_list', params: {}, status: 'done', gated: false },
      { id: 'b', name: 'file_read', params: {}, status: 'running', gated: false },
    ],
  };
  const { container } = render(<Transcript working messages={[batch]} />);
  expect(container.querySelector('.agent-working-row')).toHaveTextContent('Validando las facturas');
});

it('conserva el contexto de la búsqueda al abrir los archivos y acepta una frase más precisa en la misma ronda que el plan', () => {
  const call = (name: string, params = {}) => ({ id: name, name, params, status: 'done' as const, gated: false });
  const search: AgentMessage = { role: 'assistant', ts: 1, content: '',
    tool_calls: [call('status_set', { status: 'revisando los movimientos del almacén' }), call('fs_list')] };
  const reads: AgentMessage = { role: 'assistant', ts: 2, content: '',
    tool_calls: [call('fs_read'), call('file_read')] };
  const { container, rerender } = render(<Transcript working messages={[search, reads]} />);
  const row = () => container.querySelector('.agent-working-row');
  expect(row()).toHaveTextContent('Revisando los movimientos del almacén');
  const next = { ...reads, tool_calls: [call('status_set', { status: 'comparando las existencias' }), call('task_plan'), call('file_read')] };
  rerender(<Transcript working sessionId="otro" messages={[search, next]} />);
  expect(row()).toHaveTextContent('Comparando las existencias');
});

it('mantiene el objetivo durante las lecturas, cambia de fase y no lo arrastra al siguiente turno', ({ onTestFinished }) => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const phase = (status: string): AgentMessage => ({
    role: 'assistant', ts: 1, content: '',
    tool_calls: [{ id: status, name: 'status_set', params: { status }, status: 'done', gated: false }],
  });
  const reads: AgentMessage = {
    role: 'assistant', ts: 2, content: '',
    tool_calls: ['a', 'b', 'c'].map(id => ({ id, name: 'fs_read', params: {}, status: 'done', gated: false })),
  };
  const start = [phase('comparando las ventas de marzo'), reads];
  const { container, rerender } = render(<Transcript working messages={start} />);
  const row = () => container.querySelector('.agent-working-row');
  expect(row()).toHaveTextContent('Comparando las ventas de marzo');
  const write: AgentMessage = { role: 'assistant', ts: 3, content: '',
    tool_calls: [{ id: 'w', name: 'fs_write', params: {}, status: 'running', gated: false }] };
  rerender(<Transcript working messages={[...start, write]} />);
  expect(row()).toHaveTextContent('Comparando las ventas de marzo');
  act(() => { vi.advanceTimersByTime(800); });
  expect(row()).toHaveTextContent('Actualizando el archivo');
  const next = [...start, phase('preparando el resumen mensual'), write];
  rerender(<Transcript working messages={next} />);
  act(() => { vi.advanceTimersByTime(800); });
  expect(row()).toHaveTextContent('Preparando el resumen mensual');
  rerender(<Transcript working messages={[...next, { role: 'user', ts: 4, content: 'Otro encargo' }]} />);
  expect(row()).toHaveTextContent('Trabajando en ello');
});

it('actualiza una sola línea de progreso durante varias llamadas y la retira al terminar', ({ onTestFinished }) => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const request: AgentMessage = { id: 1, role: 'user', content: 'Prepara el informe', ts: 1 };
  const read = (id: number, status: 'done' | 'running' | 'failed'): AgentMessage => ({
    id, role: 'assistant', content: '', ts: id,
    tool_calls: [{ id: String(id), name: 'fs_read', params: { path: 'fuente-privada.txt' }, status, gated: false }],
  });
  const completed = [read(2, 'done'), read(3, 'failed'), read(4, 'done'), read(5, 'done')];
  const next = read(6, 'running');
  const final: AgentMessage = { id: 7, role: 'assistant', content: 'Aquí tienes el informe.', ts: 7 };
  const { container, rerender } = render(<Transcript working messages={[request, ...completed.slice(0, 3), next]} />);
  const rows = () => container.querySelectorAll('.agent-working-row');
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toHaveTextContent('Leyendo el archivo');

  rerender(<Transcript working messages={[request, ...completed]} />);
  act(() => { vi.advanceTimersByTime(800); });
  expect(rows()[0]).toHaveTextContent('Completó 3 lecturas');
  expect(rows()).toHaveLength(1);
  expect(screen.queryByText('fuente-privada.txt')).not.toBeInTheDocument();

  const listed: AgentMessage = {
    role: 'assistant', content: '', ts: 8,
    tool_calls: [{ id: 'list', name: 'fs_list', params: {}, status: 'done', gated: false }],
  };
  rerender(<Transcript working messages={[request, ...completed, listed]} />);
  act(() => { vi.advanceTimersByTime(800); });
  expect(rows()[0]).toHaveTextContent('Completó 1 listado y 3 lecturas');
  rerender(<Transcript working messages={[request, ...completed, listed, read(9, 'running')]} />);
  act(() => { vi.advanceTimersByTime(800); });
  expect(rows()[0]).toHaveTextContent('Leyendo el archivo');
  expect(rows()).toHaveLength(1);

  rerender(<Transcript messages={[
    request, ...completed, read(6, 'done'), { id: 8, role: 'assistant', content: 'Avance del informe.', ts: 8 },
    ...Array.from({ length: 12 }, (_, index) => read(9 + index, 'done')), { ...final, ts: 22 },
  ]} />);
  expect(rows()).toHaveLength(0);
  expect(screen.queryByText(/Completó \d+ lecturas/)).not.toBeInTheDocument();
  expect(screen.getByText(final.content)).toBeVisible();

  rerender(<Transcript working messages={[request, ...completed, { ...next, content: 'Ya revisé los datos. Ahora preparo el informe.' }]} />);
  expect(screen.queryByText('Completó 3 lecturas')).not.toBeInTheDocument();
  expect(screen.getByText('Ya revisé los datos. Ahora preparo el informe.')).toBeVisible();
});

it('muestra el ahorro de contexto en el historial sin controles de respuesta', () => {
  const content = 'Contexto compactado · ≈ 24000 → 3500 tokens';
  render(<Transcript messages={[{
    id: 5, role: 'assistant', notice: true, content, ts: 6,
    compaction: { tokens_before: 24000, tokens_after: 3500, duration_ms: 2700 },
  }]} />);
  expect(screen.getByText(content)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Opciones de la respuesta' })).not.toBeInTheDocument();
});

it('muestra la compactación de emergencia como aviso desplegable sin controles de respuesta', () => {
  const content = '⚠ Contexto compactado con un resumen de emergencia — al alcanzar el umbral del contexto. Puede faltar detalle.';
  render(<Transcript messages={[{ id: 4, role: 'assistant', notice: true, content, ts: 5 }]} />);
  const details = screen.getByText('El historial anterior puede estar incompleto').closest('details');
  expect(details).not.toHaveAttribute('open');
  expect(details).toHaveTextContent('Puede faltar detalle.');
  expect(screen.queryByRole('button', { name: 'Opciones de la respuesta' })).not.toBeInTheDocument();
});

it('al abrir otra conversación muestra sus turnos asentados y solo anima los que llegan después', () => {
  const finished: string[] = [];
  vi.stubGlobal('KeyframeEffect', class {});
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', {
    configurable: true,
    value(this: HTMLElement) {
      return [...this.querySelectorAll('.agent-transcript-turn')].map((turn) => ({
        effect: { getComputedTiming: () => ({ iterations: 1 }) },
        finish: () => finished.push(turn.textContent ?? ''),
      }));
    },
  });
  const first: AgentMessage[] = [{ id: 1, role: 'user', content: 'Hola', ts: 1 }];
  const view = render(<Transcript messages={first} />);
  expect(finished).toEqual([expect.stringContaining('Hola')]);

  finished.length = 0;
  const reply: AgentMessage = { role: 'assistant', content: 'Respuesta nueva', ts: 2, partial: true };
  view.rerender(<Transcript messages={[...first, reply]} />);
  expect(finished).toEqual([]);

  view.rerender(
    <Transcript sessionId="s2" messages={[{ id: 7, role: 'user', content: 'Otra conversación', ts: 3 }]} />,
  );
  expect(finished).toEqual([expect.stringContaining('Otra conversación')]);
  Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
  vi.unstubAllGlobals();
});

async function firstPaintOf(messages: AgentMessage[]): Promise<string[]> {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const actEnvironment = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', false);
  try {
    flushSync(() => root.render(<Transcript messages={messages} />));
    const painted = [...host.querySelectorAll('.agent-transcript-turn')].map((turn) => turn.textContent ?? '');
    await waitFor(() => expect(host.querySelectorAll('.agent-transcript-turn')).toHaveLength(messages.length));
    return painted;
  } finally {
    root.unmount();
    host.remove();
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', actEnvironment);
  }
}

const longConversation: AgentMessage[] = Array.from({ length: 30 }, (_, n) => ({
  id: n + 1,
  role: n % 2 ? 'assistant' : 'user',
  content: `Mensaje ${n + 1}`,
  ts: n + 1,
}));

it('al abrir una conversación larga pinta primero los últimos turnos y monta el resto justo después', async () => {
  const firstPaint = await firstPaintOf(longConversation);
  expect(firstPaint).toHaveLength(4);
  expect(firstPaint.at(-1)).toContain('Mensaje 30');
});

it('deja pintar los mensajes recientes antes de montar el resto del historial', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  try {
    render(<Transcript messages={longConversation} />);
    expect(screen.getByText('Mensaje 30')).toBeVisible();
    expect(screen.queryByText('Mensaje 1')).toBeNull();

    await act(async () => {
      vi.advanceTimersToNextFrame();
    });
    expect(screen.queryByText('Mensaje 1')).toBeNull();

    await act(async () => {
      vi.advanceTimersToNextFrame();
    });
    expect(screen.getByText('Mensaje 1')).toBeVisible();
    expect(screen.getByText('Mensaje 30')).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

it('el primer pintado añade turnos hasta llenar la vista', async () => {
  const list = (element: HTMLElement) => element.getAttribute('aria-label') === 'Mensajes';
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return list(this) ? 500 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return list(this) ? this.querySelectorAll('.agent-transcript-turn').length * 100 : 0;
    },
  });
  try {
    expect(await firstPaintOf(longConversation)).toHaveLength(8);
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight');
  }
});

it('avisa al abrir un chat con marcadores ilegibles y conserva los datos', () => {
  localStorage.setItem('antares.agent.seen', '{');
  render(<Transcript sessionId="s9" messages={[{ id: 1, role: 'assistant', content: 'Listo', ts: 1 }]} />);
  expect(screen.getByRole('alert')).toHaveTextContent('última lectura');
  expect(localStorage.getItem('antares.agent.seen')).toBe('{');
  localStorage.removeItem('antares.agent.seen');
});

it('marca con un separador lo que llegó desde la última visita y no lo mueve con lo que llega después', () => {
  localStorage.clear();
  localStorage.setItem('antares.agent.seen', JSON.stringify({ s9: 2 }));
  const history: AgentMessage[] = [
    { id: 1, role: 'user', content: 'Prepara el informe', ts: 1 },
    { id: 2, role: 'assistant', content: 'Empiezo', ts: 2 },
    { id: 3, role: 'user', content: '¿Cómo va?', ts: 3 },
    { id: 4, role: 'assistant', content: 'Terminado el informe', ts: 4 },
  ];
  const { rerender } = render(<Transcript sessionId="s9" messages={history} />);
  const divider = screen.getByRole('separator', { name: 'Nuevos mensajes' });
  const answer = screen.getByText('Terminado el informe');
  expect(divider.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(divider.compareDocumentPosition(screen.getByText('¿Cómo va?')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  expect(JSON.parse(localStorage.getItem('antares.agent.seen') ?? '{}').s9).toBe(4);

  rerender(<Transcript sessionId="s9" messages={[...history,
    { id: 5, role: 'user', content: 'Gracias', ts: 5 }, { id: 6, role: 'assistant', content: 'De nada', ts: 6 }]} />);
  expect(screen.getAllByRole('separator', { name: 'Nuevos mensajes' })).toHaveLength(1);
  expect(JSON.parse(localStorage.getItem('antares.agent.seen') ?? '{}').s9).toBe(6);
});

it('conserva el avance al recargar y muestra las herramientas y la duración solo en Detallado', () => {
  const request: AgentMessage = { id: 1, role: 'user', content: 'Verifica el Excel', ts: 1000 };
  const read = (id: string, status: 'failed' | 'done') => ({
    id, name: 'fs_read', status, params: { path: 'entradas.csv' }, gated: false,
  });
  const first: AgentMessage = { id: 2, role: 'assistant', ts: 2000, content: '',
    tool_calls: [read('a', 'failed'), read('b', 'done')] };
  const milestone: AgentMessage = { id: 3, role: 'assistant', ts: 4000, content: 'Parcial · 5 filas verificadas.',
    tool_calls: [read('c', 'done')] };
  const correction: AgentMessage = { id: 4, role: 'user', content: 'Mejor en CSV', ts: 13000 };
  const plan: AgentMessage = { id: 5, role: 'assistant', ts: 14000, content: 'Parcial · CSV generado.', tool_calls: [
    { id: 'plan', name: 'task_plan', status: 'done', gated: false, params: {}, result: JSON.stringify({ plan: {
      steps: [{ title: 'Revisar los datos', status: 'done' }, { title: 'Crear el CSV', status: 'in_progress' }],
    } }) }, read('d', 'done'),
  ] };
  const messages = [request, first, milestone, correction, plan];
  const view = render(<Transcript working messages={messages} />);
  expect(view.container.querySelector('.agent-working-row')).toHaveTextContent('Paso 2 de 2 · Crear el CSV');
  expect(screen.getByText(milestone.content)).toBeVisible();
  expect(screen.queryByText(/Trabajó durante/)).toBeNull();
  view.unmount();
  const reloaded = render(<Transcript working messages={messages} />);
  expect(reloaded.container.querySelector('.agent-working-row')).toHaveTextContent('Paso 2 de 2 · Crear el CSV');
  const final: AgentMessage = { id: 6, role: 'assistant', content: 'Archivo verificado.', ts: 52000, outcome: 'exito' };
  const history = [...messages, final];
  reloaded.rerender(<Transcript messages={history} />);
  expect(screen.getByText('Archivo verificado.')).toBeVisible();
  expect(screen.queryByText(plan.content)).toBeNull();
  expect(screen.queryByText(/Trabajó durante/)).toBeNull();
  expect(screen.queryByText('Reintentado')).toBeNull();
  reloaded.rerender(<Transcript messages={history} view="verbose" />);
  expect(screen.getByText(/· 12 s$/)).toBeVisible();
  expect(screen.getByText(/· 39 s$/)).toBeVisible();
  expect(screen.getByText('Reintentado')).toBeVisible();
  expect(screen.getAllByText('entradas.csv')).toHaveLength(4);
  expect(screen.getByText(plan.content)).toBeVisible();
  reloaded.rerender(<Transcript messages={history} />);
  expect(screen.queryByText(/Trabajó durante|entradas.csv|Reintentado/)).toBeNull();
  expect(screen.getByText('Archivo verificado.')).toBeVisible();
});

it('la primera visita a una conversación no muestra separador', () => {
  localStorage.clear();
  render(<Transcript sessionId="s10" messages={[
    { id: 1, role: 'user', content: 'Hola', ts: 1 }, { id: 2, role: 'assistant', content: 'Hola, ¿qué necesitas?', ts: 2 },
  ]} />);
  expect(screen.queryByRole('separator', { name: 'Nuevos mensajes' })).toBeNull();
});
