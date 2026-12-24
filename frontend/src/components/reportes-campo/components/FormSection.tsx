import { useState, type ReactNode } from 'react';
import { ChevronDown, type LucideIcon } from 'lucide-react';
import Button from '@/components/ui/Button';

interface FormSectionProps {
  title: string;
  icon: LucideIcon;
  count: number;
  total: number;
  reducedMotion: boolean | null;
  children: ReactNode;
}

export default function FormSection({ title, icon: Icon, count, total, reducedMotion, children }: FormSectionProps) {
  const [open, setOpen] = useState(true);
  return (
    <div className="rcampo-section">
      <Button
        variant="none"
        size="none"
        className="rcampo-section-header"
        aria-label={`${title}, ${count} de ${total}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon className="rcampo-section-icon" size={16} aria-hidden="true" />
        <span className="rcampo-section-title">{title}</span>
        <span className="rcampo-section-badge">
          {count}/{total}
        </span>
        <ChevronDown size={14} aria-hidden="true" className="rcampo-section-toggle" data-motion={!reducedMotion} />
      </Button>
      {open && <div className="rcampo-section-body">{children}</div>}
    </div>
  );
}
