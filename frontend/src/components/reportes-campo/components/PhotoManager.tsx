import React, { useId, useRef } from 'react';
import { useReducedMotion } from 'framer-motion';
import { Images, ImagePlus, Trash2 } from 'lucide-react';
import FormSection from './FormSection';
import type { PhotoFile } from '../types';
import Button from '@/components/ui/Button';
import { FileImportInput } from '@/components/ui/FileImportInput';

interface PhotoManagerProps {
    photos: PhotoFile[];
    maxPhotos: number;
    onAdd: (files: FileList | null) => void;
    onClear: () => void;
    totalPages: number;
    isDragging: boolean;
    onDragOver: (e: React.DragEvent) => void;
    onDragEnter: (e: React.DragEvent) => void;
    onDragLeave: (e: React.DragEvent) => void;
    onDrop: (e: React.DragEvent) => void;
}

export default function PhotoManager({
    photos,
    maxPhotos,
    onAdd,
    onClear,
    totalPages,
    isDragging,
    onDragOver,
    onDragEnter,
    onDragLeave,
    onDrop,
}: PhotoManagerProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const reducedMotion = useReducedMotion();
    const hintId = useId();
    const remaining = maxPhotos - photos.length;
    const isFull = remaining <= 0;

    return (
        <FormSection
            title="Imágenes"
            icon={Images}
            count={photos.length}
            total={maxPhotos}
            reducedMotion={reducedMotion}
        >
            <div
                role="button"
                tabIndex={isFull ? -1 : 0}
                aria-disabled={isFull}
                aria-describedby={isFull || isDragging ? undefined : hintId}
                aria-label={isFull ? `Límite alcanzado (${maxPhotos} imágenes)` : 'Agregar imágenes'}
                className={`rcampo-dropzone ${isDragging ? 'dragging' : ''} ${isFull ? 'full' : ''}`}
                onDragOver={isFull ? undefined : onDragOver}
                onDragEnter={isFull ? undefined : onDragEnter}
                onDragLeave={isFull ? undefined : onDragLeave}
                onDrop={isFull ? undefined : onDrop}
                onClick={() => !isFull && inputRef.current?.click()}
                onKeyDown={(e) => {
                    if (!isFull && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        inputRef.current?.click();
                    }
                }}
            >
                <div className="rcampo-dropzone-icon"><ImagePlus size={16} /></div>
                <div className="rcampo-dropzone-text">
                    {isFull
                        ? `Límite alcanzado (${maxPhotos} imágenes)`
                        : isDragging
                          ? 'Soltar aquí'
                          : 'Agregar imágenes'}
                </div>
                {!isFull && !isDragging && (
                    <span id={hintId} className="rcampo-dropzone-hint">
                        {remaining === 1 ? 'Arrastra o elige una foto' : `Arrastra o elige hasta ${remaining} fotos`}
                    </span>
                )}
                <FileImportInput
                    ref={inputRef}
                    accept="image/*"
                    multiple
                    className="hidden"
                    disabled={isFull}
                    onClick={(e) => e.stopPropagation()}
                    onFiles={onAdd}
                />
            </div>

            {photos.length > 0 && (
                <div className="rcampo-photos-summary">
                    <span className="rcampo-photos-count">
                        {photos.length} foto{photos.length !== 1 ? 's' : ''} &middot; {totalPages} hoja{totalPages !== 1 ? 's' : ''}
                    </span>
                    <Button variant="none" size="none" className="rcampo-photos-clear" onClick={onClear}>
                        <Trash2 size={12} /> Limpiar
                    </Button>
                </div>
            )}
        </FormSection>
    );
}
