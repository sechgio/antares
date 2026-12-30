import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import MessageMarkdown from './MessageMarkdown';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it('muestra el ícono de YouTube y acorta las URLs sueltas', () => {
  const video = 'https://www.youtube.com/watch?v=abc_def';
  const guide = 'https://www.example.com/docs/guia';
  render(<MessageMarkdown text={`- [Rain Sounds](${video})\n\nFuente: ${guide}.`} />);

  const youtubeLink = screen.getByRole('link', { name: 'Rain Sounds' });
  expect(youtubeLink).toHaveAttribute('href', video);
  expect(youtubeLink.querySelector('svg rect')).not.toBeNull();
  expect(screen.getByRole('link', { name: 'example.com/docs/guia' })).toHaveAttribute('href', guide);
});

it('enlaza dominios sueltos con el favicon del sitio y deja intactos archivos y correos', () => {
  render(
    <MessageMarkdown
      text={'- **Crunchyroll** (crunchyroll.com/es-es): guía.\n- **iQIYI** (iq.com, versión es_mx).\n\nVer `app.com` en App.tsx o escribe a ana@mail.com.'}
    />,
  );

  const link = screen.getByRole('link', { name: 'crunchyroll.com/es-es' });
  expect(link).toHaveAttribute('href', 'https://crunchyroll.com/es-es');
  expect(link.querySelector('img')).toHaveAttribute('src', 'https://icons.duckduckgo.com/ip3/crunchyroll.com.ico');
  expect(screen.getByRole('link', { name: 'iq.com' })).toHaveAttribute('href', 'https://iq.com/');
  expect(screen.getAllByRole('link')).toHaveLength(2);
});

it('espera al cursor, permite llegar a la tarjeta y reutiliza la vista previa al volver', async () => {
  vi.useFakeTimers();
  const preview = vi.spyOn(agentApi, 'agentLinkPreview').mockResolvedValue({
    title: 'Título del sitio', description: 'Resumen de la página', image: 'data:image/png;base64,AAAA',
  });
  render(<MessageMarkdown text="**[Zapier](https://zapier.com/ai#intro)**" />);
  const link = screen.getByRole('link', { name: 'Zapier' });
  expect(link).not.toHaveAttribute('title');
  fireEvent.pointerEnter(link, { pointerType: 'mouse' });
  await wait(100);
  fireEvent.pointerLeave(link);
  await wait(500);
  expect(preview).not.toHaveBeenCalled();
  fireEvent.pointerEnter(link);
  await wait(119);
  expect(screen.queryByRole('tooltip')).toBeNull();
  await wait(1);
  expect(preview).toHaveBeenCalledWith('https://zapier.com/ai');
  const card = screen.getByRole('tooltip');
  expect(card).toHaveTextContent('Título del sitio');
  expect(card).toHaveTextContent('Resumen de la página');
  expect(card).toHaveTextContent('zapier.com/ai');
  expect(card.querySelector('img')).toHaveAttribute('src', 'data:image/png;base64,AAAA');
  expect(within(card).getByRole('link')).toHaveAttribute('href', 'https://zapier.com/ai#intro');
  fireEvent.pointerLeave(link);
  await wait(150);
  expect(card).toHaveAttribute('data-leaving');
  fireEvent.pointerEnter(card);
  expect(card).not.toHaveAttribute('data-leaving');
  await wait(400);
  expect(card).toBeInTheDocument();
  fireEvent.pointerLeave(card);
  await wait(200);
  expect(card).toHaveAttribute('data-leaving');
  fireEvent.pointerEnter(link);
  await wait(200);
  expect(screen.getByRole('tooltip')).toBe(card);
  expect(card).not.toHaveAttribute('data-leaving');
  fireEvent.pointerLeave(link);
  await wait(300);
  expect(card).not.toBeInTheDocument();
  fireEvent.pointerEnter(link);
  await wait(120);
  expect(screen.getByRole('tooltip')).toHaveTextContent('Título del sitio');
  expect(preview).toHaveBeenCalledTimes(1);
  fireEvent.scroll(window);
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('conserva el destino cuando falla la red y cierra con Escape sin quitar el foco', async () => {
  vi.useFakeTimers();
  vi.spyOn(agentApi, 'agentLinkPreview').mockRejectedValue(new Error('Sin conexión'));
  render(<MessageMarkdown text="[Guía](https://example.com/docs?lang=es)" />);
  const link = screen.getByRole('link');
  fireEvent.keyDown(document, { key: 'Tab' });
  act(() => link.focus());
  await wait(120);
  const card = screen.getByRole('tooltip');
  expect(link).toHaveAttribute('aria-describedby', card.id);
  expect(card).toHaveTextContent('Vista previa no disponible');
  expect(card).toHaveTextContent('example.com/docs');
  expect(card).not.toHaveTextContent('lang=es');
  fireEvent.keyDown(link, { key: 'Escape' });
  expect(card).not.toBeInTheDocument();
  expect(link).toHaveFocus();
  expect(link).toHaveAttribute('href', 'https://example.com/docs?lang=es');
});

it('al alternar teclado y ratón solo muestra la tarjeta del último enlace', async () => {
  vi.useFakeTimers();
  const preview = vi.spyOn(agentApi, 'agentLinkPreview').mockResolvedValue({ title: '', description: '' });
  render(<MessageMarkdown text="uno.com y dos.com" />);
  const [first, second] = screen.getAllByRole('link');
  fireEvent.pointerEnter(first, { pointerType: 'touch' });
  await wait(550);
  expect(preview).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: 'Tab' });
  act(() => first.focus());
  await wait(500);
  expect(screen.getByRole('tooltip')).toHaveTextContent('uno.com');
  fireEvent.pointerEnter(second);
  await wait(500);
  expect(screen.getByRole('tooltip')).toHaveTextContent('dos.com');
});
