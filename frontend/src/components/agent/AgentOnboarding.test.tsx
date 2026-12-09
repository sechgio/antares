import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { agentApi, type AgentProfile } from '../../api/agentApi';
import { connectionsApi, type ConnectionProviderSpec } from '../../api/connectionsApi';
import AgentOnboarding, { AgentWelcome } from './AgentOnboarding';
import { onboardingUserMarkdown, profileNeedsOnboarding } from './onboardingCatalog';

vi.mock('../../api', () => ({ onNotify: () => () => {} }));

const profile: AgentProfile = {
  id: 'p1',
  name: 'reve',
  description: '',
  instructions: '',
  starter: '',
  tools: null,
  created_at: 1,
  updated_at: 1,
};

const github = (connected: boolean): ConnectionProviderSpec => ({
  id: 'github',
  label: 'GitHub',
  description: '',
  docs: '',
  auth_type: 'oauth_pkce',
  agent_tools: 'native',
  requires_client_secret: false,
  scopes: [],
  redirect_hint: '',
  provider: 'github',
  configured: true,
  connected,
});

beforeEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it('solo pide la presentación a agentes sin instrucciones ni identidad guardada', () => {
  expect(profileNeedsOnboarding(profile)).toBe(true);
  expect(profileNeedsOnboarding({ ...profile, instructions: 'Revisa PRs' })).toBe(false);
  expect(profileNeedsOnboarding({ ...profile, onboarded_at: 2, identity: 'x', user: 'y' })).toBe(false);
  expect(profileNeedsOnboarding(null)).toBe(false);
});

it('deduce idioma y zona horaria para USER.md', () => {
  const user = onboardingUserMarkdown('Automatizar tareas repetitivas', 'es-PE', 'America/Lima');
  expect(user).toMatch(/Idioma: Español/);
  expect(user).toMatch(/Zona horaria: America\/Lima/);
  expect(user).toMatch(/Propósito: Automatizar tareas repetitivas/);
});

it('elige propósito y trabajo, ofrece conectar la app y guarda sin preguntar tono ni zona horaria', async () => {
  vi.spyOn(connectionsApi, 'connectionsProviders').mockResolvedValue({ providers: [github(false)] } as never);
  const saved = {
    ...profile,
    onboarded_at: 3,
    identity: '- Rol: Revisor de código',
    user: '- Idioma: Español',
    starter: 'Revisa los cambios de mi rama actual.',
  };
  const onboard = vi.spyOn(agentApi, 'agentProfileOnboard').mockResolvedValue({ profile: saved });
  const onDone = vi.fn();
  const onOpenConnection = vi.fn();
  render(<AgentOnboarding profile={profile} onDone={onDone} onOpenConnection={onOpenConnection} />);

  expect(screen.getByRole('progressbar', { name: 'Avance de la presentación' })).toHaveAttribute(
    'aria-valuetext',
    'Paso 1 de 3',
  );
  fireEvent.click(screen.getByRole('button', { name: /Programar y desplegar proyectos/ }));
  expect(screen.getByRole('heading', { name: 'Dale un trabajo a reve' })).toHaveFocus();
  await waitFor(() => expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Paso 2 de 3'));
  fireEvent.click(screen.getByRole('button', { name: /Revisor de código/ }));

  expect(await screen.findByRole('heading', { name: 'Conecta tus apps' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));
  expect(onOpenConnection).toHaveBeenCalledWith('github');
  fireEvent.click(screen.getByRole('button', { name: 'Omitir por ahora' }));

  await waitFor(() => expect(onDone).toHaveBeenCalledWith(saved));
  const [params] = onboard.mock.calls[0];
  expect(params.identity).toEqual({ name: 'reve', role: 'Revisor de código', tone: 'Directo y cercano' });
  expect(params.user).toMatch(/Propósito: Programar y desplegar proyectos/);
  expect(params.starter).toBe('Revisa los cambios de mi rama actual.');
});

it('«Otra cosa» pide la tarea en una frase y guarda sin paso de apps', async () => {
  const onboard = vi.spyOn(agentApi, 'agentProfileOnboard').mockResolvedValue({ profile });
  render(<AgentOnboarding profile={profile} onDone={vi.fn()} />);

  fireEvent.click(screen.getByRole('button', { name: /Otra cosa/ }));
  const next = screen.getByRole('button', { name: 'Siguiente' }) as HTMLButtonElement;
  expect(next.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Tarea que quieres delegar'), {
    target: { value: 'Preparar el reporte de obra' },
  });
  fireEvent.click(next);

  await waitFor(() => expect(onboard).toHaveBeenCalled());
  expect(onboard.mock.calls[0][0].identity.role).toBe('Preparar el reporte de obra');
  expect(onboard.mock.calls[0][0].starter).toBeUndefined();
});

it('muestra el error si no se puede guardar', async () => {
  vi.spyOn(agentApi, 'agentProfileOnboard').mockRejectedValue(new Error('El agente ya no existe'));
  render(<AgentOnboarding profile={profile} onDone={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /Otra cosa/ }));
  fireEvent.change(screen.getByLabelText('Tarea que quieres delegar'), { target: { value: 'Algo' } });
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/ya no existe/);
});

it('al elegir el trabajo guarda en un clic si las apps sugeridas ya están conectadas', async () => {
  vi.spyOn(connectionsApi, 'connectionsProviders').mockResolvedValue({ providers: [github(true)] } as never);
  const onboard = vi.spyOn(agentApi, 'agentProfileOnboard').mockResolvedValue({ profile });
  render(<AgentOnboarding profile={profile} onDone={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /Programar y desplegar proyectos/ }));
  await waitFor(() => expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Paso 2 de 2'));
  fireEvent.click(screen.getByRole('button', { name: /Reproductor de errores/ }));
  await waitFor(() => expect(onboard).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('heading', { name: 'Conecta tus apps' })).not.toBeInTheDocument();
  expect(onboard.mock.calls[0][0].identity.role).toBe('Reproductor de errores');
});

it('retoma la presentación donde quedó al volver de conectar una app', async () => {
  vi.spyOn(connectionsApi, 'connectionsProviders').mockResolvedValue({ providers: [github(false)] } as never);
  const view = render(<AgentOnboarding profile={profile} onDone={vi.fn()} onOpenConnection={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /Programar y desplegar proyectos/ }));
  await waitFor(() => expect(connectionsApi.connectionsProviders).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Paso 2 de 3'));
  fireEvent.click(screen.getByRole('button', { name: /Revisor de código/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Conectar' }));
  view.unmount();

  const onboard = vi.spyOn(agentApi, 'agentProfileOnboard').mockResolvedValue({ profile });
  render(<AgentOnboarding profile={profile} onDone={vi.fn()} onOpenConnection={vi.fn()} />);
  expect(screen.getByRole('heading', { name: 'Conecta tus apps' })).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Omitir por ahora' }));
  await waitFor(() => expect(onboard.mock.calls[0]?.[0].identity.role).toBe('Revisor de código'));
  expect(sessionStorage.getItem('agent:onboarding:p1')).toBeNull();
});

it('«Otra cosa» se envía con Enter', async () => {
  const onboard = vi.spyOn(agentApi, 'agentProfileOnboard').mockResolvedValue({ profile });
  render(<AgentOnboarding profile={profile} onDone={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /Otra cosa/ }));
  const input = screen.getByLabelText('Tarea que quieres delegar');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(onboard).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: 'Preparar el reporte de obra' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(onboard).toHaveBeenCalledTimes(1));
});

it('«Saltar» guarda un asistente general sin pasar por los pasos', async () => {
  const onboard = vi.spyOn(agentApi, 'agentProfileOnboard').mockResolvedValue({ profile });
  const onDone = vi.fn();
  render(<AgentOnboarding profile={profile} onDone={onDone} />);
  fireEvent.click(screen.getByRole('button', { name: 'Saltar y empezar a conversar' }));
  await waitFor(() => expect(onDone).toHaveBeenCalledWith(profile));
  const [params] = onboard.mock.calls[0];
  expect(params.identity.role).toBe('Asistente general');
  expect(params.user).toMatch(/Propósito: Uso general/);
  expect(params.starter).toBeUndefined();
});

it('elige propósito y trabajo con las letras de cada opción', async () => {
  vi.spyOn(connectionsApi, 'connectionsProviders').mockResolvedValue({ providers: [] } as never);
  const onboard = vi.spyOn(agentApi, 'agentProfileOnboard').mockResolvedValue({ profile });
  render(<AgentOnboarding profile={profile} onDone={vi.fn()} />);
  const research = screen.getByRole('button', { name: /Investigar y resumir/ });
  expect(research).toHaveAttribute('aria-keyshortcuts', 'C');
  fireEvent.keyDown(research, { key: 'c' });
  const heading = screen.getByRole('heading', { name: 'Dale un trabajo a reve' });
  fireEvent.keyDown(heading, { key: 'z' });
  fireEvent.keyDown(heading, { key: 'b', ctrlKey: true });
  expect(onboard).not.toHaveBeenCalled();
  await waitFor(() => expect(connectionsApi.connectionsProviders).toHaveBeenCalled());
  fireEvent.keyDown(heading, { key: 'b' });
  await waitFor(() => expect(onboard.mock.calls[0]?.[0].identity.role).toBe('Redactor de informes diarios'));
});

it('la bienvenida muestra el primer encargo y lleva el foco al cuadro de mensaje', () => {
  render(
    <>
      <AgentWelcome
        profile={{ ...profile, description: 'Revisa los cambios.', starter: 'Revisa los cambios de mi rama actual.' }}
      />
      <div role="textbox" tabIndex={0} aria-label="Mensaje para el agente" />
    </>,
  );
  expect(screen.getByRole('heading', { name: 'reve está listo' })).toHaveFocus();
  expect(screen.getByText('Revisa los cambios de mi rama actual.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Completar y enviar' }));
  expect(screen.getByRole('textbox', { name: 'Mensaje para el agente' })).toHaveFocus();
});
