import React, { Activity, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../../i18n';
import { History, Palette, X, Users, PawPrint, Puzzle, Cpu, type LucideIcon } from 'lucide-react';
import { WithHoverTooltip } from '@/components/ui/HoverTooltip';
import { CONFIG_SECTION_DEFINITIONS, type ConfigSectionId } from '../../navigation';
import { useAuth } from '../../auth/AuthContext';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import Button from '@/components/ui/Button';
import { largeDialog } from '@/components/ui/Dialog';

const SECTION_LOADERS = {
  appearance: () => import('./AppearanceView'),
  history: () => import('../history/HistoryView'),
  panel: () => import('./PanelView'),
  petdex: () => import('./PetdexView'),
  plugins: () => import('./PluginsView'),
  providers: () => import('../connections/ProvidersView'),
} satisfies Record<ConfigSectionId, () => Promise<{ default: React.ComponentType }>>;

const SECTION_VIEWS: Record<ConfigSectionId, React.LazyExoticComponent<React.ComponentType>> = {
  appearance: React.lazy(SECTION_LOADERS.appearance),
  history: React.lazy(SECTION_LOADERS.history),
  panel: React.lazy(SECTION_LOADERS.panel),
  petdex: React.lazy(SECTION_LOADERS.petdex),
  plugins: React.lazy(SECTION_LOADERS.plugins),
  providers: React.lazy(SECTION_LOADERS.providers),
};

function preloadSections() {
  for (const load of Object.values(SECTION_LOADERS)) void load();
}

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

const SECTION_OVERFLOW: Record<ConfigSectionId, string> = {
  appearance: 'h-full overflow-y-auto',
  history: 'h-full overflow-hidden',
  panel: 'h-full overflow-y-auto',
  petdex: 'h-full overflow-y-auto',
  plugins: 'h-full overflow-y-auto',
  providers: 'h-full overflow-hidden',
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

function useVisitedSections(section: ConfigSectionId) {
  const [visited, setVisited] = useState<ReadonlySet<ConfigSectionId>>(() => new Set([section]));
  if (!visited.has(section)) setVisited(new Set(visited).add(section));
  return visited;
}

function sectionActivity(selected: boolean): 'visible' | 'hidden' {
  return selected ? 'visible' : 'hidden';
}

function settingsReceivesKey(event: KeyboardEvent, dialog: HTMLDivElement | null) {
  if (event.defaultPrevented) return false;
  const target = event.target instanceof Element ? event.target : document.activeElement;
  if (target?.closest('[data-settings-confirmation]')) return false;
  if (target !== document.body && target?.closest('[aria-modal="true"]') !== dialog) return false;
  return event.key === 'Escape' || !target?.closest('input, textarea, select, [contenteditable="true"]');
}

export default function SettingsModal({ isOpen, animateEntry, section, onSectionChange, onClose }: SettingsModalProps) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const { mounted, closingAttr, inert, overlayAnimation, panelAnimation } = useSettingsModalPresence(
    isOpen,
    animateEntry !== false,
  );

  useFocusTrap(dialogRef, isOpen);

  const visited = useVisitedSections(section);

  useEffect(() => {
    if (!isOpen) return;
    const ric = window.requestIdleCallback?.bind(window);
    if (!ric) {
      const id = window.setTimeout(preloadSections, 200);
      return () => window.clearTimeout(id);
    }
    const id = ric(preloadSections, { timeout: 1000 });
    return () => window.cancelIdleCallback(id);
  }, [isOpen]);

  const visibleSectionDefs = useMemo(
    () => CONFIG_SECTION_DEFINITIONS.filter((def) => def.id !== 'panel' || user?.isAdmin),
    [user?.isAdmin],
  );

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (!settingsReceivesKey(e, dialogRef.current)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const ids = visibleSectionDefs.map((s) => s.id);
        const currentIndex = Math.max(0, ids.indexOf(section));
        const nextIndex = e.key === 'ArrowDown'
          ? (currentIndex + 1) % ids.length
          : (currentIndex - 1 + ids.length) % ids.length;
        e.preventDefault();
        onSectionChange(ids[nextIndex]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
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

  return (
    <div
      ref={overlayRef}
      data-testid="settings-modal-overlay"
      data-closing={closingAttr}
      aria-hidden={inert}
      inert={inert}
      className={`app-dialog-overlay fixed inset-0 z-modal-raised flex items-center justify-center ${largeDialog.overlay}${overlayAnimation}`}
      style={{ backgroundColor: 'color-mix(in srgb, var(--bg-base) 85%, transparent)' }}
      onClick={handleOverlayClick}
    >
      <div
        ref={dialogRef}
        data-testid="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Configuración"
        tabIndex={-1}
        className={`app-dialog-panel relative flex ${largeDialog.panel} flex-col overflow-hidden rounded-2xl md:flex-row border border-[var(--border-subtle)] bg-[var(--bg-base)]${panelAnimation}`}
      >
        <aside
          data-testid="settings-modal-sidebar"
          aria-label="Secciones de configuración"
          className="flex shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-base)] p-1.5 md:w-[220px] md:border-r md:border-b-0 md:px-3 md:pb-3 md:pt-4"
        >
          <nav className="grid grid-cols-3 gap-0.5 min-[480px]:grid-cols-6 md:flex md:flex-col" aria-label="Secciones">
            {sections.map((def) => {
              const Icon = def.icon;
              const isActive = section === def.id;
              return (
                <Button variant="none" size="none"
                  key={def.id}
                  onClick={() => onSectionChange(def.id)}
                  aria-current={isActive ? 'page' : undefined}
                  data-testid={`settings-section-${def.id}`}
                  className={`flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 text-center text-xs md:h-9 md:min-h-0 md:flex-row md:justify-start md:gap-2.5 md:px-3 md:text-left md:text-sm font-medium transition-colors duration-150 ease-[var(--ease-out)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] ${
                    isActive
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon size={16} strokeWidth={1.8} className="shrink-0" />
                  <span className="min-w-0 break-words md:flex-1 md:truncate">{def.label}</span>
                </Button>
              );
            })}
          </nav>
        </aside>

        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--bg-base)]">
          <WithHoverTooltip label="Cerrar (Esc)" placement="bottom" className="absolute right-2 top-0 z-10 md:right-5 md:top-[22px]">
            <Button variant="none" size="none"
              onClick={onClose}
              aria-label="Cerrar configuración"
              data-testid="settings-modal-close"
              className="flex h-11 w-11 items-center md:h-8 md:w-8 justify-center rounded-lg text-[var(--text-secondary)] transition-colors duration-150 ease-[var(--ease-out)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            >
              <X size={18} />
            </Button>
          </WithHoverTooltip>

          <header className="shrink-0 px-3 pb-3 pr-14 pt-3 md:px-6 md:pb-4 md:pr-16 md:pt-6">
            <h2 className="truncate text-lg font-semibold leading-relaxed text-[var(--text-primary)]">
              {t(SECTION_LABEL_KEYS[section])}
            </h2>
          </header>

          <div className="relative min-h-0 flex-1 overflow-hidden">
            {sections.filter((def) => visited.has(def.id)).map((def) => {
              const SectionView = SECTION_VIEWS[def.id];
              return (
                <Activity key={def.id} mode={sectionActivity(def.id === section)}>
                  <div className={SECTION_OVERFLOW[def.id]}>
                    <Suspense fallback={null}>
                      <SectionView />
                    </Suspense>
                  </div>
                </Activity>
              );
            })}
          </div>
          <div data-settings-confirmation className="shrink-0" />
        </div>
      </div>
    </div>
  );
}
