import { lazy } from 'react';
import { Minus, Square, X } from 'lucide-react';
import UpdateButton from './UpdateButton';
import { HoverTooltip } from '@/components/ui/HoverTooltip';
import Button from '@/components/ui/Button';
import { usePluginEnabled } from '../../plugins';
import { cn } from '@/lib/utils';
import AfterFirstPaint from './AfterFirstPaint';

const TitleBarPlugins = lazy(() => import('./TitleBarPlugins'));

const WINDOW_BUTTON = 'app-titlebar-button flex size-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-[color,background-color] duration-150';

function handleWindowAction(action: 'minimizeWindow' | 'maximizeWindow' | 'closeWindow') {
  window.electronAPI?.[action]?.();
}

export default function TitleBar() {
  const radioEnabled = usePluginEnabled('radio-live');
  const spotifyEnabled = usePluginEnabled('spotify');
  const audiusEnabled = usePluginEnabled('audius');
  const jamendoEnabled = usePluginEnabled('jamendo');
  const archiveEnabled = usePluginEnabled('archive');
  const hasTitlebarPlugins = radioEnabled || spotifyEnabled || audiusEnabled || jamendoEnabled || archiveEnabled;
  return (
    <div
      data-testid="app-titlebar"
      data-plugins={hasTitlebarPlugins}
      className="app-titlebar hidden h-auto min-h-8 shrink-0 items-center justify-end overflow-visible bg-[color:color-mix(in_srgb,var(--text-primary)_4%,var(--bg-base))] pr-2 text-[var(--text-secondary)] select-none max-sm:data-[plugins=true]:flex sm:flex sm:h-8"
    >
      <div className="app-titlebar-controls flex min-w-0 flex-wrap items-stretch overflow-visible sm:h-8 sm:flex-nowrap">
        {hasTitlebarPlugins && (
          <AfterFirstPaint fallback={null}>
            <TitleBarPlugins />
          </AfterFirstPaint>
        )}
        <div className="hidden sm:contents"><UpdateButton /></div>
      </div>
      <span className="mx-2 hidden h-4 w-px shrink-0 sm:block bg-[var(--border-subtle)]" aria-hidden />
      <div className="app-titlebar-controls hidden items-center gap-1 sm:flex">
        <div className="relative">
          <Button variant="none" size="none"
            aria-label="Minimizar"
            onClick={() => handleWindowAction('minimizeWindow')}
            className={cn(WINDOW_BUTTON, 'hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]')}
          >
            <Minus size={14} />
          </Button>
          <HoverTooltip label="Minimizar" placement="bottom" />
        </div>
        <div className="relative">
          <Button variant="none" size="none"
            aria-label="Maximizar"
            onClick={() => handleWindowAction('maximizeWindow')}
            className={cn(WINDOW_BUTTON, 'hover:bg-[var(--bg-input)] hover:text-[var(--text-primary)]')}
          >
            <Square size={12} />
          </Button>
          <HoverTooltip label="Maximizar" placement="bottom" />
        </div>
        <div className="relative">
          <Button variant="none" size="none"
            aria-label="Cerrar"
            onClick={() => handleWindowAction('closeWindow')}
            className={cn(WINDOW_BUTTON, 'hover:bg-[var(--danger-fill)] hover:text-[var(--text-on-danger)]')}
          >
            <X size={16} />
          </Button>
          <HoverTooltip label="Cerrar" placement="bottom" />
        </div>
      </div>
    </div>
  );
}
