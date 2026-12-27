import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import ErrorBoundary from '../ErrorBoundary';

describe('ErrorBoundary Component', () => {
  it('displays the rendering error and restores the content after retry', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    let throwError = false;
    const DynamicChild = () => {
      if (throwError) {
        throw new Error('Dynamic crash');
      }
      return <div>Normal Content</div>;
    };

    const boundary = () => (
      <ErrorBoundary>
        <DynamicChild />
      </ErrorBoundary>
    );
    try {
      const { rerender } = render(boundary());
      expect(screen.getByText('Normal Content')).toBeInTheDocument();

      throwError = true;
      rerender(boundary());
      expect(screen.getByText('Ocurrió un error inesperado en la interfaz')).toBeInTheDocument();
      expect(screen.getByText('Error: Dynamic crash', { selector: 'p' })).toBeInTheDocument();

      throwError = false;
      fireEvent.click(screen.getByRole('button', { name: /Reintentar/i }));
      expect(screen.getByText('Normal Content')).toBeInTheDocument();
    } finally {
      consoleSpy.mockRestore();
    }
  });
});
