import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SelectionChromeOverlay } from '../editor/SelectionChromeOverlay';
import { MeasurementBadge } from '../editor/CanvasRulers';

describe('Canvas overlay legibility at camera zoom', () => {
  it('keeps selection edges and measurements readable as the camera zoom changes', () => {
    const props = {
      bbox: { x: 10, y: 10, w: 50, h: 40 },
      onResize: vi.fn(),
      onRotate: vi.fn(),
    };
    const { rerender } = render(<SelectionChromeOverlay {...props} zoom={1} />);

    for (const zoom of [1, 0.25, 0.5, 2, 4]) {
      rerender(<SelectionChromeOverlay {...props} zoom={zoom} />);
      const badge = screen.getByTestId('canvas-size-badge');
      expect(parseFloat(badge.style.fontSize) * zoom, `badge at ${zoom}×`).toBeCloseTo(11);
      expect(badge.style.background).toBe('var(--cv-accent)');
      const edge = screen.getByTestId('canvas-selection-chrome');
      expect(parseFloat(edge.style.outline) * zoom, `edge at ${zoom}×`).toBeCloseTo(1);
      const handle = screen.getByTestId('canvas-resize-handle-nw');
      expect(parseFloat(handle.style.width) * zoom, `handle at ${zoom}×`).toBeCloseTo(7);
    }
  });

  it('distinguishes distance measurements from selection measurements', () => {
    render(<MeasurementBadge label="12 mm" zoom={0.5} />);
    const badge = screen.getByTestId('canvas-measurement-badge');
    expect(badge.style.background).toBe('var(--cv-accent-2)');
    expect(parseFloat(badge.style.fontSize) * 0.5).toBeCloseTo(11);
  });
});
