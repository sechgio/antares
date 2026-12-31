import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { progressText, conversationLanguage } from './statusPhrase';
import { mergePreferences, preferenceRequest } from './responsePreferences';
import { ResponseContext, ResponseFeedback, PreferenceSuggestion } from './ResponseFeedback';
import { agentApi, type AgentProfile } from '../../api/agentApi';
import MessageMarkdown from './MessageMarkdown';
import Reasoning from './Reasoning';

it('mantiene la fórmula y el bloque de código dentro de su paso incluso tras una línea en blanco', () => {
  const text = [
    '1. **Calcula.**',
    '',
    '   =SUMA(A2;A3)',
    '',
    '   ```python',
    '   print(15 + 27)',
    '   ```',
    '2. **Verifica.**',
    '   El total es 42.',
    '',
    'Límite de la muestra.',
  ].join('\n');
  const { container } = render(<MessageMarkdown text={text} />);
  const steps = container.querySelectorAll('ol > li');
  expect(steps).toHaveLength(2);
  expect(steps[0]).toHaveTextContent('=SUMA(A2;A3)');
  expect(steps[0].querySelector('pre')).toHaveTextContent('print(15 + 27)');
  expect(steps[1]).toHaveTextContent('El total es 42.');
  expect(steps[1]).not.toHaveTextContent('Límite');
});

it('no separa una ecuación de varias líneas del paso al que pertenece', () => {
  const text = '1. **Calcula.**\n\n$$\n15 / 60 = 0,25\n$$\n\n2. **Comprueba.**\n\n=15/60';
  const { container } = render(<MessageMarkdown text={text} />);
  const steps = container.querySelectorAll('ol > li');
  expect(steps[0]).toHaveTextContent('15 / 60 = 0,25');
  expect(steps[1]).toHaveTextContent('=15/60');
});

it('mantiene el razonamiento contraído mientras se genera la respuesta', () => {
  render(<Reasoning text="Planning Excel workbook creation" streaming />);
  const button = screen.getByRole('button');
  expect(button).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-expanded', 'true');
});

it('un cambio de formato conserva el idioma de los avances y no enseña el razonamiento', () => {
  const lang = conversationLanguage(
    ['Haz un Excel', 'Mejor en una tabla', 'ok'].map((content) => ({ role: 'user', content, ts: 1 })),
  );
  expect(progressText('Planning Excel workbook creation', lang)).toMatch(/Preparando|Planificando/);
  expect(progressText('Leyendo el archivo', 'en')).toBe('Reading the file');
});

it('una valoración queda local y solo el consentimiento modifica USER.md o SOUL.md', async () => {
  const profile: AgentProfile = {
    id: 'antares-personal',
    name: 'Principal',
    user: 'Prefiere PDF',
    instructions: '',
    starter: '',
    description: '',
    tools: null,
    created_at: 0,
    updated_at: 0,
  };
  const list = vi.spyOn(agentApi, 'agentProfilesList').mockResolvedValue({ profiles: [profile] });
  const save = vi
    .spyOn(agentApi, 'agentProfileSave')
    .mockImplementation(async (args) => ({ profile: { ...profile, user: args.user } }));
  const saved = vi.fn();
  render(
    <ResponseContext.Provider value={{ personal: profile, agent: profile, sessionId: 'prueba', saved }}>
      <ResponseFeedback messageId={30} close={() => {}} />
    </ResponseContext.Provider>,
  );
  fireEvent.click(screen.getByText('Demasiado larga'));
  expect(localStorage.getItem('antares.feedback.v1.prueba.30')).toBe('Demasiado larga');
  expect(list).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Guardar para mí'));
  expect(await screen.findByText('Preferencia guardada')).toBeVisible();
  expect(saved).toHaveBeenCalledWith(
    expect.objectContaining({ user: 'Prefiere PDF\n\n- Extensión de respuesta: breve.' }),
  );
  fireEvent.click(screen.getByText('Quitar valoración'));
  expect(localStorage.getItem('antares.feedback.v1.prueba.30')).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
  const updated = saved.mock.calls[0][0];
  render(
    <ResponseContext.Provider value={{ sessionId: 'prueba', personal: updated, saved }}>
      <PreferenceSuggestion text="Desde ahora responde más corto" />
    </ResponseContext.Provider>,
  );
  expect(screen.queryByText(/guardar esta preferencia/)).toBeNull();
  list.mockRestore();
  save.mockRestore();
});

it('propone preferencias duraderas sin aplicar las temporales y admite quitar la elección', () => {
  const request = preferenceRequest('Desde ahora responde más corto');
  expect(request).toEqual({ length: 'breve' });
  expect(preferenceRequest('From now on, keep answers short')).toEqual(request);
  expect(preferenceRequest('Esta vez responde más corto')).toBeNull();
  expect(mergePreferences(mergePreferences('Mis notas', request!), { length: undefined })).toBe('Mis notas');
  render(
    <ResponseContext.Provider value={{ sessionId: 'id', saved: vi.fn() }}>
      <PreferenceSuggestion text="Desde ahora responde más corto" />
    </ResponseContext.Provider>,
  );
  fireEvent.click(screen.getByText('Ahora no'));
  expect(screen.queryByText(/guardar esta preferencia/)).toBeNull();
});
