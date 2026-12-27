import type { DocumentFormat } from '@/utils/deliverRenderedDocument';
import Button from '@/components/ui/Button';
interface Props {
  format: DocumentFormat;
  onFormatChange: (format: DocumentFormat) => void;
}

export default function ExportBar({ format, onFormatChange }: Props) {
  return (
    <div className="flex bg-[var(--bg-surface)] rounded-md border border-[var(--border-subtle)] p-1" role="group" aria-label="Formato de exportación">
      {(['pdf', 'docx'] as const).map((fmt) => (
        <Button variant="none" size="none"
          key={fmt}
          onClick={() => onFormatChange(fmt)}
          aria-pressed={format === fmt}
          className={`flex-1 py-1.5 text-xs font-semibold rounded-sm transition duration-200 ${
            format === fmt
              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-sm'
              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-base)]'
          }`}
        >
          {fmt === 'pdf' ? 'Documento PDF' : 'Documento Word'}
        </Button>
      ))}
    </div>
  );
}