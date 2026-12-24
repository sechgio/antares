import React, { useMemo } from 'react';
import Thumbnail from '../Thumbnail';
import Badge from '../ui/Badge';
import Button from '@/components/ui/Button';
import MiddleTruncate from '@/components/ui/MiddleTruncate';

interface FileCardProps {
  path: string;
  selected: boolean;
  isPrimary: boolean;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick: (e: React.MouseEvent) => void;
  onRemove: (e: React.MouseEvent) => void;
  fileToken?: string;
  file?: File;
  isVideo?: boolean;
}

export default React.memo(function FileCard({ path, selected, isPrimary, onClick, onDoubleClick, onRemove, fileToken, file, isVideo = false }: FileCardProps) {
  const filename = useMemo(() => path.split(/[\\/]/).pop() || path, [path]);
  const ext = useMemo(() => filename.slice(filename.lastIndexOf('.')).toUpperCase(), [filename]);

  return (
    <div
      className={`group relative cursor-pointer rounded-xl overflow-hidden border transition duration-200 ${
        isPrimary
          ? 'border-[var(--accent-primary)] shadow-focus scale-[1.02] z-10'
          : selected
          ? 'border-[color:color-mix(in_srgb,var(--accent-primary)_50%,transparent)] bg-[color:color-mix(in_srgb,var(--accent-primary)_5%,transparent)]'
          : 'border-[var(--border-subtle)] hover:border-[var(--border-medium)] hover:shadow-lg hover:scale-[1.01]'
      }`}
    >
      <button type="button" className="absolute inset-0 z-10 rounded-xl focus-visible:outline-offset-[-3px]"
        onClick={onClick} onDoubleClick={onDoubleClick} aria-label={filename} aria-pressed={selected} />
      <div className="relative aspect-square bg-[var(--bg-elevated)] overflow-hidden">
        <Thumbnail path={path} fileToken={fileToken} file={file} variant="card" />

        <div className="absolute right-2 bottom-2 px-1.5 py-0.5 rounded-md backdrop-blur-sm text-2xs font-semibold text-[color:color-mix(in_srgb,var(--text-primary)_90%,transparent)] uppercase tracking-eyebrow" style={{ backgroundColor: 'color-mix(in srgb, var(--bg-base) 60%, transparent)' }}>
          {ext.replace('.', '')}
        </div>

        {isVideo && (
          <Badge variant="warning" className="absolute left-2 top-2 text-2xs font-semibold shadow-sm">
            VIDEO
          </Badge>
        )}

        <div
          className={`absolute left-2 top-2 flex h-5.5 w-5.5 items-center justify-center rounded-full border-2 transition duration-200 ${
            selected
              ? 'bg-[var(--accent-primary)] border-[var(--accent-primary)]'
              : 'border-[color:color-mix(in_srgb,var(--text-primary)_40%,transparent)] group-hover:border-[color:color-mix(in_srgb,var(--text-primary)_80%,transparent)]'
          } ${isVideo ? 'left-auto right-2 top-8' : ''}`}
          style={selected ? undefined : { backgroundColor: 'color-mix(in srgb, var(--bg-base) 50%, transparent)' }}
        >
          {selected && (
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" className="text-[var(--text-on-accent)]" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          )}
        </div>

        <Button variant="none" size="none"
          aria-label={`Quitar ${filename}`}
          title={`Quitar ${filename}`}
          onClick={onRemove}
          className={`absolute right-2 top-2 z-20 flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-primary)] backdrop-blur-sm transition duration-200 hover:bg-[var(--danger-fill)] hover:text-[var(--text-on-danger)] shadow-sm ${
            isPrimary ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100'
          }`}
          style={{ backgroundColor: 'color-mix(in srgb, var(--bg-base) 60%, transparent)' }}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </Button>

        <div className={`absolute inset-0 bg-[color:color-mix(in_srgb,var(--accent-primary)_5%,transparent)] transition-opacity duration-200 pointer-events-none ${isPrimary ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`} />
      </div>
      <div className="px-2 py-1.5 bg-[var(--bg-surface)]">
        <MiddleTruncate text={filename} className="text-xs font-medium text-[var(--text-primary)] leading-tight" />
      </div>
    </div>
  );
});
