import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PetMascot from '../PetMascot';

describe('PetMascot', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('renders nothing when disabled', () => {
    localStorage.setItem('petdex_enabled', 'false');
    const { container } = render(<PetMascot />);
    expect(container.firstChild).toBeNull();
  });

  it('renders the enabled mascot and updates its scale on config changes', async () => {
    localStorage.setItem('petdex_enabled', 'true');
    localStorage.setItem('petdex_pet_spritesheet', 'https://assets.petdex.dev/pets/belayer-cat-7fa042c8b542/sprite.webp');
    localStorage.setItem('petdex_scale', '1.25');
    localStorage.setItem('petdex_opacity', '80');

    render(<PetMascot />);

    const mascot = await screen.findByTestId('pet-mascot-container');
    expect(mascot).toBeInTheDocument();
    expect(mascot.className).toContain('z-float');
    expect(mascot).toBe(screen.getByRole('button', { name: /saltar/i }));
    expect(mascot.style.opacity).toBe('0.8');
    expect(mascot.style.width).toBe(`${192 * 1.25}px`);

    for (const scale of [1, 1.5]) {
      localStorage.setItem('petdex_scale', String(scale));
      act(() => { window.dispatchEvent(new Event('petdex-config-changed')); });
      expect(mascot.style.width).toBe(`${192 * scale}px`);
    }
  });

  it('walks with a compositor animation instead of per-frame React renders', async () => {
    vi.useFakeTimers();
    localStorage.setItem('petdex_enabled', 'true');
    localStorage.setItem('petdex_pos_x', '500');
    localStorage.setItem('petdex_pos_y', '100');
    const animation = { currentTime: 1000, onfinish: null, cancel: vi.fn() };
    const animate = vi.fn(() => animation);
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });

    let commitCount = 0;
    render(
      <Profiler id="pet-mascot" onRender={() => { commitCount += 1; }}>
        <PetMascot />
      </Profiler>,
    );

    const mascot = screen.getByTestId('pet-mascot-container');
    expect(animate).toHaveBeenCalledTimes(1);
    const [keyframes, options] = animate.mock.calls[0] as unknown as [Keyframe[], KeyframeAnimationOptions];
    expect(keyframes[0].transform).toBe('translate3d(500px, 100px, 0)');
    expect(keyframes[1].transform).toBe('translate3d(0px, 100px, 0)');
    expect(options).toMatchObject({ easing: 'linear', fill: 'forwards' });
    expect(screen.getByTestId('pet-mascot-sprite').className).toContain('pet-mascot-frames');

    const commitsWhileWalking = commitCount;
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(commitCount).toBe(commitsWhileWalking);

    fireEvent.mouseEnter(mascot);
    const walkedX = 500 - (12 / 130) * 1000;
    expect(animation.cancel).toHaveBeenCalled();
    expect(mascot.style.transform).toBe(`translate3d(${walkedX}px, 100px, 0)`);

    Reflect.deleteProperty(HTMLElement.prototype, 'animate');
  });

  it.each([
    ['mouseEnter', '-624px'],
    ['click', '-832px'],
  ] as const)('plays the expected sprite animation on %s', async (event, offset) => {
    localStorage.setItem('petdex_enabled', 'true');
    localStorage.setItem('petdex_pet_spritesheet', 'https://assets.petdex.dev/pets/belayer-cat-7fa042c8b542/sprite.webp');

    render(<PetMascot />);

    const mascot = await screen.findByTestId('pet-mascot-container');
    fireEvent[event](mascot);
    await waitFor(() => {
      expect(screen.getByTestId('pet-mascot-sprite').style.backgroundPosition).toContain(offset);
    });
  });

  it('persists the dragged position and suppresses the click after a drag', async () => {
    localStorage.setItem('petdex_enabled', 'true');
    localStorage.setItem('petdex_pet_spritesheet', 'https://assets.petdex.dev/pets/belayer-cat-7fa042c8b542/sprite.webp');
    localStorage.setItem('petdex_movement', 'static');

    render(<PetMascot />);

    const mascot = await screen.findByTestId('pet-mascot-container');
    const initialTransform = mascot.style.transform;

    fireEvent.pointerDown(mascot, { clientX: 120, clientY: 120, button: 0, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 220, clientY: 180, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 220, clientY: 180, pointerId: 1 });
    await waitFor(() => {
      expect(mascot.style.transform).not.toBe(initialTransform);
    });
    expect(localStorage.getItem('petdex_pos_x')).toBeTruthy();
    expect(localStorage.getItem('petdex_pos_y')).toBeTruthy();

    fireEvent.click(mascot);
    const sprite = screen.getByTestId('pet-mascot-sprite');
    expect(sprite.style.backgroundPosition).not.toContain('-832px');
  });
});
