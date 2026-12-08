import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, History, Share2 } from 'lucide-react';
import type { DesignCanvasVersion } from '@/api/designApi';

function useDropdown() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  return { open, setOpen, ref };
}

function Dropdown({
  label,
  icon,
  children,
  onOpen,
}: {
  label: string;
  icon: ReactNode;
  children: (close: () => void) => ReactNode;
  onOpen?: () => void;
}) {
  const { open, setOpen, ref } = useDropdown();
  return (
    <div ref={ref} className="ds-dropdown">
      <button
        type="button"
        className="ds-tool"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        {icon}
        {label}
        <ChevronDown className="h-3 w-3" />
      </button>
      {open && (
        <div className="ds-menu" role="menu" aria-label={label}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function ShareMenu({ items }: { items: ReadonlyArray<[string, () => void]> }) {
  return (
    <Dropdown label="Compartir" icon={<Share2 className="h-3.5 w-3.5" />}>
      {(close) => (
        <>
          <span className="ds-menu-label">DESCARGAR</span>
          {items.map(([text, run]) => (
            <button
              key={text}
              type="button"
              role="menuitem"
              onClick={() => {
                close();
                run();
              }}
            >
              {text}
            </button>
          ))}
        </>
      )}
    </Dropdown>
  );
}

interface VersionsMenuProps {
  load: () => Promise<DesignCanvasVersion[]>;
  onRestore: (version: DesignCanvasVersion) => void;
}

export function VersionsMenu({ load, onRestore }: VersionsMenuProps) {
  const [versions, setVersions] = useState<DesignCanvasVersion[] | null>(null);
  return (
    <Dropdown
      label="Versiones"
      icon={<History className="h-3.5 w-3.5" />}
      onOpen={() => {
        setVersions(null);
        void load().then(setVersions, () => setVersions([]));
      }}
    >
      {(close) => (
        <>
          <span className="ds-menu-label">VERSIONES ANTERIORES</span>
          {versions === null && <p className="ds-menu-note">Cargando…</p>}
          {versions?.length === 0 && <p className="ds-menu-note">Todavía no hay versiones guardadas.</p>}
          {versions?.map((version) => (
            <button
              key={version.versionId}
              type="button"
              role="menuitem"
              onClick={() => {
                close();
                onRestore(version);
              }}
            >
              <span>{version.reason ? `Antes de: ${version.reason}` : 'Versión'}</span>
              <span className="ds-menu-meta">
                {new Date(version.updatedAt).toLocaleString('es', {
                  day: 'numeric',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
                {' · '}
                {version.boardCount} artboards
              </span>
            </button>
          ))}
        </>
      )}
    </Dropdown>
  );
}
