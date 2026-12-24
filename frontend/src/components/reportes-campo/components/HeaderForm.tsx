import { useRef } from 'react';
import { useReducedMotion } from 'framer-motion';
import { Upload, X, FileText, MapPin, Briefcase, Minus, Plus, RotateCcw } from 'lucide-react';
import FormSection from './FormSection';
import { WithHoverTooltip } from '@/components/ui/HoverTooltip';
import DatePicker from '../../ui/DatePicker';
import type { FieldDef, LogoData, ReportTypeConfig } from '../types';
import {
    DEFAULT_TITULO_COLOR,
    DEFAULT_TITULO_SIZE_PX,
    TITULO_COLOR_KEY,
    TITULO_SIZE_KEY,
    TITULO_SIZE_OPTIONS,
    resolveTituloStyle,
    stepTituloSize,
} from '../utils/tituloStyle';
import Button from '@/components/ui/Button';
import { FileImportInput } from '@/components/ui/FileImportInput';

interface HeaderFormProps {
    config: ReportTypeConfig;
    fields: FieldDef[];
    header: Record<string, string>;
    onFieldChange: (key: string, value: string) => void;
    logoLeft: LogoData | null;
    logoRight: LogoData | null;
    onLogoChange: (side: 'left' | 'right', files: FileList | null) => void;
    onLogoRemove: (side: 'left' | 'right') => void;
}

export default function HeaderForm({
    config,
    fields,
    header,
    onFieldChange,
    logoLeft,
    logoRight,
    onLogoChange,
    onLogoRemove,
}: HeaderFormProps) {
    const reducedMotion = useReducedMotion();
    const logoLeftRef = useRef<HTMLInputElement>(null);
    const logoRightRef = useRef<HTMLInputElement>(null);

    const logos = [
        { side: 'left', name: 'Logo izquierdo', logo: logoLeft, input: logoLeftRef },
        { side: 'right', name: 'Logo derecho', logo: logoRight, input: logoRightRef },
    ] as const;

    const renderField = (field: FieldDef) => {
        if (field.type === 'date') {
            return (
                <DatePicker
                    key={field.key}
                    label={field.label}
                    value={header[field.key] ?? ''}
                    onChange={(value) => onFieldChange(field.key, value)}
                    placeholder="dd/mm/aaaa"
                    size="sm"
                />
            );
        }

        const fieldId = `rcampo-${field.key}`;
        return (
            <div className="rcampo-field" key={field.key}>
                <label className="rcampo-field-label" htmlFor={fieldId}>
                    {field.label}
                </label>
                {field.multiline && field.rows ? (
                    <textarea
                        id={fieldId}
                        className="rcampo-textarea"
                        rows={field.rows}
                        value={header[field.key] ?? ''}
                        onChange={(e) => onFieldChange(field.key, e.target.value)}
                    />
                ) : (
                    <input
                        id={fieldId}
                        type={field.type ?? 'text'}
                        className="rcampo-input"
                        value={header[field.key] ?? ''}
                        onChange={(e) => onFieldChange(field.key, e.target.value)}
                    />
                )}
            </div>
        );
    };

    const filledCount = (sectionFields: FieldDef[]) =>
        sectionFields.filter((f) => !!(header[f.key] ?? '').trim()).length;

    const tituloStyle = resolveTituloStyle(header);
    const tituloStyleIsCustom =
        tituloStyle.fontSizePx !== DEFAULT_TITULO_SIZE_PX || tituloStyle.color !== DEFAULT_TITULO_COLOR;
    const sizePresets = TITULO_SIZE_OPTIONS as readonly number[];
    const canDecreaseSize = tituloStyle.fontSizePx > sizePresets[0];
    const canIncreaseSize = tituloStyle.fontSizePx < sizePresets[sizePresets.length - 1];

    const tituloField = fields.find((field) => field.key === 'titulo');
    const generalControls = (
        <>
            {tituloField && (
                <div className="rcampo-field">
                    <label className="rcampo-field-label" htmlFor="rcampo-titulo">{tituloField.label}</label>
                    <input
                        id="rcampo-titulo"
                        type="text"
                        className="rcampo-input"
                        value={header[tituloField.key] ?? ''}
                        onChange={(e) => onFieldChange(tituloField.key, e.target.value)}
                        placeholder={config.defaultTitulo}
                    />
                    <div className="rcampo-titulo-toolbar" data-testid="titulo-style-controls">
                        <div className="rcampo-titulo-stepper" title="Tamaño del título">
                            <Button variant="none" size="none"
                                className="rcampo-titulo-step"
                                disabled={!canDecreaseSize}
                                aria-label="Reducir tamaño del título"
                                onClick={() =>
                                    onFieldChange(
                                        TITULO_SIZE_KEY,
                                        String(stepTituloSize(tituloStyle.fontSizePx, -1)),
                                    )
                                }
                            >
                                <Minus size={12} />
                            </Button>
                            <span className="rcampo-titulo-size-value" aria-live="polite">
                                {tituloStyle.fontSizePx} px
                            </span>
                            <Button variant="none" size="none"
                                className="rcampo-titulo-step"
                                disabled={!canIncreaseSize}
                                aria-label="Aumentar tamaño del título"
                                onClick={() =>
                                    onFieldChange(
                                        TITULO_SIZE_KEY,
                                        String(stepTituloSize(tituloStyle.fontSizePx, 1)),
                                    )
                                }
                            >
                                <Plus size={12} />
                            </Button>
                        </div>

                        <span className="rcampo-titulo-sep" aria-hidden="true" />

                        <label className="rcampo-titulo-chip" title="Color del título">
                            <span
                                className="rcampo-titulo-swatch"
                                style={{ backgroundColor: tituloStyle.color }}
                            />
                            <span>Color</span>
                            <input
                                type="color"
                                className="rcampo-titulo-color-native"
                                value={tituloStyle.color}
                                onChange={(e) => onFieldChange(TITULO_COLOR_KEY, e.target.value.toUpperCase())}
                                aria-label="Color del título"
                            />
                        </label>

                        {tituloStyleIsCustom && (
                            <WithHoverTooltip label="Restablecer estilo" placement="bottom">
                                <Button variant="none" size="none"
                                    className="rcampo-titulo-reset"
                                    aria-label="Restablecer estilo del título"
                                    onClick={() => {
                                        onFieldChange(TITULO_SIZE_KEY, String(DEFAULT_TITULO_SIZE_PX));
                                        onFieldChange(TITULO_COLOR_KEY, DEFAULT_TITULO_COLOR);
                                    }}
                                >
                                    <RotateCcw size={14} />
                                </Button>
                            </WithHoverTooltip>
                        )}
                    </div>
                </div>
            )}

            <div className="rcampo-logos">
                {logos.map(({ side, name, logo, input }) => (
                    <div key={side} className="rcampo-logo-slot">
                        <Button
                            variant="none"
                            size="none"
                            aria-label={`Subir o cambiar ${name.toLowerCase()}`}
                            className={`rcampo-logo-btn ${logo ? 'has-logo' : ''}`}
                            onClick={() => input.current?.click()}
                        >
                            {logo ? <img src={logo.url} alt={name} /> : (
                                <>
                                    <Upload size={15} aria-hidden="true" />
                                    <span>{name}</span>
                                </>
                            )}
                        </Button>
                        {logo && (
                            <Button
                                variant="none"
                                size="none"
                                className="rcampo-logo-remove"
                                aria-label={`Quitar ${name.toLowerCase()}`}
                                onClick={() => onLogoRemove(side)}
                            >
                                <X size={12} />
                            </Button>
                        )}
                        <FileImportInput ref={input} accept="image/*" className="hidden" onFiles={(files) => onLogoChange(side, files)} />
                    </div>
                ))}
            </div>
        </>
    );

    const sections = [
        { key: 'generales', title: 'Datos generales', icon: FileText, controls: generalControls },
        { key: 'localizacion', title: 'Localización', icon: MapPin, controls: null },
        { key: 'trabajo', title: 'Orden de trabajo', icon: Briefcase, controls: null },
    ] as const;

    return sections.map(({ key, title, icon, controls }) => {
        const group = fields.filter((field) => (field.section ?? 'generales') === key);
        if (!group.length && !controls) return null;
        return (
            <FormSection
                key={key}
                title={title}
                icon={icon}
                count={filledCount(group)}
                total={group.length}
                reducedMotion={reducedMotion}
            >
                {controls}
                {group.filter((field) => field.key !== 'titulo').map(renderField)}
            </FormSection>
        );
    });
}
