import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight } from 'lucide-react';
import { agentApi } from '../../api/agentApi';
import { computeTooltipPosition } from '../ui/HoverTooltip';

type Preview = Awaited<ReturnType<typeof agentApi.agentLinkPreview>>;
const previews = new Map<string, { expires: number; result: Promise<Preview> }>();

function loadPreview(href: string) {
  const url = href.split('#')[0];
  const cached = previews.get(url);
  if (cached && cached.expires > Date.now()) return cached.result;
  const result = agentApi.agentLinkPreview(url);
  previews.set(url, { result, expires: Date.now() + 300_000 });
  if (previews.size > 12) previews.delete(previews.keys().next().value!);
  result.catch(() => previews.delete(url));
  return result;
}

type Props = {
  id: string;
  anchor: HTMLAnchorElement;
  href: string;
  label: string;
  icon: ReactNode;
  leaving: boolean;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onClick: () => void;
};

export default function LinkPreview({ id, anchor, href, label, icon, leaving, ...events }: Props) {
  const card = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLAnchorElement>(null);
  const cover = useRef<HTMLImageElement>(null);
  const [preview, setPreview] = useState<Preview | null>();
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => {
    let active = true;
    loadPreview(href).then(
      (data) => {
        if (active) setPreview(data);
      },
      () => {
        if (active) setPreview(null);
      },
    );
    return () => {
      active = false;
    };
  }, [href]);

  useLayoutEffect(() => {
    const el = card.current;
    if (!el || !content.current) return;
    const rect = anchor.getBoundingClientRect();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const below = viewport.height - rect.bottom;
    const side = rect.top < 310 && below > rect.top ? 'bottom' : 'top';
    el.style.setProperty('--preview-offset', side === 'top' ? '4px' : '-4px');
    const space = (side === 'top' ? rect.top : below) - 16;
    const border = el.offsetHeight - el.clientHeight;
    if (cover.current) {
      const textHeight = content.current.offsetHeight + border - cover.current.offsetHeight;
      cover.current.style.maxHeight = Math.max(0, space - textHeight) + 'px';
    }
    const height = content.current.offsetHeight + border;
    const { top, left, placement, caretOffset } = computeTooltipPosition(
      rect,
      { width: el.offsetWidth, height },
      side,
      viewport,
    );
    const above = placement === 'top';
    content.current.style.bottom = above ? '0' : '';
    content.current.style.top = above ? '' : '0';
    el.style.transformOrigin = caretOffset + 'px ' + (above ? 'bottom' : 'top');
    el.style.height = height + 'px';
    el.style.bottom = above ? viewport.height - top - height + 'px' : '';
    el.style.top = above ? '' : top + 'px';
    el.style.left = left + 'px';
  }, [anchor, preview, imageFailed]);

  const url = new URL(href);
  const destination = url.host.replace(/^www\./, '') + url.pathname.replace(/\/$/, '');
  const loading = preview === undefined;
  return createPortal(
    <div
      ref={card}
      id={id}
      role="tooltip"
      aria-busy={loading}
      data-leaving={leaving || undefined}
      {...events}
      className="agent-link-preview fixed z-tooltip w-[300px] max-w-[calc(100vw-16px)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-sm leading-normal tracking-tight text-[var(--text-primary)] shadow-md"
    >
      <a
        ref={content}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        tabIndex={-1}
        className="absolute inset-x-0"
        onMouseDown={(event) => event.preventDefault()}
      >
        {preview?.image && !imageFailed && (
          <img
            ref={cover}
            alt=""
            src={preview.image}
            onError={() => setImageFailed(true)}
            className="motion-safe:animate-fade-in h-[150px] w-full object-cover"
          />
        )}
        <div className="px-3 pb-2.5 pt-3">
          <div className="line-clamp-2 font-medium [overflow-wrap:anywhere]">{preview?.title || label}</div>
          <div className="line-clamp-3 text-[var(--text-secondary)] [overflow-wrap:anywhere]">
            {loading ? 'Cargando vista previa…' : preview?.description || (!preview && 'Vista previa no disponible')}
          </div>
          <div className="mt-2 flex items-center gap-1.5 text-[var(--text-secondary)]">
            {icon}
            <span dir="ltr" className="min-w-0 flex-1 truncate">
              {destination}
            </span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </div>
        </div>
      </a>
    </div>,
    document.body,
  );
}
