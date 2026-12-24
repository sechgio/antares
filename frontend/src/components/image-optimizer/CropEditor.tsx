import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Crop, Move, RotateCw, X } from 'lucide-react';
import { CropOffset, CropOrigin, ImageItem, AspectRatio } from './types';
import { getCropRectangle } from './utils';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import Button from '@/components/ui/Button';

interface CropEditorProps {
  image: ImageItem;
  aspectRatio: AspectRatio;
  cropOrigin: CropOrigin;
  onClose: () => void;
  onSave: (imageId: string, offset: CropOffset) => void;
}

export default function CropEditor({ image, aspectRatio, cropOrigin, onClose, onSave }: CropEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  useFocusTrap(dialogRef, true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const defaultY = cropOrigin === 'top' ? 0 : 1;

  const cropInfo = useMemo(() => {
    if (!image.sourceWidth || !image.sourceHeight) return null;
    return getCropRectangle(
      image.sourceWidth,
      image.sourceHeight,
      aspectRatio,
      image.overrides.customCropOffset,
      cropOrigin,
    );
  }, [aspectRatio, image, cropOrigin]);

  const [offset, setOffset] = useState<CropOffset>(() => {
    if (image.overrides.customCropOffset) {
      return image.overrides.customCropOffset;
    }
    if (!cropInfo || cropInfo.cropType === 'none') {
      return { x: 0.5, y: defaultY };
    }
    return cropInfo.cropType === 'vertical' ? { x: 0.5, y: 0 } : { x: 0, y: defaultY };
  });

  const currentCrop = useMemo(() => {
    if (!image.sourceWidth || !image.sourceHeight || !cropInfo || cropInfo.cropType === 'none') {
      return null;
    }
    return getCropRectangle(image.sourceWidth, image.sourceHeight, aspectRatio, offset, cropOrigin);
  }, [aspectRatio, cropInfo, image.sourceHeight, image.sourceWidth, offset, cropOrigin]);

  const cropBoxStyle = useMemo(() => {
    if (!currentCrop || !image.sourceWidth || !image.sourceHeight) return {};
    return {
      left: `${(currentCrop.offsetX / image.sourceWidth) * 100}%`,
      top: `${(currentCrop.offsetY / image.sourceHeight) * 100}%`,
      width: `${(currentCrop.width / image.sourceWidth) * 100}%`,
      height: `${(currentCrop.height / image.sourceHeight) * 100}%`,
    };
  }, [currentCrop, image.sourceHeight, image.sourceWidth]);

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (!isDragging || !containerRef.current || !cropInfo || cropInfo.cropType === 'none') return;
      const imgElement = containerRef.current.querySelector('img');
      if (!imgElement || !image.sourceWidth || !image.sourceHeight) return;
      const imgRect = imgElement.getBoundingClientRect();

      if (cropInfo.cropType === 'vertical') {
        const relativeX = e.clientX - imgRect.left;
        const cropWidthPercent = cropInfo.width / image.sourceWidth;
        const maxOffset = 1 - cropWidthPercent;
        let nextOffset = relativeX / imgRect.width - cropWidthPercent / 2;
        nextOffset = Math.max(0, Math.min(maxOffset, nextOffset));
        setOffset((prev) => ({ ...prev, x: maxOffset > 0 ? nextOffset / maxOffset : 0.5 }));
        return;
      }

      const relativeY = e.clientY - imgRect.top;
      const cropHeightPercent = cropInfo.height / image.sourceHeight;
      const maxOffset = 1 - cropHeightPercent;
      let nextOffset = relativeY / imgRect.height - cropHeightPercent / 2;
      nextOffset = Math.max(0, Math.min(maxOffset, nextOffset));
      setOffset((prev) => ({ ...prev, y: maxOffset > 0 ? nextOffset / maxOffset : 1 }));
    },
    [cropInfo, image.sourceHeight, image.sourceWidth, isDragging],
  );

  const handleMouseUp = useCallback(() => setIsDragging(false), []);

  const handleReset = useCallback(() => {
    if (!cropInfo || cropInfo.cropType === 'none') return;
    setOffset(cropInfo.cropType === 'vertical' ? { x: 0.5, y: 0 } : { x: 0, y: defaultY });
  }, [cropInfo, defaultY]);

  const handleSave = useCallback(() => {
    onSave(image.id, offset);
    onClose();
  }, [image.id, offset, onClose, onSave]);

  const nudgeOffset = useCallback((key: 'x' | 'y', delta: number) => {
    setOffset((prev) => {
      const next = Math.max(0, Math.min(1, prev[key] + delta));
      return next === prev[key] ? prev : { ...prev, [key]: next };
    });
  }, []);

  const handleCropBoxKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const step = e.shiftKey ? 0.25 : 0.05;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        nudgeOffset('x', -step);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        nudgeOffset('x', step);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        nudgeOffset('y', -step);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        nudgeOffset('y', step);
      }
    },
    [nudgeOffset],
  );

  if (!cropInfo || cropInfo.cropType === 'none') {
    return null;
  }

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="crop-editor-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[color:color-mix(in_srgb,var(--bg-base)_88%,transparent)] backdrop-blur-[6px] p-4"
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[95vh] w-full max-w-6xl flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between rounded-xl border border-[var(--border-medium)] bg-[var(--bg-base)] px-5 py-4 shadow-sm">
          <div className="flex items-center gap-3">
            <Crop size={16} className="text-[var(--text-primary)]" />
            <h3
              id="crop-editor-title"
              className="font-mono text-2xs uppercase tracking-eyebrow text-[var(--text-primary)] font-semibold"
            >
              Ajustar Recorte
            </h3>
            <span className="rounded-sm bg-[var(--bg-surface)] px-2 py-0.5 text-2xs font-mono text-[var(--text-muted)] border border-[var(--border-medium)]">
              {aspectRatio}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <Button
              variant="none"
              size="none"
              onClick={handleReset}
              className="flex items-center gap-1.5 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-base)] px-3 py-1.5 text-2xs font-mono uppercase tracking-eyebrow text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] font-semibold"
            >
              <RotateCw size={12} />
              Resetear
            </Button>
            <Button
              variant="none"
              size="none"
              onClick={onClose}
              aria-label="Cerrar recorte"
              className="rounded-lg p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <X size={16} />
            </Button>
          </div>
        </div>

        <div
          ref={containerRef}
          className="relative flex flex-1 items-center justify-center overflow-hidden rounded-xl border border-[var(--border-medium)] bg-[var(--bg-base)] shadow-sm"
          style={{ cursor: isDragging ? 'grabbing' : 'default' }}
        >
          <div className="relative inline-block">
            <img
              src={image.preview}
              alt={image.originalName}
              className="max-h-[64vh] w-auto select-none"
              draggable={false}
            />
            <div
              className="pointer-events-none absolute inset-0"
              style={{ backgroundColor: 'color-mix(in srgb, var(--bg-base) 70%, transparent)' }}
            />
            <div
              role="button"
              tabIndex={0}
              aria-label="Mover recorte (flechas para ajustar)"
              className="absolute cursor-grab border-[3px] border-[var(--accent-primary)] active:cursor-grabbing"
              style={{
                ...cropBoxStyle,
                boxShadow:
                  '0 0 0 9999px color-mix(in srgb, var(--bg-base) 70%, transparent), 0 0 20px var(--accent-primary-glow)',
              }}
              onMouseDown={handleMouseDown}
              onKeyDown={handleCropBoxKeyDown}
            >
              <div
                className="absolute inset-0 overflow-hidden"
                style={{
                  backgroundImage: `url(${image.preview})`,
                  backgroundSize: `${(image.sourceWidth! / currentCrop!.width) * 100}% ${(image.sourceHeight! / currentCrop!.height) * 100}%`,
                  backgroundPosition: `${currentCrop!.maxOffsetX > 0 ? (currentCrop!.offsetX / currentCrop!.maxOffsetX) * 100 : 50}% ${currentCrop!.maxOffsetY > 0 ? (currentCrop!.offsetY / currentCrop!.maxOffsetY) * 100 : 50}%`,
                }}
              />
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div
                  className="rounded-full p-2.5 shadow-lg backdrop-blur-sm"
                  style={{ backgroundColor: 'color-mix(in srgb, var(--bg-base) 60%, transparent)' }}
                >
                  <Move size={20} className="text-[var(--text-primary)]" />
                </div>
              </div>
              <div className="absolute inset-0 pointer-events-none">
                <div className="absolute left-1/3 top-0 bottom-0 w-px bg-[color:color-mix(in_srgb,var(--text-primary)_25%,transparent)]" />
                <div className="absolute left-2/3 top-0 bottom-0 w-px bg-[color:color-mix(in_srgb,var(--text-primary)_25%,transparent)]" />
                <div className="absolute top-1/3 left-0 right-0 h-px bg-[color:color-mix(in_srgb,var(--text-primary)_25%,transparent)]" />
                <div className="absolute top-2/3 left-0 right-0 h-px bg-[color:color-mix(in_srgb,var(--text-primary)_25%,transparent)]" />
              </div>
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-5 rounded-xl border border-[var(--border-medium)] bg-[var(--bg-base)] p-4 shadow-sm md:flex-row md:items-center md:justify-between">
          <div className="flex flex-wrap gap-5 text-2xs uppercase font-mono tracking-eyebrow text-[var(--text-muted)] font-semibold">
            <span className="flex items-center gap-2">
              Original{' '}
              <span className="text-[var(--text-primary)] border border-[var(--border-medium)] bg-[var(--bg-surface)] px-1.5 py-0.5 rounded-sm">
                {image.sourceWidth}x{image.sourceHeight}
              </span>
            </span>
            <span className="flex items-center gap-2">
              Resultado{' '}
              <span className="text-[var(--accent-text)] border border-[color:color-mix(in_srgb,var(--accent-primary)_10%,transparent)] bg-[color:color-mix(in_srgb,var(--accent-primary)_5%,transparent)] px-1.5 py-0.5 rounded-sm">
                {currentCrop?.width}x{currentCrop?.height}
              </span>
            </span>
            <span className="flex items-center gap-2">
              Offset{' '}
              <span className="text-accent-yellow border border-accent-yellow/10 bg-accent-yellow/5 px-1.5 py-0.5 rounded-sm">
                {cropInfo.cropType === 'vertical'
                  ? `X ${Math.round(offset.x * 100)}%`
                  : `Y ${Math.round(offset.y * 100)}%`}
              </span>
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="none"
              size="none"
              onClick={onClose}
              className="rounded-lg border border-[var(--border-medium)] bg-[var(--bg-base)] px-4 py-2 text-2xs font-mono uppercase tracking-eyebrow text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] font-semibold"
            >
              Cancelar
            </Button>
            <Button
              variant="none"
              size="none"
              onClick={handleSave}
              className="inline-flex items-center gap-2 rounded-lg bg-[var(--text-primary)] px-4 py-2 text-2xs font-semibold uppercase tracking-eyebrow text-[var(--bg-base)] transition-colors hover:opacity-90"
            >
              <Check size={14} />
              Aplicar
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
