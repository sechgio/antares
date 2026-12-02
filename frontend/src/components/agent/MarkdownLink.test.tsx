import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import MessageMarkdown from './MessageMarkdown';

it('muestra enlaces limpios con ícono de YouTube y convierte URLs sueltas', () => {
  const { container } = render(
    <MessageMarkdown
      text={'- [Rain Sounds](https://www.youtube.com/watch?v=abc_def)\n\nFuente: https://www.example.com/docs/guia.'}
    />,
  );

  expect(screen.getByRole('link', { name: 'Rain Sounds' })).toHaveAttribute(
    'href',
    'https://www.youtube.com/watch?v=abc_def',
  );
  expect(container.querySelector('a[href*="youtube"] svg rect')).not.toBeNull();
  expect(screen.getByRole('link', { name: 'example.com/docs/guia' })).toHaveAttribute(
    'href',
    'https://www.example.com/docs/guia',
  );
});
