import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../../i18n';
import { History, Palette, X, Users, PawPrint, Puzzle, Cpu, type LucideIcon } from 'lucide-react';
import { WithHoverTooltip } from '@/components/ui/HoverTooltip';
import { CONFIG_SECTION_DEFINITIONS, type ConfigSectionId } from '../../navigation';
import { useAuth } from '../../auth/AuthContext';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import Button from '@/components/ui/Button';

const AppearanceView = React.lazy(() => import('./AppearanceView'));
const HistoryView = React.lazy(() => import('../history/HistoryView'));
const PanelView = React.lazy(() => import('./PanelView'));
const PetdexView = React.lazy(() => import('./PetdexView'));
const PluginsView = React.lazy(() => import('./PluginsView'));
const ProvidersView = React.lazy(() => import('../connections/ProvidersView'));

const sectionFallback = (
  <div className="flex h-full items-center justify-center text-sm text-[var(--text-muted)]">
    Cargando...
  </div>
);

interface SettingsModalProps {
  isOpen: boolean;
  animateEntry?: boolean;
  section: ConfigSectionId;
  onSectionChange: (section: ConfigSectionId) => void;
  onClose: () => void;
}

const SECTION_ICONS: Record<ConfigSectionId, LucideIcon> = {
  appearance: Palette,
  history: History,
  panel: Users,
  petdex: PawPrint,
  plugins: Puzzle,
  providers: Cpu,
};

const SECTION_LABEL_KEYS: Record<ConfigSectionId, string> = {
  appearance: 'tab.appearance',
  history: 'tab.history',
  panel: 'tab.panel',
  petdex: 'tab.petdex',
  plugins: 'tab.plugins',
  providers: 'tab.providers',
};

const SECTION_HINTS: Record<ConfigSectionId, string> = {
  appearance: 'Personaliza el aspecto de la aplicación',
  history: 'Revisa las ejecuciones anteriores',
  panel: 'Gestiona usuarios y permisos',
  petdex: 'Colecciona y activa mascotas animadas',
  plugins: 'Activa y desactiva plugins',
  providers: 'Configura claves y modelos de IA',
};

const SECTION_OVERFLOW: Record<ConfigSectionId, string> = {
  appearance: 'h-full overflow-y-auto',
  history: 'h-full overflow-hidden',
  panel: 'h-full overflow-y-auto',
  petdex: 'h-full overflow-y-auto',
  plugins: 'h-full overflow-y-auto',
  providers: 'h-full overflow-hidden',
};

const SECTION_VIEWS: Record<ConfigSectionId, React.LazyExoticComponent<React.ComponentType>> = {
  appearance: AppearanceView,
  history: HistoryView,
  panel: PanelView,
  petdex: PetdexView,
  plugins: PluginsView,
  providers: ProvidersView,
};

const EXIT_MS = 140;

function useSettingsModalPresence(isOpen: boolean, animate: boolean) {
  const [mounted, setMounted] = useState(isOpen);
  const [prevOpen, setPrevOpen] = useState(isOpen);
  if (prevOpen !== isOpen) {
    setPrevOpen(isOpen);
    setMounted(isOpen || animate);
  }
  const closing = mounted && !isOpen;
  useEffect(() => {
    if (!closing) return;
    const id = window.setTimeout(() => setMounted(false), EXIT_MS);
    return () => window.clearTimeout(id);
  }, [closing]);
  return {
    mounted,
    closingAttr: closing ? 'true' : undefined,
    inert: closing || undefined,
    overlayAnimation: animate ? ' animate-fade-in' : '',
    panelAnimation: animate ? ' animate-scale-in' : '',
  };
}

export default function SettingsModal({ isOpen, animateEntry, section, onSectionChange, onClose }: SettingsModalProps) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const overlayRef = useRef<HTMLDivElement>(null);
  const { mounted, closingAttr, inert, overlayAnimation, panelAnimation } = useSettingsModalPresence(
    isOpen,
    animateEntry !== false,
  );

  useFocusTrap(overlayRef, isOpen);

  const visibleSectionDefs = useMemo(
    () => CONFIG_SECTION_DEFINITIONS.filter((def) => def.id !== 'panel' || user?.isAdmin),
    [user?.isAdmin],
  );

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const target = e.target as HTMLElement | null;
        if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
        const ids = visibleSectionDefs.map((s) => s.id);
        const currentIndex = Math.max(0, ids.indexOf(section));
        const nextIndex = e.key === 'ArrowDown'
          ? (currentIndex + 1) % ids.length
          : (currentIndex - 1 + ids.length) % ids.length;
        e.preventDefault();
        onSectionChange(ids[nextIndex]);
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [isOpen, onClose, section, onSectionChange, visibleSectionDefs]);

  const sections = useMemo(
    () => visibleSectionDefs.map((def) => ({
      ...def,
      label: t(SECTION_LABEL_KEYS[def.id]),
      icon: SECTION_ICONS[def.id],
    })),
    [t, visibleSectionDefs],
  );

  useEffect(() => {
    if (!isOpen) return;
    if (section === 'panel' && !user?.isAdmin) {
      onSectionChange('appearance');
    }
  }, [isOpen, section, user?.isAdmin, onSectionChange]);

  const handleOverlayClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === overlayRef.current) onClose();
  };

  if (!mounted) return null;

  const SectionView = SECTION_VIEWS[section];

  return (
    <div
      ref={overlayRef}
      data-testid="settings-modal-overlay"
      data-closing={closingAttr}
      aria-hidden={inert}
      inert={inert}
      className={`app-dialog-overlay fixed inset-0 z-modal-raised flex items-center justify-center p-3 sm:p-6${overlayAnimation}`}
      style={{ backgroundColor: 'color-mix(in srgb, var(--bg-base) 85%, transparent)' }}
      onClick={handleOverlayClick}
    >
      <div
        data-testid="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Configuración"
        tabIndex={-1}
        className={`app-dialog-panel relative flex h-full w-full max-w-[1380px] max-h-[900px] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-base)]${panelAnimation}`}
      >
        <aside
          data-testid="settings-modal-sidebar"
          aria-label="Secciones de configuración"
          className="flex w-[230px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]"
        >
          <div className="flex h-14 shrink-0 items-center border-b border-[var(--border-subtle)] px-4">
            <div className="text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)]">Configuración</div>
          </div>

          <nav className="flex flex-col gap-1 p-2" aria-label="Secciones">
            {sections.map((def) => {
              const Icon = def.icon;
              const isActive = section === def.id;
              return (
                <Button variant="none" size="none"
                  key={def.id}
                  onClick={() => onSectionChange(def.id)}
                  aria-current={isActive ? 'page' : undefined}
                  data-testid={`settings-section-${def.id}`}
                  className={`group flex items-center gap-3 rounded-lg px-3 py-2.5 text-left text-base font-medium transition-colors duration-150 ease-[var(--ease-out)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] ${
                    isActive
                      ? 'bg-[var(--accent-primary-glow)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors duration-150 ease-[var(--ease-out)] ${
                      isActive
                        ? 'bg-[var(--accent-primary)] text-[var(--text-on-accent)]'
                        : 'bg-[var(--bg-elevated)] text-[var(--text-muted)] group-hover:text-[var(--text-secondary)]'
                    }`}
                  >
                    <Icon size={15} strokeWidth={1.8} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{def.label}</span>
                  {isActive && (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-primary)]" aria-hidden="true" />
                  )}
                </Button>
              );
            })}
          </nav>

          <div className="mt-auto flex h-8 shrink-0 items-center border-t border-[var(--border-subtle)] px-4 text-2xs leading-none text-[var(--text-muted)]">
            <span className="font-mono">Esc</span> para cerrar
          </div>
        </aside>

        <div className="relative flex min-w-0 flex-1 flex-col bg-[var(--bg-base)]">
          <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6">
            <div className="flex min-w-0 items-center gap-3">
              <h2 className="truncate text-md font-semibold text-[var(--text-primary)]">
                {t(SECTION_LABEL_KEYS[section])}
              </h2>
              <span className="hidden text-xs font-medium text-[var(--text-muted)] sm:inline">
                {SECTION_HINTS[section]}
              </span>
            </div>
            <WithHoverTooltip label="Cerrar (Esc)" placement="bottom">
              <Button variant="none" size="none"
                onClick={onClose}
                aria-label="Cerrar configuración"
                data-testid="settings-modal-close"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors duration-150 ease-[var(--ease-out)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              >
                <X size={16} />
              </Button>
            </WithHoverTooltip>
          </header>

          <div className="relative min-h-0 flex-1 overflow-hidden">
            <div className={SECTION_OVERFLOW[section]}>
              <Suspense fallback={sectionFallback}>
                <SectionView />
              </Suspense>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
