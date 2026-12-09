import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import MappingPreviewPanel from './MappingPreviewPanel';
import type { VisualMapping } from '../../types';

vi.mock('./MappingOverlay', () => ({ default: () => null }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const mapping = { page: 0, x: 1, y: 1, width: 10, height: 10 } as VisualMapping;

it('pide una imagen más grande al backend solo cuando el zoom la necesita', async () => {
  const widths: number[] = [];
  vi.spyOn(window.electronAPI!, 'invoke').mockImplementation(async (method: string, params?: unknown) => {
    if (method !== 'formatos_render_template_page') return {};
    widths.push((params as { max_width: number }).max_width);
    return { image_base64: 'aW1n', mime_type: 'image/jpeg', page_width: 595, page_height: 842 };
  });
  const props = { formatId: 'f1', mapping, onChange: vi.fn() };

  const { rerender } = render(<MappingPreviewPanel {...props} zoom={100} />);
  const image = await screen.findByAltText('Template página 1');
  expect(widths).toEqual([400]);

  rerender(<MappingPreviewPanel {...props} zoom={300} />);
  await waitFor(() => expect(widths).toEqual([400, 1200]));
  expect(screen.getByAltText('Template página 1')).toBe(image);

  vi.useFakeTimers();
  rerender(<MappingPreviewPanel {...props} zoom={50} />);
  await act(() => vi.runOnlyPendingTimersAsync());
  expect(widths).toEqual([400, 1200]);
});

it('no repite el pedido cuando el backend ya entregó su máxima resolución', async () => {
  const widths: number[] = [];
  vi.spyOn(window.electronAPI!, 'invoke').mockImplementation(async (method: string, params?: unknown) => {
    if (method !== 'formatos_render_template_page') return {};
    const maxWidth = (params as { max_width: number }).max_width;
    widths.push(maxWidth);
    return {
      image_base64: 'aW1n',
      mime_type: 'image/jpeg',
      page_width: 595,
      page_height: 842,
      rendered_width: Math.min(maxWidth, 800),
    };
  });
  const props = { formatId: 'f1', mapping, onChange: vi.fn() };

  const { rerender } = render(<MappingPreviewPanel {...props} zoom={300} />);
  await screen.findByAltText('Template página 1');
  expect(widths).toEqual([1200]);

  vi.useFakeTimers();
  rerender(<MappingPreviewPanel {...props} zoom={500} />);
  await act(() => vi.runOnlyPendingTimersAsync());
  expect(widths).toEqual([1200]);
});
