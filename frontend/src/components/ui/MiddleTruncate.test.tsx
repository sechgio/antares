import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import MiddleTruncate from './MiddleTruncate';

describe('MiddleTruncate', () => {
  it('keeps the end of a long name, where files differ, outside the ellipsis', () => {
    const name = 'IMG_20261130_074512_HDR_OT-2026-000012845_medidor_antes.png';
    render(<MiddleTruncate text={name} />);

    expect(screen.getByTitle(name)).toHaveTextContent(name);
    expect(screen.getByText('_antes.png')).toHaveClass('shrink-0');
  });

  it('does not split an emoji across the cut', () => {
    render(<MiddleTruncate text="caja_medidor_ñandú_🐦abcd.webp" />);

    expect(screen.getByText('🐦abcd.webp')).toHaveClass('shrink-0');
    expect(screen.getByText('caja_medidor_ñandú_')).toHaveClass('truncate');
  });

  it('renders short names whole', () => {
    render(<MiddleTruncate text="a.png" />);

    expect(screen.getByText('a.png')).toHaveClass('truncate');
  });
});
