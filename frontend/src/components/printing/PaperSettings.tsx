import { RectangleHorizontal, RectangleVertical } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api';
import type { PrintMargins, PrintMode, PrintOrientation, PrintPaper } from '../../api/toolsApi';
import { errorMessage } from '../../utils/errors';
import Input from '../ui/Input';
import { SegmentedControl } from '../ui/SegmentedControl';
import ThemedSelect from '../ui/ThemedSelect';

const papers: { value: PrintPaper; label: string; width: number; height: number }[] = [
  { value: 'A4', label: 'A4', width: 210, height: 297 },
  { value: 'A3', label: 'A3', width: 297, height: 420 },
  { value: 'A5', label: 'A5', width: 148, height: 210 },
  { value: 'Letter', label: 'Carta', width: 215.9, height: 279.4 },
  { value: 'Legal', label: 'Legal', width: 215.9, height: 355.6 },
  { value: 'Folio', label: 'Folio', width: 215.9, height: 330.2 },
];

const marginOptions = [
  { value: '0', label: 'Mínimos' },
  { value: '5', label: 'Estrechos · 5 mm' },
  { value: '10', label: 'Normales · 10 mm' },
  { value: '20', label: 'Amplios · 20 mm' },
  { value: 'custom', label: 'Personalizados' },
];

const sides = [
  ['top', 'Superior'],
  ['bottom', 'Inferior'],
  ['left', 'Izquierdo'],
  ['right', 'Derecho'],
] as const;

export interface PaperLayout {
  paper: (typeof papers)[number];
  orientation: PrintOrientation;
  preset: string;
  custom: Record<keyof PrintMargins, string>;
}

const defaultLayout: PaperLayout = {
  paper: papers[0],
  orientation: 'portrait',
  preset: '0',
  custom: { top: '10', right: '10', bottom: '10', left: '10' },
};

type Preference = Pick<PrintMode, 'color' | 'duplex'>;

function compatibleOptions(modes: PrintMode[], paper: PrintPaper, preferred: Preference) {
  const matching = modes.filter((mode) => mode.paper_size === paper);
  const selected =
    matching.find((m) => m.color === preferred.color && m.duplex === preferred.duplex) ??
    matching.find((m) => m.color === preferred.color && m.duplex === 'none') ??
    matching.find((m) => m.duplex === 'none') ??
    matching[0];
  return {
    selected,
    sides: matching.filter((m) => m.color === selected?.color).map((m) => m.duplex),
    supportedColors: matching.filter((m) => m.duplex === selected?.duplex).map((m) => m.color),
    available: papers.filter((item) => modes.some((m) => m.paper_size === item.value && m.duplex === selected?.duplex)),
  };
}

export function usePrinterPaper(printer: string) {
  const [layout, setLayout] = useState(defaultLayout);
  const [preferred, setPreferred] = useState<Preference>({ color: 'color', duplex: 'none' });
  const [attempt, setAttempt] = useState(0);
  const { orientation } = layout;
  const query = useMemo(() => ({ printer, orientation }), [printer, orientation]);
  const [result, setResult] = useState<{ query: typeof query; modes: PrintMode[]; error?: string }>();

  useEffect(() => {
    if (!query.printer) return;
    let active = true;
    void api
      .agentPrintersList({ printer_name: query.printer, orientation: query.orientation, include_modes: true })
      .then(({ print_modes: modes }) => {
        if (!active) return;
        if (!modes) throw new Error('No se recibieron las opciones de impresión de Windows.');
        const available = papers.filter((paper) => modes.some((mode) => mode.paper_size === paper.value));
        if (available.length) {
          setLayout((current) => (available.includes(current.paper) ? current : { ...current, paper: available[0] }));
        }
        setResult({ query, modes });
      })
      .catch((err) => {
        if (active)
          setResult({
            query,
            modes: [],
            error: errorMessage(err, 'No se pudieron consultar las opciones de impresión.'),
          });
      });
    return () => {
      active = false;
    };
  }, [query, attempt]);

  const current = result?.query === query ? result : undefined;
  const options = compatibleOptions(current?.modes ?? [], layout.paper.value, preferred);
  return {
    layout,
    setLayout,
    ...options,
    setPreferred,
    loading: !!printer && !current,
    message:
      current && !options.selected
        ? current.error || 'Sin tamaños compatibles. Cambia la impresora o la orientación.'
        : '',
    retry: current?.error
      ? () => {
          setResult(undefined);
          setAttempt((n) => n + 1);
        }
      : undefined,
  };
}

export function paperGeometry({ paper, orientation, preset, custom }: PaperLayout) {
  const { width, height } = orientation === 'portrait' ? paper : { width: paper.height, height: paper.width };
  const mm = (side: keyof PrintMargins) => (preset === 'custom' ? parseFloat(custom[side]) : Number(preset));
  const margins = { top: mm('top'), right: mm('right'), bottom: mm('bottom'), left: mm('left') };
  const valid =
    Object.values(margins).every((v) => v >= 0 && v <= 100) &&
    margins.left + margins.right < width &&
    margins.top + margins.bottom < height;
  return { width, height, margins, valid };
}

export default function PaperSettings({
  layout,
  available,
  loading,
  onChange,
  disabled,
  valid,
}: {
  layout: PaperLayout;
  available: typeof papers;
  loading: boolean;
  onChange: (next: PaperLayout) => void;
  disabled: boolean;
  valid: boolean;
}) {
  return (
    <>
      <div className="print-paper-options">
        <div className="print-field">
          <p>Tamaño de papel</p>
          <ThemedSelect
            aria-label="Tamaño de papel"
            triggerClassName="print-select"
            disabled={disabled || !available.length}
            placeholder={loading ? 'Consultando…' : 'Sin tamaños'}
            value={available.length ? layout.paper.value : ''}
            options={available}
            onChange={(value) => {
              const paper = available.find((item) => item.value === value);
              if (paper) onChange({ ...layout, paper });
            }}
          />
        </div>
        <div className="print-field">
          <p>Márgenes</p>
          <ThemedSelect
            aria-label="Márgenes"
            triggerClassName="print-select"
            disabled={disabled}
            value={layout.preset}
            options={marginOptions}
            onChange={(preset) => onChange({ ...layout, preset })}
          />
        </div>
      </div>
      {layout.preset === 'custom' && (
        <fieldset className="print-field">
          <legend className="mb-1 text-xs text-[var(--text-secondary)]">Márgenes en milímetros</legend>
          <div className="grid grid-cols-4 gap-2">
            {sides.map(([key, label]) => (
              <label key={key} className="grid min-w-0 gap-1 text-xs">
                {label}
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step="any"
                  className="w-full !px-2"
                  disabled={disabled}
                  value={layout.custom[key]}
                  aria-invalid={!valid}
                  onChange={(e) => onChange({ ...layout, custom: { ...layout.custom, [key]: e.target.value } })}
                />
              </label>
            ))}
          </div>
          {!valid && (
            <p role="alert" className="text-xs text-[var(--accent-red)]">
              Indica de 0 a 100 mm por lado y deja espacio para el documento.
            </p>
          )}
        </fieldset>
      )}
      <div className="print-field">
        <p>Orientación</p>
        <SegmentedControl<PrintOrientation>
          className="print-options"
          aria-label="Orientación"
          disabled={disabled}
          value={layout.orientation}
          onChange={(orientation) => onChange({ ...layout, orientation })}
          options={[
            {
              value: 'portrait',
              label: (
                <>
                  <RectangleVertical size={15} />
                  Vertical
                </>
              ),
            },
            {
              value: 'landscape',
              label: (
                <>
                  <RectangleHorizontal size={15} />
                  Horizontal
                </>
              ),
            },
          ]}
        />
      </div>
    </>
  );
}
