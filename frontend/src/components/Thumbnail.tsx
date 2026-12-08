import { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import { getCachedLocalThumbnail, getLocalThumbnail } from '../utils/localThumb';
import { stageFileForIpc } from '../utils/stageFile';
import { getElectronFilePath } from '../utils/pdfAssets';

type ThumbnailViewState =
  | { kind: 'out_of_view' }
  | { kind: 'fetching' }
  | { kind: 'ready'; displaySrc: string; imageLoaded: boolean; extremeAspect?: boolean }
  | { kind: 'error' };

interface ThumbnailProps {
  path: string;
  fileToken?: string;
  file?: File;
  size?: number;
  variant?: 'compact' | 'card';
}

function isExtremeAspect(width: number, height: number): boolean {
  if (height <= 0) return false;
  const ratio = width / height;
  return ratio > 2 || ratio < 0.5;
}

export default function Thumbnail({ path, fileToken, file, size = 48, variant = 'compact' }: ThumbnailProps) {
  const [inView, setInView] = useState(false);
  const [state, setState] = useState<ThumbnailViewState>({ kind: 'out_of_view' });
  const isCard = variant === 'card';
  const containerRef = useRef<HTMLDivElement>(null);

  const filename = useMemo(() => path.split(/[\\/]/).pop() || path, [path]);
  const ext = useMemo(() => filename.split('.').pop()?.toUpperCase() ?? '', [filename]);

  const handleLoad = useCallback((event: React.SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    const extremeAspect = isExtremeAspect(naturalWidth, naturalHeight);
    setState((prev) => (prev.kind === 'ready' ? { ...prev, imageLoaded: true, extremeAspect } : prev));
  }, []);

  const handleError = useCallback(() => {
    setState({ kind: 'error' });
  }, []);

  useEffect(() => {
    if (!containerRef.current || inView) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [inView]);

  useEffect(() => {
    if (!inView) return;
    let cancelled = false;
    setState({ kind: 'fetching' });

    const loadThumbnail = async (): Promise<string | null> => {
      if (fileToken?.startsWith('antares-read_')) return getLocalThumbnail(fileToken, 256);
      if (file) {
        const filePath = getElectronFilePath(file);
        if (filePath) return getLocalThumbnail(filePath, 256);
        const cached = getCachedLocalThumbnail(file, 256);
        if (cached) return cached;
        const staged = await stageFileForIpc(file);
        return staged ? getLocalThumbnail(staged, 256, file) : null;
      }
      return null;
    };

    loadThumbnail().then((thumb) => {
      if (cancelled) return;
      if (thumb) {
        setState({ kind: 'ready', displaySrc: thumb, imageLoaded: false });
      } else {
        setState({ kind: 'error' });
      }
    }).catch(() => {
      if (!cancelled) setState({ kind: 'error' });
    });

    return () => {
      cancelled = true;
    };
  }, [file, fileToken, inView, path]);

  const isImageLoading =
    state.kind === 'out_of_view' ||
    state.kind === 'fetching' ||
    (state.kind === 'ready' && !state.imageLoaded);

  return (
    <div
      ref={containerRef}
      className={`relative shrink-0 group overflow-hidden bg-dark-input ${
        isCard
          ? 'w-full h-full rounded-lg border border-[var(--border-subtle)]'
          : 'rounded-lg'
      }`}
      style={isCard ? undefined : { width: size, height: size }}
    >
      {isImageLoading && (
        <div className="loading-reveal absolute inset-0">
          <div className="h-full w-full animate-pulse bg-dark-elevated">
            <div className="h-full w-full bg-gradient-to-r from-transparent via-[color:color-mix(in_srgb,var(--text-primary)_5%,transparent)] to-transparent animate-shimmer" />
          </div>
        </div>
      )}

      {state.kind === 'ready' ? (
        <img
          src={state.displaySrc}
          alt=""
          loading="lazy"
          data-extreme-aspect={state.extremeAspect}
          className={`h-full w-full object-cover data-[extreme-aspect=true]:object-contain transition-[opacity,transform] duration-200 ease-[var(--ease-out)] group-hover:scale-105 ${
            isCard ? 'rounded-lg' : 'rounded-lg border border-bdr-subtle shadow-sm'
          } ${state.imageLoaded ? 'opacity-100' : 'opacity-0'}`}
          onLoad={handleLoad}
          onError={handleError}
        />
      ) : state.kind === 'error' ? (
        <div className="h-full w-full flex items-center justify-center bg-dark-elevated">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-txt-muted">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <polyline points="21 15 16 10 5 21" />
          </svg>
        </div>
      ) : null}

      <div className="absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-[color:color-mix(in_srgb,var(--bg-base)_70%,transparent)] to-transparent opacity-80" />
      <span
        className={`absolute text-[var(--text-primary)] font-semibold shadow-sm border border-[color:color-mix(in_srgb,var(--text-primary)_10%,transparent)] backdrop-blur-sm ${
          isCard
            ? 'bottom-2 right-2 rounded-md px-2 py-1 text-2xs'
            : '-bottom-0.5 -right-0.5 rounded-full px-1.5 py-0.5 text-2xs'
        }`}
        style={{ backgroundColor: 'color-mix(in srgb, var(--bg-base) 70%, transparent)' }}
      >
        {ext}
      </span>
    </div>
  );
}
