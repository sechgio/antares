import { useState } from 'react';
import { Copy, FileCode2, Search, Trash2 } from 'lucide-react';
import type { DesignCanvas } from '@/api/designApi';

interface StudioFilesProps {
  canvas: DesignCanvas;
  onOpen: (name: string) => void;
  onDelete: (name: string) => void;
  onDownload: (name: string) => void;
  onDuplicate: (name: string) => void;
}

export default function StudioFiles({ canvas, onOpen, onDelete, onDownload, onDuplicate }: StudioFilesProps) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const names = canvas.order.filter((name) => {
    const board = canvas.boards[name];
    return board && (!needle || `${name} ${board.title ?? ''}`.toLowerCase().includes(needle));
  });
  const notes = Object.keys(canvas.notes).length;
  return (
    <div className="ds-files">
      <header className="ds-files-head">
        <h2>Archivos de diseño</h2>
        <label className="ds-search">
          <Search className="h-3.5 w-3.5" aria-hidden="true" />
          <input
            aria-label="Buscar archivos"
            placeholder="Buscar archivos…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </header>
      {canvas.order.length === 0 ? (
        <p className="ds-empty">
          Las creaciones aparecerán aquí. Pide un diseño en el chat o añade un artboard en el lienzo.
        </p>
      ) : (
        <section aria-label="Páginas">
          <h3 className="ds-files-group">
            Páginas <span>{names.length}</span>
          </h3>
          {names.length === 0 && <p className="ds-empty">No hay archivos coincidentes</p>}
          <ul className="ds-file-list">
            {names.map((name) => {
              const board = canvas.boards[name];
              return (
                <li key={name} className="ds-file">
                  <button
                    type="button"
                    className="ds-file-open"
                    onClick={() => onOpen(name)}
                    aria-label={`Abrir ${name}`}
                  >
                    <FileCode2 className="h-4 w-4" aria-hidden="true" />
                    <span className="ds-file-name">{name}</span>
                    <span className="ds-file-meta">
                      {board.title ? `${board.title} · ` : ''}Página HTML · {board.w} × {board.h}
                    </span>
                  </button>
                  <button type="button" className="ds-ghost" onClick={() => onDownload(name)}>
                    Descargar
                  </button>
                  <button
                    type="button"
                    className="ds-icon"
                    aria-label={`Duplicar ${name}`}
                    title="Duplicar"
                    onClick={() => onDuplicate(name)}
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    className="ds-icon"
                    aria-label={`Eliminar ${name}`}
                    onClick={() => onDelete(name)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
          {notes > 0 && (
            <p className="ds-files-foot">
              {notes} {notes === 1 ? 'nota' : 'notas'} en el lienzo
            </p>
          )}
        </section>
      )}
    </div>
  );
}
