// Un solo lenguaje de selección para formato, calidad, columnas y separador: borde y tinte de acento, sin colores extra.
export const choiceClass = (active: boolean) =>
  active
    ? 'border-[color:color-mix(in_srgb,var(--accent-primary)_45%,transparent)] bg-[color:color-mix(in_srgb,var(--accent-primary)_12%,transparent)] text-[var(--accent-text)]'
    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-medium)] hover:text-[var(--text-primary)]';

export const SECTION_LABEL = 'text-sm font-medium text-[var(--text-secondary)]';
