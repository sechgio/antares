import { FileSpreadsheet, FolderOpen, Plus, RefreshCw, X } from 'lucide-react';
import Button from '../ui/Button';
import type { Slot } from './inputs';

const sources = [
  { slot: 'template', title: 'Plantilla del informe', icon: FileSpreadsheet, hint: 'Falta la plantilla local' },
  { slot: 'cuadro', title: 'Cuadro de detalle', icon: FileSpreadsheet, hint: 'Excel de resumen o detalle' },
  { slot: 'photos', title: 'Carpeta de fotos', icon: FolderOpen, hint: 'Opcional · Por ID o SGIO' },
] as const;

type Props = {
  labels: Record<Slot, string>;
  photoCount: number;
  photoKey?: 'ID' | 'SGIO';
  manualTemplate: boolean;
  busy: boolean;
  error: string;
  children?: React.ReactNode;
  load: (slot: Slot, drop?: DataTransfer) => void;
  clearPhotos: () => void;
  footer: React.ReactNode;
};

export default function Setup({
  labels,
  photoCount,
  photoKey,
  manualTemplate,
  busy,
  error,
  children,
  load,
  clearPhotos,
  footer,
}: Props) {
  return (
    <div className="ot-setup">
      <section className="ot-sources" aria-label="Archivos">
        {sources.map(({ slot, title, icon: Icon, hint }) => {
          if (slot === 'template' && !manualTemplate) return null;
          const photos = slot === 'photos';
          const path = labels[slot];
          const file = path.split(/[\\/]/).pop();
          return (
            <div
              key={slot}
              data-slot={slot}
              className="ot-source"
              onDragOver={(e) => {
                e.preventDefault();
                if (!busy) e.currentTarget.dataset.over = 'true';
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) delete e.currentTarget.dataset.over;
              }}
              onDrop={(e) => {
                e.preventDefault();
                delete e.currentTarget.dataset.over;
                if (!busy) load(slot, e.dataTransfer);
              }}
            >
              <Button
                size="none"
                variant="none"
                className="ot-pick"
                aria-label={title}
                aria-describedby={'ot-source-' + slot}
                disabled={busy}
                onClick={() => load(slot)}
                title={path ? 'Cambiar · ' + path : 'Seleccionar ' + title.toLowerCase()}
              >
                <Icon size={19} />
                <span>
                  <strong>{title}</strong>
                  <small id={'ot-source-' + slot}>
                    <span>
                      {file || (photos && photoKey ? `Opcional · ${photoKey}_1.jpg, ${photoKey}_2.jpg…` : hint)}
                    </span>
                    {photos && photoCount > 0 && (
                      <span>
                        {' '}
                        · {photoCount} {photoCount === 1 ? 'foto' : 'fotos'}
                      </span>
                    )}
                  </small>
                </span>
                {path ? <RefreshCw size={14} /> : <Plus size={17} />}
              </Button>
              {photos && photoCount > 0 && (
                <Button
                  variant="ghost"
                  size="none"
                  aria-label="Quitar fotos"
                  title="Quitar fotos"
                  disabled={busy}
                  onClick={clearPhotos}
                >
                  <X size={15} />
                </Button>
              )}
            </div>
          );
        })}
      </section>
      {children}
      {error && <p role="alert">{error}</p>}
      <footer>{footer}</footer>
    </div>
  );
}
