import { Disc3, Headphones, Library, Music, Radio, StickyNote, type LucideIcon } from 'lucide-react';
import Toggle from '../ui/Toggle';
import { setPluginEnabled, usePluginEnabled, type PluginId } from '../../plugins';

interface NativePluginDef {
  id: PluginId;
  name: string;
  description: string;
  icon: LucideIcon;
  group: 'tools' | 'music';
}

const NATIVE_PLUGINS: NativePluginDef[] = [
  {
    id: 'sticky-notes',
    name: 'Sticky Notes',
    description: 'Notas adhesivas flotantes dentro de la ventana.',
    icon: StickyNote,
    group: 'tools',
  },
  {
    id: 'radio-live',
    name: 'Radio Live',
    description: 'Emisoras en vivo.',
    icon: Radio,
    group: 'music',
  },
  {
    id: 'spotify',
    name: 'Spotify',
    description: 'Controla tu reproducción de Spotify.',
    icon: Music,
    group: 'music',
  },
  {
    id: 'audius',
    name: 'Audius',
    description: 'Música gratis y sin suscripción.',
    icon: Headphones,
    group: 'music',
  },
  {
    id: 'jamendo',
    name: 'Jamendo',
    description: 'Música Creative Commons.',
    icon: Disc3,
    group: 'music',
  },
  {
    id: 'archive',
    name: 'Archive',
    description: 'Conciertos y netlabels de Internet Archive.',
    icon: Library,
    group: 'music',
  },
];

const GROUPS = [
  { id: 'tools', label: 'Herramientas' },
  { id: 'music', label: 'Música en la barra de título' },
] as const;

const SHORTCUTS: Partial<Record<PluginId, Array<[string, string]>>> = {
  'sticky-notes': [['Ctrl+Shift+N', 'nueva nota'], ['Ctrl+Alt+S', 'recoger todas']],
};

function PluginShortcuts({ shortcuts }: { shortcuts?: Array<[string, string]> }) {
  if (!shortcuts) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--text-muted)]">
      {shortcuts.map(([keys, action]) => (
        <span key={keys}>
          <kbd className="rounded border border-[var(--border-subtle)] px-1 py-px font-mono text-2xs text-[var(--text-secondary)]">{keys}</kbd>{' '}
          {action}
        </span>
      ))}
    </div>
  );
}

function PluginRow({ plugin }: { plugin: NativePluginDef }) {
  const enabled = usePluginEnabled(plugin.id);
  const Icon = plugin.icon;
  const shortcuts = SHORTCUTS[plugin.id];
  return (
    <div className="flex items-center gap-3 px-4 py-3" data-testid={`plugin-row-${plugin.id}`}>
      <Icon size={18} strokeWidth={1.8} className="shrink-0 text-[var(--text-secondary)]" />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-[var(--text-primary)]">{plugin.name}</div>
        <div className="truncate text-xs text-[var(--text-muted)]">{plugin.description}</div>
        <PluginShortcuts shortcuts={shortcuts} />
      </div>
      <Toggle
        checked={enabled}
        onChange={(next) => setPluginEnabled(plugin.id, next)}
        aria-label={`${enabled ? 'Desactivar' : 'Activar'} ${plugin.name}`}
      />
    </div>
  );
}

export default function PluginsView() {
  return (
    <div className="mx-auto flex w-full max-w-[880px] flex-col gap-5 px-3 pb-6 sm:px-6">
      {GROUPS.map((group) => (
        <section key={group.id} aria-label={group.label}>
          <h3 className="mb-2 text-sm font-medium text-[var(--text-secondary)]">{group.label}</h3>
          <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            {NATIVE_PLUGINS.filter((plugin) => plugin.group === group.id).map((plugin) => (
              <PluginRow key={plugin.id} plugin={plugin} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
