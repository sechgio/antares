import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import FindReplaceBar from '../editor/FindReplaceBar';
import type { CanvasLayer } from '../types';
import { boxCss } from './fixtures';

const layers = [
  {
    id: 'a',
    type: 'text',
    name: 'a',
    value: 'Cliente Norte',
    pageIndex: 0,
    cssVars: boxCss('0mm', '0mm', '1mm', '1mm'),
  },
  { id: 'b', type: 'text', name: 'b', value: 'Norte', pageIndex: 1, cssVars: boxCss('0mm', '0mm', '1mm', '1mm') },
] as CanvasLayer[];

function setup() {
  const props = { onReveal: vi.fn(), onReplaceLayers: vi.fn(), onClose: vi.fn() };
  render(<FindReplaceBar layers={layers} {...props} />);
  return props;
}

describe('FindReplaceBar', () => {
  it('reveals the first match on Enter, then steps forward and back', () => {
    const { onReveal } = setup();
    const input = screen.getByLabelText('Buscar texto');
    fireEvent.change(input, { target: { value: 'norte' } });
    expect(screen.getByText('1 de 2')).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(onReveal.mock.calls.map(([m]) => m.layerId)).toEqual(['a', 'b', 'a']);
  });

  it('replaces the current match or all of them in one write', () => {
    const { onReplaceLayers } = setup();
    fireEvent.change(screen.getByLabelText('Buscar texto'), { target: { value: 'Norte' } });
    fireEvent.change(screen.getByLabelText('Reemplazar por'), { target: { value: 'Sur' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reemplazar' }));
    expect(onReplaceLayers.mock.calls[0][0].map((l: CanvasLayer) => l.value)).toEqual(['Cliente Sur', 'Norte']);
    fireEvent.click(screen.getByRole('button', { name: 'Todo' }));
    expect(onReplaceLayers.mock.calls[1][0].map((l: CanvasLayer) => l.value)).toEqual(['Cliente Sur', 'Sur']);
  });

  it('closes on Escape without letting the key reach the canvas', () => {
    const { onClose } = setup();
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    fireEvent.keyDown(screen.getByLabelText('Buscar texto'), { key: 'Escape' });
    window.removeEventListener('keydown', onWindowKey);
    expect(onClose).toHaveBeenCalled();
    expect(onWindowKey).not.toHaveBeenCalled();
  });
});
