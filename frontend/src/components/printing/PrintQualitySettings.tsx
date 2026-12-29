import { useEffect, useState } from 'react';
import { api } from '../../api';
import type { PrintMode, PrintOrientation, PrintQuality } from '../../api/toolsApi';
import { errorMessage } from '../../utils/errors';
import ThemedSelect from '../ui/ThemedSelect';

const automatic = { value: '', label: 'Predeterminada', default: true };

export function usePrintQuality(printer: string, orientation: PrintOrientation, mode?: PrintMode) {
  const [choice, setChoice] = useState({ printer: '', value: '' });
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    printer: string;
    orientation: PrintOrientation;
    mode: PrintMode;
    options: PrintQuality[];
    error?: string;
  }>();

  useEffect(() => {
    if (!mode || !printer) return;
    let active = true;
    const key = { printer, orientation, mode };
    void api
      .agentPrintersList({ printer_name: printer, orientation, quality_for: mode })
      .then(({ qualities }) => {
        if (!active) return;
        if (!qualities) throw new Error('Windows no informó las calidades de impresión.');
        const options = qualities.some((q) => q.default) ? qualities : [automatic, ...qualities];
        setResult({ ...key, options });
      })
      .catch((err) => {
        if (active)
          setResult({ ...key, options: [], error: errorMessage(err, 'No se pudo consultar la calidad de impresión.') });
      });
    return () => {
      active = false;
    };
  }, [printer, orientation, mode, attempt]);

  const current =
    result?.printer === printer && result.orientation === orientation && result.mode === mode ? result : undefined;
  const options = current?.options ?? [];
  const selected =
    options.find((q) => choice.printer === printer && q.value === choice.value) ?? options.find((q) => q.default);
  return {
    selected,
    options,
    loading: !!mode && !current,
    error: current?.error ?? '',
    change: (value: string) => setChoice({ printer, value }),
    retry: () => {
      setResult(undefined);
      setAttempt((n) => n + 1);
    },
  };
}

export default function PrintQualitySettings({
  quality,
  disabled,
}: {
  quality: ReturnType<typeof usePrintQuality>;
  disabled: boolean;
}) {
  return (
    <div className="print-field">
      <p>Calidad de impresión</p>
      {quality.options.length === 1 ? (
        <span className="print-select flex items-center px-3" aria-live="polite">
          {quality.selected?.label}
        </span>
      ) : (
        <ThemedSelect
          aria-label="Calidad de impresión"
          triggerClassName="print-select"
          placeholder={quality.loading ? 'Consultando…' : 'No disponible'}
          value={quality.selected?.value ?? ''}
          onChange={quality.change}
          disabled={disabled || !quality.selected}
          options={quality.options}
        />
      )}
    </div>
  );
}
