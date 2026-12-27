import type { LogoSide } from '@/components/canvas/types';
import { PropRow, SectionHeader } from '../shared';
import type { SectionProps } from '../types';
import CanvasSelect from '../../CanvasSelect';

export default function LogoSection({ layer, logoSideConflict, setMeta }: SectionProps) {
  return (
    <div className="canvas-section">
      <SectionHeader title="Logo" />
      <div className="canvas-inspector-stack">
        <PropRow label="Lado">
          <CanvasSelect
            value={layer.meta?.side || 'left'}
            onChange={(val) => setMeta({ side: val as LogoSide })}
            aria-label="Lado del logo"
            options={[
              { value: 'left', label: 'Izquierdo' },
              { value: 'right', label: 'Derecho' },
            ]}
          />
        </PropRow>
        {logoSideConflict && (
          <p className="text-2xs leading-snug" style={{ color: 'var(--cv-text-muted)' }}>
            Otra capa usa este lado; ambas mostrarán el mismo logo.
          </p>
        )}
      </div>
    </div>
  );
}
