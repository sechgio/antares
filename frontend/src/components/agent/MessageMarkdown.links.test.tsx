import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import MessageMarkdown from './MessageMarkdown';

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
