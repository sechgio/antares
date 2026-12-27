import type { MascotMovement } from '../layout/PetMascot';
import { useState, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Search, Check, RefreshCw, ChevronLeft, ChevronRight, PawPrint } from 'lucide-react';
import { WithHoverTooltip } from '@/components/ui/HoverTooltip';
import Toggle from '../ui/Toggle';
import { reportFrontendError } from '../../utils/observability';
import Button from '@/components/ui/Button';
import { errorMessage } from '@/utils/errors';
import { httpsUrl } from '../layout/radio/core';

interface Pet {
  slug: string;
  displayName: string;
  kind: string;
  submittedBy: string;
  spritesheetUrl: string;
  petJsonUrl: string;
}

type CatalogSource = 'live' | 'cache' | 'presets';

const PETDEX_MANIFEST_URL = 'https://assets.petdex.dev/manifests/petdex-v1.json';
const PETDEX_MANIFEST_CACHE_KEY = 'petdex_manifest_cache';
const MANIFEST_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

interface ManifestCache {
  cachedAt: number;
  pets: Pet[];
}

function isCacheFresh(cachedAt: number) {
  return Date.now() - cachedAt < MANIFEST_CACHE_TTL_MS;
}

function parseManifestPets(data: unknown): Pet[] {
  if (!data || typeof data !== 'object' || !Array.isArray((data as { pets?: unknown }).pets)) {
    throw new Error('Malformed manifest response');
  }

  return (data as { pets: Array<Record<string, unknown>> }).pets
    .filter((p) => typeof p.slug === 'string' && typeof p.spritesheetUrl === 'string')
    .map((p) => {
      const spritesheetUrl = httpsUrl(p.spritesheetUrl as string);
      if (!spritesheetUrl) return null;
      const petJsonUrl = typeof p.petJsonUrl === 'string' ? httpsUrl(p.petJsonUrl) : null;
      return {
        slug: p.slug as string,
        displayName: (typeof p.displayName === 'string' ? p.displayName : p.slug) as string,
        kind: (typeof p.kind === 'string' ? p.kind : 'unknown') as string,
        submittedBy: (typeof p.submittedBy === 'string' ? p.submittedBy : 'Anonymous') as string,
        spritesheetUrl,
        petJsonUrl: (petJsonUrl ?? '') as string,
      };
    })
    .filter((p): p is Pet & { petJsonUrl: string } => p !== null);
}

function readManifestCache(): ManifestCache | null {
  try {
    const raw = localStorage.getItem(PETDEX_MANIFEST_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ManifestCache;
    if (!Array.isArray(parsed.pets) || parsed.pets.length === 0) return null;
    if (!isCacheFresh(parsed.cachedAt)) {
      localStorage.removeItem(PETDEX_MANIFEST_CACHE_KEY);
      return null;
    }
    return parsed;
  } catch {
    console.warn('No se pudo leer la caché de Petdex.');
    return null;
  }
}

function formatCacheAge(cachedAt: number): string {
  const mins = Math.floor((Date.now() - cachedAt) / 60000);
  if (mins < 1) return 'hace menos de 1 min';
  if (mins < 60) return `hace ${mins} min`;
  return `hace ${Math.floor(mins / 60)} h`;
}

function writeManifestCache(pets: Pet[]) {
  try {
    const payload: ManifestCache = { cachedAt: Date.now(), pets };
    localStorage.setItem(PETDEX_MANIFEST_CACHE_KEY, JSON.stringify(payload));
  } catch {
    console.warn('No se pudo guardar la caché de Petdex.');
  }
}

const PRESET_PETS: Pet[] = [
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
    slug: 'glitchcat',
    displayName: 'Glitchcat',
    kind: 'creature',
    submittedBy: 'wangm23456',
    spritesheetUrl: 'https://assets.petdex.dev/pets/glitchcat-8cee301bb3ca/sprite.webp',
    petJsonUrl: 'https://assets.petdex.dev/pets/glitchcat-8cee301bb3ca/petjson.json'
  },
  {
    slug: 'wukong-5',
    displayName: 'Wukong',
    kind: 'creature',
    submittedBy: 'jackhanyuan',
    spritesheetUrl: 'https://assets.petdex.dev/pets/wukong-a404dde10313/sprite.webp',
    petJsonUrl: 'https://assets.petdex.dev/pets/wukong-a404dde10313/petjson.json'
  },
  {
    slug: 'subaru-2',
    displayName: 'Awa Subaru',
    kind: 'character',
    submittedBy: 'mytristan',
    spritesheetUrl: 'https://assets.petdex.dev/pets/subaru-7362d1fc6153/sprite.webp',
    petJsonUrl: 'https://assets.petdex.dev/pets/subaru-7362d1fc6153/petjson.json'
  }
];

function canObserveGrid(grid: HTMLDivElement | null): grid is HTMLDivElement {
  return grid !== null && typeof ResizeObserver !== 'undefined';
}

function gridPageSize(layout: { cols: number; rows: number } | null) {
  return layout ? layout.cols * layout.rows : DEFAULT_PAGE_SIZE;
}

export default function PetdexView() {
  const [enabled, setEnabled] = useState(() => localStorage.getItem('petdex_enabled') === 'true');
  const [activePet, setActivePet] = useState(() => localStorage.getItem('petdex_active_pet') || 'belayer-cat');
  const [scale, setScale] = useState(() => Number(localStorage.getItem('petdex_scale')) || 1.0);
  const [opacity, setOpacity] = useState(() => Number(localStorage.getItem('petdex_opacity')) || 100);
  const [movement, setMovement] = useState<MascotMovement>(() => (localStorage.getItem('petdex_movement') as MascotMovement) || 'walk');

  const initialCache = readManifestCache();
  const [pets, setPets] = useState<Pet[]>(() => initialCache?.pets ?? []);
  const [loading, setLoading] = useState(() => initialCache === null);
  const [catalogSource, setCatalogSource] = useState<CatalogSource>(() => (initialCache ? 'cache' : 'presets'));
  const [cachedAt, setCachedAt] = useState<number | null>(() => initialCache?.cachedAt ?? null);
  const manifestRequestRef = useRef(0);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedKind, setSelectedKind] = useState('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [gridEl, setGridEl] = useState<HTMLDivElement | null>(null);
  const [gridLayout, setGridLayout] = useState<{ cols: number; rows: number } | null>(null);

  useEffect(() => {
    if (!canObserveGrid(gridEl)) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (!width || !height) return;
      const cols = Math.max(1, Math.floor((width + GRID_GAP) / (CARD_MIN_WIDTH + GRID_GAP)));
      const rows = Math.max(1, Math.floor((height + GRID_GAP) / (CARD_MIN_HEIGHT + GRID_GAP)));
      setGridLayout((prev) => (prev?.cols === cols && prev.rows === rows ? prev : { cols, rows }));
    });
    observer.observe(gridEl);
    return () => observer.disconnect();
  }, [gridEl]);

  const itemsPerPage = gridPageSize(gridLayout);

  const [previewFrame, setPreviewFrame] = useState(0);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    let rafId = 0;
    let lastTime: number | null = null;
    let frameAccum = 0;
    const TICK_MS = 150;

    const loop = (time: number) => {
      if (lastTime !== null) {
        const dt = Math.min(Math.max(time - lastTime, 0), 100);
        frameAccum += dt;
        if (frameAccum >= TICK_MS) {
          frameAccum %= TICK_MS;
          setPreviewFrame((f) => (f + 1) % 8);
        }
      }
      lastTime = time;
      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const saveSetting = (key: string, value: unknown) => {
    localStorage.setItem(key, String(value));
  };

  const handleToggleEnabled = (val: boolean) => {
    setEnabled(val);
    saveSetting('petdex_enabled', val);
    window.dispatchEvent(new Event('petdex-config-changed'));
  };

  const handleSelectPet = (pet: Pet) => {
    setActivePet(pet.slug);
    saveSetting('petdex_active_pet', pet.slug);
    saveSetting('petdex_pet_spritesheet', pet.spritesheetUrl);
    window.dispatchEvent(new Event('petdex-config-changed'));
  };

  const handleChangeScale = (val: number) => {
    setScale(val);
    saveSetting('petdex_scale', val);
    window.dispatchEvent(new Event('petdex-config-changed'));
  };

  const handleChangeOpacity = (val: number) => {
    setOpacity(val);
    saveSetting('petdex_opacity', val);
    window.dispatchEvent(new Event('petdex-config-changed'));
  };

  const handleChangeMovement = (val: MascotMovement) => {
    setMovement(val);
    saveSetting('petdex_movement', val);
    window.dispatchEvent(new Event('petdex-config-changed'));
  };

  const applyCatalog = (nextPets: Pet[], source: CatalogSource) => {
    setPets(nextPets);
    setCatalogSource(source);
  };

  const fetchManifest = async (background = false) => {
    const requestId = ++manifestRequestRef.current;
    if (!background) setLoading(true);
    try {
      const res = await fetch(PETDEX_MANIFEST_URL);
      if (!res.ok) throw new Error(`API error: ${res.status}`);
      const data = await res.json();
      const apiPets = parseManifestPets(data);
      if (apiPets.length === 0) throw new Error('Manifest returned no pets');
      if (requestId !== manifestRequestRef.current) return;

      writeManifestCache(apiPets);
      setCachedAt(Date.now());
      applyCatalog(apiPets, 'live');
    } catch (err) {
      if (requestId !== manifestRequestRef.current) return;
      console.warn('Petdex manifest fetch failed', err);
      reportFrontendError({
        kind: 'app_error',
        view: 'petdex',
        name: err instanceof Error ? err.name : 'FetchError',
        message: errorMessage(err, String(err)),
      });
      const cached = readManifestCache();
      if (cached) {
        setCachedAt(cached.cachedAt);
        applyCatalog(cached.pets, 'cache');
      } else {
        applyCatalog(PRESET_PETS, 'presets');
      }
    } finally {
      if (!background && requestId === manifestRequestRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    fetchManifest(readManifestCache() !== null);
  }, []);

  useEffect(() => {
    if (localStorage.getItem('petdex_pet_spritesheet')) return;
    const pet = pets.find((p) => p.slug === activePet) ?? PRESET_PETS[0];
    saveSetting('petdex_pet_spritesheet', pet.spritesheetUrl);
    window.dispatchEvent(new Event('petdex-config-changed'));
  }, [pets, activePet]);

  const filteredPets = useMemo(() => {
    return pets.filter((pet) => {
      const matchesSearch =
        pet.displayName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        pet.slug.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesKind = selectedKind === 'all' || pet.kind === selectedKind;
      return matchesSearch && matchesKind;
    });
  }, [pets, searchQuery, selectedKind]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, selectedKind]);

  const totalPages = Math.ceil(filteredPets.length / itemsPerPage) || 1;
  const page = Math.min(currentPage, totalPages);
  const paginatedPets = useMemo(() => {
    const startIndex = (page - 1) * itemsPerPage;
    return filteredPets.slice(startIndex, startIndex + itemsPerPage);
  }, [filteredPets, page, itemsPerPage]);

  const kinds = useMemo(() => {
    const allKinds = new Set<string>();
    pets.forEach((p) => {
      if (p.kind) allKinds.add(p.kind);
    });
    return Array.from(allKinds).sort();
  }, [pets]);

  const activePetData = useMemo(
    () => pets.find((p) => p.slug === activePet) ?? PRESET_PETS.find((p) => p.slug === activePet),
    [pets, activePet],
  );

  const pageStart = filteredPets.length === 0 ? 0 : (page - 1) * itemsPerPage + 1;
  const pageEnd = Math.min(filteredPets.length, page * itemsPerPage);

  const catalogStatus = catalogSource === 'live'
    ? { tone: 'ok' as const, title: 'Sincronizado con Petdex', detail: `${pets.length.toLocaleString()} mascotas disponibles en el catálogo.` }
    : catalogSource === 'cache'
    ? { tone: 'warn' as const, title: 'Catálogo en caché', detail: `Mostrando ${pets.length.toLocaleString()} mascotas guardadas localmente${cachedAt ? ` · actualizado ${formatCacheAge(cachedAt)}` : ''}.` }
    : { tone: 'warn' as const, title: 'Modo Offline', detail: 'No se pudo conectar a Petdex. Mostrando mascotas locales por defecto.' };

  const pillClass = (active: boolean) =>
    `shrink-0 rounded-full px-3 py-1 text-xs font-medium capitalize transition-colors ${
      active
        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
    }`;

  return (
    <div className="mx-auto flex h-full min-h-[440px] w-full max-w-[880px] flex-col px-3 pb-6 sm:px-6 text-[var(--text-primary)]">
      <section className="shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-4 py-2.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--bg-elevated)]">
            {activePetData ? (
              <PetSprite url={activePetData.spritesheetUrl} size={36} frame={enabled ? previewFrame : 0} />
            ) : (
              <PawPrint size={16} className="text-[var(--text-muted)]" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold">{activePetData?.displayName ?? 'Mascota'}</div>
            <div className="text-xs text-[var(--text-secondary)]">{enabled ? 'Activa' : 'Inactiva'}</div>
          </div>
          <Toggle id="petdex-enabled" aria-label="Activar mascota" checked={enabled} onChange={handleToggleEnabled} />
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5">
          <InlineSetting label="Escala" value={`${scale}x`}>
            <input
              aria-label="Escala"
              type="range"
              min="0.5"
              max="1.5"
              step="0.25"
              value={scale}
              onChange={(e) => handleChangeScale(Number(e.target.value))}
              className="w-24 accent-[var(--accent-primary)]"
            />
          </InlineSetting>
          <InlineSetting label="Opacidad" value={`${opacity}%`}>
            <input
              aria-label="Opacidad"
              type="range"
              min="30"
              max="100"
              step="10"
              value={opacity}
              onChange={(e) => handleChangeOpacity(Number(e.target.value))}
              className="w-24 accent-[var(--accent-primary)]"
            />
          </InlineSetting>
          <div className="ml-auto inline-flex rounded-full bg-[var(--bg-base)] p-0.5">
            {(['static', 'walk'] as const).map((mode) => (
              <Button variant="none" size="none"
                key={mode}
                aria-pressed={movement === mode}
                onClick={() => handleChangeMovement(mode)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  movement === mode
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {mode === 'static' ? 'Fijo' : 'Caminar'}
              </Button>
            ))}
          </div>
        </div>
      </section>

      <div className="mt-4 flex shrink-0 items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            placeholder="Buscar mascota..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="h-8 w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-9 pr-3 text-sm outline-none focus:border-[var(--accent-primary)]"
          />
        </div>
        <WithHoverTooltip label={catalogStatus.detail} placement="bottom">
          <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-[var(--text-secondary)]">
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${catalogStatus.tone === 'ok' ? 'bg-[var(--accent-green)]' : 'bg-[var(--accent-yellow)]'}`}
            />
            {catalogStatus.title}
          </span>
        </WithHoverTooltip>
        <p className="sr-only">{catalogStatus.detail}</p>
        <WithHoverTooltip label="Recargar catálogo" placement="bottom">
          <Button variant="none" size="none"
            onClick={() => fetchManifest()}
            aria-label="Recargar catálogo"
            disabled={loading}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </Button>
        </WithHoverTooltip>
      </div>

      {kinds.length > 0 && (
        <div className="mt-2 flex shrink-0 items-center gap-1 overflow-x-auto">
          <Button variant="none" size="none" onClick={() => setSelectedKind('all')} className={pillClass(selectedKind === 'all')}>
            Todos {!loading && <span className="ml-0.5 text-[var(--text-muted)]">{pets.length.toLocaleString()}</span>}
          </Button>
          {kinds.map((k) => (
            <Button variant="none" size="none" key={k} onClick={() => setSelectedKind(k)} className={pillClass(selectedKind === k)}>
              {k}
            </Button>
          ))}
        </div>
      )}

      <div ref={setGridEl} className="mt-3 min-h-0 flex-1 overflow-hidden">
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-[var(--text-muted)]">
            <RefreshCw size={14} className="animate-spin" />
            Cargando catálogo de Petdex...
          </div>
        ) : filteredPets.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-subtle)] text-center">
            <p className="text-sm font-medium text-[var(--text-secondary)]">No se encontraron mascotas</p>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">Prueba con otra palabra clave o categoría</p>
          </div>
        ) : (
          <div
            className="grid h-full grid-cols-6"
            style={{
              gap: GRID_GAP,
              ...(gridLayout && {
                gridTemplateColumns: `repeat(${gridLayout.cols}, minmax(0, 1fr))`,
                gridTemplateRows: `repeat(${gridLayout.rows}, minmax(0, 1fr))`,
              }),
            }}
          >
            {paginatedPets.map((pet) => {
              const isSelected = activePet === pet.slug;
              return (
                <Button variant="none" size="none"
                  key={pet.slug}
                  onClick={() => handleSelectPet(pet)}
                  title={`${pet.displayName} · ${pet.kind}`}
                  aria-pressed={isSelected}
                  className={`relative flex min-h-0 flex-col items-center justify-center rounded-xl border px-2 transition-colors duration-150 ease-[var(--ease-out)] ${
                    isSelected
                      ? 'border-[var(--accent-primary)] bg-[var(--bg-elevated)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)]'
                  }`}
                >
                  {isSelected && (
                    <span className="absolute right-1.5 top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent-primary)] text-[var(--text-on-accent)]">
                      <Check size={11} strokeWidth={2.5} />
                    </span>
                  )}
                  <PetSprite url={pet.spritesheetUrl} size={48} frame={previewFrame} />
                  <span className="mt-1.5 w-full truncate text-center text-xs font-medium text-[var(--text-primary)]">
                    {pet.displayName}
                  </span>
                  <span className="w-full truncate text-center text-2xs text-[var(--text-muted)]">
                    {pet.submittedBy}
                  </span>
                </Button>
              );
            })}
          </div>
        )}
      </div>

      {!loading && filteredPets.length > 0 && (
        <div className="mt-3 flex h-7 shrink-0 items-center justify-between text-xs text-[var(--text-muted)]">
          <span>{pageStart}–{pageEnd} de {filteredPets.length.toLocaleString()}</span>
          {totalPages > 1 && (
            <div className="flex items-center gap-1">
              <Button variant="none" size="none"
                aria-label="Página anterior"
                onClick={() => setCurrentPage(Math.max(1, page - 1))}
                disabled={page === 1}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] disabled:opacity-30"
              >
                <ChevronLeft size={14} />
              </Button>
              <span className="min-w-[40px] text-center tabular-nums">{page}/{totalPages}</span>
              <Button variant="none" size="none"
                aria-label="Página siguiente"
                onClick={() => setCurrentPage(Math.min(totalPages, page + 1))}
                disabled={page === totalPages}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] disabled:opacity-30"
              >
                <ChevronRight size={14} />
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const DEFAULT_PAGE_SIZE = 36;
const CARD_MIN_WIDTH = 104;
const CARD_MIN_HEIGHT = 108;
const GRID_GAP = 8;
const FRAME_WIDTH = 192;
const FRAME_HEIGHT = 208;

function PetSprite({ url, size, frame }: { url: string; size: number; frame: number }) {
  const scale = size / FRAME_HEIGHT;
  return (
    <div className="relative shrink-0 overflow-hidden" style={{ width: size, height: size }}>
      <div
        style={{
          width: `${FRAME_WIDTH}px`,
          height: `${FRAME_HEIGHT}px`,
          backgroundImage: `url(${url})`,
          backgroundPosition: `-${frame * FRAME_WIDTH}px 0px`,
          transform: `scale(${scale})`,
          transformOrigin: 'top left',
          imageRendering: 'pixelated',
          left: (size - FRAME_WIDTH * scale) / 2,
        }}
        className="absolute top-0"
      />
    </div>
  );
}

function InlineSetting({ label, value, children }: { label: string; value: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="text-xs font-medium text-[var(--text-secondary)]">{label}</span>
      {children}
      <span className="w-9 text-xs tabular-nums text-[var(--text-muted)]">{value}</span>
    </div>
  );
}
