import { File, Files } from 'lucide-react';
import type { ReactNode } from 'react';
import type { PrintColor, PrintDuplex } from '../../api/toolsApi';
import { SegmentedControl } from '../ui/SegmentedControl';
import ThemedSelect from '../ui/ThemedSelect';

type Mode = { color: PrintColor; duplex: PrintDuplex };

const colors = [
  {
    value: 'color',
    label: (
      <>
        <span aria-hidden className="print-swatch" />
        Color
      </>
    ),
  },
  {
    value: 'monochrome',
    label: (
      <>
        <span aria-hidden className="print-swatch is-mono" />
        Blanco y negro
      </>
    ),
  },
] as const;
const edges = [
  { value: 'long_edge', label: 'Borde largo' },
  { value: 'short_edge', label: 'Borde corto' },
] as const;

function ModeField<T extends string>({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string;
  options: { value: T; label: ReactNode }[];
  value: T;
  disabled: boolean;
  onChange: (next: T) => void;
}) {
  if (options.length === 1) {
    return (
      <div className="print-row min-h-10">
        <span className="font-medium">{label}</span>
        <span className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">{options[0].label}</span>
      </div>
    );
  }
  return (
    <div className="print-field">
      <p>{label}</p>
      <SegmentedControl
        className="print-options"
        aria-label={label}
        value={value}
        options={options}
        disabled={disabled}
        onChange={onChange}
      />
    </div>
  );
}

export default function PrintModeSettings({
  sides,
  supportedColors,
  color,
  duplex,
  onChange,
  disabled,
}: Mode & {
  sides: readonly PrintDuplex[];
  supportedColors: readonly PrintColor[];
  onChange: (mode: Mode) => void;
  disabled: boolean;
}) {
  if (!sides.length) return null;
  const colorOptions = colors.filter(({ value }) => supportedColors.includes(value));
  const edgeOptions = edges.filter(({ value }) => sides.includes(value));
  const firstEdge = edgeOptions[0]?.value;
  const faceOptions = [];
  if (sides.includes('none'))
    faceOptions.push({
      value: 'one',
      label: (
        <>
          <File size={15} />
          Una cara
        </>
      ),
    });
  if (firstEdge)
    faceOptions.push({
      value: 'both',
      label: (
        <>
          <Files size={15} />
          Doble cara
        </>
      ),
    });
  return (
    <>
      <ModeField
        label="Modo de color"
        options={colorOptions}
        value={color}
        disabled={disabled}
        onChange={(next) => onChange({ color: next, duplex })}
      />
      <div className="print-field">
        <ModeField
          label="Caras por hoja"
          options={faceOptions}
          value={duplex === 'none' ? 'one' : 'both'}
          disabled={disabled}
          onChange={(value) =>
            onChange({ color, duplex: value === 'one' ? 'none' : duplex === 'none' ? firstEdge : duplex })
          }
        />
        {duplex !== 'none' && (
          <div className="print-row">
            <span className="text-xs text-[var(--text-secondary)]">Voltear por</span>
            {edgeOptions.length === 1 ? (
              <span className="text-xs">{edgeOptions[0].label}</span>
            ) : (
              <ThemedSelect
                aria-label="Voltear por"
                value={duplex}
                disabled={disabled}
                triggerClassName="print-select"
                className="max-w-[56%]"
                options={edgeOptions}
                onChange={(value) => {
                  const edge = edgeOptions.find((item) => item.value === value);
                  if (edge) onChange({ color, duplex: edge.value });
                }}
              />
            )}
          </div>
        )}
      </div>
    </>
  );
}
