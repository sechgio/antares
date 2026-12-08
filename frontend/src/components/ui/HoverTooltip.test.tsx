import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { computeTooltipPosition, HoverTooltip, WithHoverTooltip } from './HoverTooltip';

describe('computeTooltipPosition', () => {
  const viewport = { width: 1000, height: 800 };

  it('clamps a bottom tooltip so the full label stays inside the viewport', () => {
    const trigger = { top: 8, right: 992, bottom: 40, left: 960, width: 32, height: 32 };
    const tip = { width: 180, height: 28 };
    const pos = computeTooltipPosition(trigger, tip, 'bottom', viewport);

    expect(pos.left).toBe(812);
    expect(pos.left + tip.width).toBeLessThanOrEqual(viewport.width - 8);
    expect(pos.top).toBe(48);
    expect(pos.placement).toBe('bottom');
  });

  it('flips from bottom to top when there is no space below', () => {
    const trigger = { top: 760, right: 200, bottom: 792, left: 160, width: 40, height: 32 };
    const pos = computeTooltipPosition(trigger, { width: 120, height: 40 }, 'bottom', viewport);
    expect(pos.placement).toBe('top');
    expect(pos.top).toBe(712);
  });

  it('flips from right to left when there is no space on the right', () => {
    const trigger = { top: 40, right: 990, bottom: 72, left: 958, width: 32, height: 32 };
    const pos = computeTooltipPosition(trigger, { width: 160, height: 28 }, 'right', viewport);
    expect(pos.placement).toBe('left');
    expect(pos.left + 160).toBeLessThanOrEqual(trigger.left);
  });
});

describe('HoverTooltip', () => {
  it('keeps a bare tooltip out of the accessibility tree until the trigger is active', () => {
    render(
      <button type="button" aria-label="Top tip">
        Action
        <HoverTooltip label="Top tip" placement="top" />
      </button>,
    );

    const trigger = screen.getByRole('button', { name: 'Top tip' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    fireEvent.focus(trigger);
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveClass('fixed');
    expect(tip).toHaveTextContent('Top tip');
    expect(document.body.contains(tip)).toBe(true);

    fireEvent.blur(trigger);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });
});

// El estado «warm» del módulo compara contra Date.now(): cada test arranca más tarde que el anterior.
let clock = Date.now() + 60_000;

function hover(el: Element) {
  fireEvent.mouseEnter(el);
  act(() => vi.advanceTimersByTime(400));
}

describe('WithHoverTooltip', () => {
  beforeEach(() => {
    clock += 10_000;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: clock });
  });

  it('strips native title and shows a portaled tooltip on hover', () => {
    render(
      <div style={{ overflow: 'hidden', width: 40 }}>
        <WithHoverTooltip label="Renombrar" placement="right">
          <button type="button" title="Renombrar" aria-label="Renombrar">
            Edit
          </button>
        </WithHoverTooltip>
      </div>,
    );

    const button = screen.getByRole('button', { name: 'Renombrar' });
    expect(button).not.toHaveAttribute('title');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    hover(button.parentElement!);
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent('Renombrar');
    expect(tip).toHaveClass('fixed');
    expect(tip).toHaveClass('z-tooltip');
    expect(tip.className).toMatch(/bg-\[var\(--text-primary\)\]/);
    expect(tip.querySelector('span[aria-hidden="true"]')).toBeInTheDocument();
    expect(tip.style.transform).not.toMatch(/translateX\(-50%\)/);
    expect(document.body.contains(tip)).toBe(true);

    fireEvent.mouseLeave(button.parentElement!);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('does not render a tooltip when label is empty', () => {
    render(
      <WithHoverTooltip label="">
        <button type="button" aria-label="Sin tip">
          X
        </button>
      </WithHoverTooltip>,
    );

    hover(screen.getByRole('button', { name: 'Sin tip' }).parentElement!);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('shows and hides the tooltip for keyboard focus', () => {
    render(
      <WithHoverTooltip label="Acción accesible">
        <button type="button" aria-label="Acción accesible">A</button>
      </WithHoverTooltip>,
    );

    const button = screen.getByRole('button', { name: 'Acción accesible' });
    fireEvent.focus(button);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Acción accesible');

    fireEvent.blur(button);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('renders the inverted tooltip with shortcut', () => {
    render(
      <WithHoverTooltip label="Acciones" shortcut="Ctrl+," placement="top">
        <button type="button" aria-label="Acciones">
          *
        </button>
      </WithHoverTooltip>,
    );

    hover(screen.getByRole('button', { name: 'Acciones' }).parentElement!);
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent('Acciones');
    expect(tip).toHaveTextContent('Ctrl+,');
    expect(tip.className).toMatch(/bg-\[var\(--text-primary\)\]/);
    expect(tip).toHaveClass('fixed');
    expect(tip).not.toHaveClass('relative');
  });

  it('keeps the full label when the trigger sits against the right edge', () => {
    render(
      <div style={{ position: 'absolute', right: 0 }}>
        <WithHoverTooltip label="Actualizar vista previa" placement="bottom">
          <button type="button" aria-label="Actualizar vista previa">
            Refresh
          </button>
        </WithHoverTooltip>
      </div>,
    );

    hover(screen.getByRole('button', { name: 'Actualizar vista previa' }).parentElement!);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Actualizar vista previa');
  });

  it('waits before showing on hover and cancels if the pointer leaves first', () => {
    render(
      <WithHoverTooltip label="Copiar">
        <button type="button">C</button>
      </WithHoverTooltip>,
    );
    const trigger = screen.getByRole('button', { name: 'C' }).parentElement!;

    fireEvent.mouseEnter(trigger);
    act(() => vi.advanceTimersByTime(399));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    fireEvent.mouseLeave(trigger);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    hover(trigger);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Copiar');
  });

  it('opens the next tooltip instantly and without fade while sweeping a toolbar', () => {
    render(
      <>
        <WithHoverTooltip label="Uno">
          <button type="button">1</button>
        </WithHoverTooltip>
        <WithHoverTooltip label="Dos">
          <button type="button">2</button>
        </WithHoverTooltip>
      </>,
    );
    const first = screen.getByRole('button', { name: '1' }).parentElement!;
    const second = screen.getByRole('button', { name: '2' }).parentElement!;

    hover(first);
    expect(screen.getByRole('tooltip')).toHaveClass('transition-opacity');
    fireEvent.mouseLeave(first);
    fireEvent.mouseEnter(second);
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent('Dos');
    expect(tip).not.toHaveClass('transition-opacity');

    fireEvent.mouseLeave(second);
    act(() => vi.advanceTimersByTime(300));
    fireEvent.mouseEnter(first);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('hides on click and ignores the focus the click causes', () => {
    render(
      <WithHoverTooltip label="Guardar">
        <button type="button">G</button>
      </WithHoverTooltip>,
    );
    const button = screen.getByRole('button', { name: 'G' });

    hover(button.parentElement!);
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    fireEvent.pointerDown(button);
    fireEvent.focus(button);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    act(() => vi.advanceTimersByTime(500));
    fireEvent.blur(button);
    fireEvent.focus(button);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Guardar');
  });
});

describe('clases de WithHoverTooltip', () => {
  it.each([
    [undefined, 'relative inline-flex'],
    ['min-w-0', 'relative inline-flex min-w-0'],
    ['absolute -right-1.5', 'inline-flex absolute -right-1.5'],
    ['fixed left-3 flex', 'fixed left-3 flex'],
    ['hover:flex', 'relative inline-flex hover:flex'],
  ])('deja que %s sustituya a la posición o el display base', (className, expected) => {
    render(
      <WithHoverTooltip label="Ayuda" className={className}>
        <button type="button">Abrir</button>
      </WithHoverTooltip>,
    );
    expect(screen.getByRole('button', { name: 'Abrir' }).parentElement).toHaveClass(expected, { exact: true });
  });
});
