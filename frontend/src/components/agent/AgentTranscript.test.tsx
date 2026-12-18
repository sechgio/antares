import { act, render, screen, waitFor } from '@testing-library/react';
import { type ComponentProps } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { AgentArtifact, AgentMessage } from '../../api/agentApi';
import { AgentTranscript } from './AgentTranscript';
import { groupTurns, placeArtifacts, placePanels } from './AgentTimeline';

const { artifactListRenders } = vi.hoisted(() => ({ artifactListRenders: vi.fn() }));
vi.mock('./ArtifactCard', () => ({
  ArtifactList: ({ artifacts }: { artifacts: AgentArtifact[] }) => {
    artifactListRenders();
    return <p>{artifacts.map((artifact) => artifact.id).join(',')}</p>;
  },
}));
vi.mock('./AgentProactive', () => ({ AgentChatIdeas: () => null }));
vi.mock('./AgentFileCards', () => ({ default: () => null }));

type TranscriptState = ComponentProps<typeof AgentTranscript>['transcript'];

const noop = () => {};
const asyncNoop = async () => {};
const identity = { seed: 'antares-agent', name: 'Agente' };
const profiles: ComponentProps<typeof AgentTranscript>['profiles'] = [];
const accepted = {};
const listRef = { current: null };
const artifacts: AgentArtifact[] = [
  {
    id: 'informe',
    family: 'informe',
    template_id: 'tpl',
    template_revision: '1',
    files: [{ name: 'informe.pdf', sha256: '0'.repeat(64), pages: 1, mime: 'application/pdf', size: 10 }],
  },
];

function transcriptFor(messages: AgentMessage[]): TranscriptState {
  const turns = groupTurns(messages);
  return {
    earlier: null,
    before: null,
    historySearchOpen: false,
    artifactShelfOpen: false,
    credentialsOpen: false,
    historyBusy: false,
    loadingMessages: false,
    changingSession: false,
    messages,
    turns,
    artifacts,
    turnArtifacts: placeArtifacts(turns, artifacts),
    turnPanels: placePanels(turns, []),
    messagesSessionId: 's1',
    transcriptView: 'normal',
    compactTranscript: true,
    questionTurn: null,
    questions: [],
    reloadVisibleMessages: noop,
    attention: null,
    plan: null,
    handoffs: [],
    historyTarget: null,
    running: true,
    messagesStale: false,
    pending: [],
    context: null,
    showJump: false,
    announcement: null,
    listRef,
    onListScroll: noop,
    jumpToEnd: noop,
  } as unknown as TranscriptState;
}

function Transcript({ messages, sessionId = 's1' }: { messages: AgentMessage[]; sessionId?: string }) {
  return (
    <AgentTranscript
      transcript={{ ...transcriptFor(messages), messagesSessionId: sessionId }}
      admitting={false}
      session={null}
      sessionId={sessionId}
      showHero={false}
      agentIdentity={identity}
      readyProviders={[]}
      onConfigureProvider={undefined}
      sessions={[]}
      selectSession={noop}
      undoEffect={asyncNoop}
      respondPanelStable={asyncNoop}
      planEvidenceAction={noop}
      deciding={null}
      decide={asyncNoop}
      decideWithRule={asyncNoop}
      activeProfile={null}
      onOpenModule={noop}
      profiles={profiles}
      acceptedProposals={accepted}
      onReviewProfile={noop}
      onOpenProfile={asyncNoop}
      decisions={null}
    />
  );
}

it('la respuesta terminada ofrece copia desde el chat', () => {
  render(<Transcript messages={[
    { id: 1, role: 'user', content: '¿Está listo?', ts: 1 },
    { id: 2, role: 'assistant', content: 'El informe está listo.', ts: 2 },
  ]} />);

  expect(screen.getByRole('button', { name: 'Copiar respuesta' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Opciones de la respuesta' })).not.toBeInTheDocument();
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

it('la primera visita a una conversación no muestra separador', () => {
  localStorage.clear();
  render(<Transcript sessionId="s10" messages={[
    { id: 1, role: 'user', content: 'Hola', ts: 1 }, { id: 2, role: 'assistant', content: 'Hola, ¿qué necesitas?', ts: 2 },
  ]} />);
  expect(screen.queryByRole('separator', { name: 'Nuevos mensajes' })).toBeNull();
});
