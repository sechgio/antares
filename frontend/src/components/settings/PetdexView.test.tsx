import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PetdexView from './PetdexView';

const PETDEX_MANIFEST_URL = 'https://assets.petdex.dev/manifests/petdex-v1.json';

const mockPetsManifest = {
  total: 3,
  pets: [
    {
      slug: 'belayer-cat',
      displayName: 'Belayer Cat',
      kind: 'creature',
      submittedBy: '0xdoublemoon',
      spritesheetUrl: 'https://assets.petdex.dev/pets/belayer-cat-7fa042c8b542/sprite.webp',
      petJsonUrl: 'https://assets.petdex.dev/pets/belayer-cat-7fa042c8b542/petjson.json'
    },
    {
      slug: 'lulu-capybara-2',
      displayName: 'Capibara Lulu',
      kind: 'creature',
      submittedBy: 'gitcjp',
      spritesheetUrl: 'https://assets.petdex.dev/pets/lulu-capybara-9f9107636ecc/sprite.webp',
      petJsonUrl: 'https://assets.petdex.dev/pets/lulu-capybara-9f9107636ecc/petjson.json'
    },
    {
      slug: 'test-custom-pet',
      displayName: 'Custom Test Pet',
      kind: 'character',
      submittedBy: 'tester',
      spritesheetUrl: 'https://assets.petdex.dev/pets/test-custom-pet/sprite.webp',
      petJsonUrl: 'https://assets.petdex.dev/pets/test-custom-pet/petjson.json'
    }
  ]
};

describe('PetdexView', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('pages the catalog to the cards that fit the available space', async () => {
    const pets = Array.from({ length: 20 }, (_, i) => ({
      slug: `pet-${i}`,
      displayName: `Pet ${i}`,
      kind: 'creature',
      submittedBy: 'tester',
      spritesheetUrl: `https://assets.petdex.dev/pets/pet-${i}/sprite.webp`,
    }));
    vi.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({ pets }) } as Response),
    );
    let resize: ((entries: Array<{ contentRect: { width: number; height: number } }>) => void) | null = null;
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: typeof resize) { resize = cb; }
      observe() {}
      disconnect() {}
    });

    render(<PetdexView />);
    expect(await screen.findByText('Pet 0')).toBeInTheDocument();
    expect(screen.getByText('Pet 19')).toBeInTheDocument();

    // 448px wide fits 4 cards of 104px + 8px gap; 224px tall fits 2 rows of 108px.
    act(() => resize?.([{ contentRect: { width: 448, height: 224 } }]));

    expect(screen.getByText('1–8 de 20')).toBeInTheDocument();
    expect(screen.getByText('1/3')).toBeInTheDocument();
    expect(screen.queryByText('Pet 8')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' }));
    expect(screen.getByText('Pet 8')).toBeInTheDocument();
    expect(screen.getByText('9–16 de 20')).toBeInTheDocument();
  });

  it('renders Petdex settings view and loads pets', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(mockPetsManifest),
      } as Response)
    );

    render(<PetdexView />);

    expect(screen.getByRole('switch', { name: 'Activar mascota' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Buscar mascota...')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Custom Test Pet')).toBeInTheDocument();
    });

    expect(fetchSpy).toHaveBeenCalledWith(PETDEX_MANIFEST_URL);
    expect(screen.getByText('Sincronizado con Petdex')).toBeInTheDocument();
    expect(screen.getByText('3 mascotas disponibles en el catálogo.')).toBeInTheDocument();
  });

  it('filters pets by search query and category', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(mockPetsManifest),
      } as Response)
    );

    render(<PetdexView />);

    await waitFor(() => {
      expect(screen.getByText('Custom Test Pet')).toBeInTheDocument();
    });

    const searchInput = screen.getByPlaceholderText('Buscar mascota...');
    fireEvent.change(searchInput, { target: { value: 'Capibara' } });

    expect(screen.queryByText('Custom Test Pet')).not.toBeInTheDocument();
    expect(screen.getByText('Capibara Lulu')).toBeInTheDocument();
  });

  it('toggles mascot activation and updates localStorage', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(mockPetsManifest),
      } as Response)
    );

    render(<PetdexView />);

    const toggle = screen.getByRole('switch', { name: 'Activar mascota' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(localStorage.getItem('petdex_enabled')).toBe('true');
  });

  it('selects a pet and persists spritesheet to localStorage', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(mockPetsManifest),
      } as Response)
    );

    render(<PetdexView />);

    await waitFor(() => {
      expect(screen.getByText('Custom Test Pet')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Custom Test Pet'));

    expect(localStorage.getItem('petdex_active_pet')).toBe('test-custom-pet');
    expect(localStorage.getItem('petdex_pet_spritesheet')).toBe(
      'https://assets.petdex.dev/pets/test-custom-pet/sprite.webp',
    );
  });

  it('syncs default spritesheet when active pet has no stored spritesheet', async () => {
    localStorage.setItem('petdex_active_pet', 'belayer-cat');

    vi.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(mockPetsManifest),
      } as Response)
    );

    render(<PetdexView />);

    await waitFor(() => {
      expect(localStorage.getItem('petdex_pet_spritesheet')).toBe(
        'https://assets.petdex.dev/pets/belayer-cat-7fa042c8b542/sprite.webp',
      );
    });
  });

  it('handles customizing scale, opacity and movement settings', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(mockPetsManifest),
      } as Response)
    );

    render(<PetdexView />);

    const scaleSlider = screen.getByLabelText('Escala');
    fireEvent.change(scaleSlider, { target: { value: '1.25' } });
    expect(localStorage.getItem('petdex_scale')).toBe('1.25');

    const opacitySlider = screen.getByLabelText('Opacidad');
    fireEvent.change(opacitySlider, { target: { value: '70' } });
    expect(localStorage.getItem('petdex_opacity')).toBe('70');

    const staticBtn = screen.getByText('Fijo');
    fireEvent.click(staticBtn);
    expect(localStorage.getItem('petdex_movement')).toBe('static');
  });

  it('falls back to offline presets cleanly on network failure', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.reject(new Error('Network error'))
    );

    render(<PetdexView />);

    await waitFor(() => {
      expect(screen.getByText('Modo Offline')).toBeInTheDocument();
    });

    expect(screen.getAllByText('Belayer Cat').length).toBeGreaterThan(0);
    expect(screen.getByText('Capibara Lulu')).toBeInTheDocument();
    expect(screen.queryByText('Custom Test Pet')).not.toBeInTheDocument();
  });

  it('uses a live manifest when persisting its cache fails', async () => {
    const originalSetItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function setItem(key, value) {
      if (key === 'petdex_manifest_cache') throw new DOMException('Quota exceeded', 'QuotaExceededError');
      return originalSetItem.call(this, key, value);
    });
    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockPetsManifest),
    } as Response);

    render(<PetdexView />);

    await waitFor(() => {
      expect(screen.getByText('Custom Test Pet')).toBeInTheDocument();
      expect(screen.getByText('Sincronizado con Petdex')).toBeInTheDocument();
    });
  });

  it('serves fresh cache immediately and revalidates in background', async () => {
    localStorage.setItem(
      'petdex_manifest_cache',
      JSON.stringify({
        cachedAt: Date.now(),
        pets: mockPetsManifest.pets,
      }),
    );

    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(mockPetsManifest),
      } as Response),
    );

    render(<PetdexView />);

    expect(screen.getByText('Custom Test Pet')).toBeInTheDocument();
    expect(screen.getByText('Catálogo en caché')).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledWith(PETDEX_MANIFEST_URL);

    await waitFor(() => {
      expect(screen.getByText('Sincronizado con Petdex')).toBeInTheDocument();
    });
  });

  it('keeps the explicit refresh result when the background request finishes later', async () => {
    localStorage.setItem(
      'petdex_manifest_cache',
      JSON.stringify({ cachedAt: Date.now(), pets: mockPetsManifest.pets }),
    );

    let resolveBackground!: (response: Response) => void;
    let resolveRefresh!: (response: Response) => void;
    const backgroundRequest = new Promise<Response>((resolve) => { resolveBackground = resolve; });
    const refreshRequest = new Promise<Response>((resolve) => { resolveRefresh = resolve; });
    const fetchSpy = vi.spyOn(global, 'fetch')
      .mockImplementationOnce(() => backgroundRequest)
      .mockImplementationOnce(() => refreshRequest);

    render(<PetdexView />);
    fireEvent.click(screen.getByRole('button', { name: 'Recargar catálogo' }));
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const newerManifest = {
      pets: [{ ...mockPetsManifest.pets[0], slug: 'newer-pet', displayName: 'Newer Pet' }],
    };
    const response = (manifest: unknown) => ({
      ok: true,
      json: () => Promise.resolve(manifest),
    } as Response);

    await act(async () => { resolveRefresh(response(newerManifest)); });
    expect(await screen.findByText('Newer Pet')).toBeInTheDocument();

    await act(async () => { resolveBackground(response(mockPetsManifest)); });

    expect(screen.getByText('Newer Pet')).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('petdex_manifest_cache')!).pets[0].displayName).toBe('Newer Pet');
  });

  it('ignores expired manifest cache and fetches again', async () => {
    localStorage.setItem(
      'petdex_manifest_cache',
      JSON.stringify({
        cachedAt: Date.now() - 25 * 60 * 60 * 1000,
        pets: mockPetsManifest.pets,
      }),
    );

    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(mockPetsManifest),
      } as Response),
    );

    render(<PetdexView />);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(PETDEX_MANIFEST_URL);
    });
  });

  it('uses cached manifest when manual refresh fails', async () => {
    localStorage.setItem(
      'petdex_manifest_cache',
      JSON.stringify({
        cachedAt: Date.now(),
        pets: mockPetsManifest.pets,
      }),
    );

    vi.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.reject(new Error('Network error'))
    );

    render(<PetdexView />);

    expect(screen.getByText('Catálogo en caché')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Recargar catálogo' }));

    await waitFor(() => {
      expect(screen.getByText('Catálogo en caché')).toBeInTheDocument();
    });

    expect(screen.getByText('Custom Test Pet')).toBeInTheDocument();
    expect(screen.queryByText('Modo Offline')).not.toBeInTheDocument();
  });

  describe('sprite preview animation', () => {
    function seedFreshCache() {
      localStorage.setItem(
        'petdex_manifest_cache',
        JSON.stringify({ cachedAt: Date.now(), pets: mockPetsManifest.pets }),
      );
      vi.spyOn(global, 'fetch').mockImplementation(() => new Promise<Response>(() => {}));
    }

    function installRafStub() {
      let pending: FrameRequestCallback | null = null;
      const rafSpy = vi.fn((cb: FrameRequestCallback) => {
        pending = cb;
        return 1;
      });
      vi.stubGlobal('requestAnimationFrame', rafSpy);
      vi.stubGlobal('cancelAnimationFrame', vi.fn());
      return {
        rafSpy,
        tick: (time: number) => {
          const cb = pending;
          pending = null;
          act(() => cb?.(time));
        },
      };
    }

    function firstCardSprite(): HTMLElement {
      const card = screen.getByTitle('Belayer Cat · creature');
      const sprite = card.querySelector<HTMLElement>('[style*="background-position"]');
      expect(sprite, 'sprite div with background-position style').toBeTruthy();
      return sprite!;
    }

    it('advances sprite frames on rAF ticks at the 150ms cadence', () => {
      seedFreshCache();
      const raf = installRafStub();

      render(<PetdexView />);

      const spriteAt = () => {
        const card = screen.getByTitle('Belayer Cat · creature');
        const sprite = card.querySelector<HTMLElement>('[style*="background-position"]');
        expect(sprite, 'sprite div with background-position style').toBeTruthy();
        return sprite!;
      };

      expect(spriteAt().style.backgroundPosition).toContain('0px 0px');

      let t = performance.now();
      raf.tick(t);
      for (let i = 0; i < 10; i++) {
        t += 16;
        raf.tick(t);
      }
      expect(spriteAt().style.backgroundPosition).toContain('-192px 0px');

      for (let i = 0; i < 10; i++) {
        t += 16;
        raf.tick(t);
      }
      expect(spriteAt().style.backgroundPosition).toContain('-384px 0px');

      expect(raf.rafSpy).toHaveBeenCalledTimes(22);
    });

    it('keeps previews static under prefers-reduced-motion', () => {
      seedFreshCache();
      vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as unknown as MediaQueryList);
      const rafSpy = vi.fn(() => 1);
      vi.stubGlobal('requestAnimationFrame', rafSpy);

      render(<PetdexView />);

      const sprite = firstCardSprite();
      expect(sprite.style.backgroundPosition).toContain('0px 0px');
      expect(rafSpy).not.toHaveBeenCalled();
    });
  });
});
