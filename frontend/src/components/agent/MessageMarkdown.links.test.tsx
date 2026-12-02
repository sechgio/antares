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
