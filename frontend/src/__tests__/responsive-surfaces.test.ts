import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SRC_DIR = path.resolve(__dirname, '..');

function readSource(relativePath: string): string {
  return fs.readFileSync(path.join(SRC_DIR, relativePath), 'utf-8');
}

describe('responsive surface contracts', () => {
  const indexCss = readSource('index.css');
  const volantesCss = readSource('components/volantes/styles.css');
  const reportesCampoCss = readSource('components/reportes-campo/rcampo-styles.css');
  const evidenciaCss = readSource('components/evidencia-volanteo/evidencia-volanteo.css');

  it('scopes responsive rules to the dense feature surfaces', () => {
    for (const surface of ['formatos', 'ubicaciones', 'image-optimizer']) {
      expect(indexCss).toContain(`[data-surface="${surface}"]`);
    }

    expect(reportesCampoCss).toContain('@media (max-width: 900px)');
    expect(reportesCampoCss).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(reportesCampoCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(evidenciaCss).toContain('@media (max-width: 900px)');
    expect(evidenciaCss).toContain('.ev-sidebar {');
    expect(evidenciaCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(indexCss).toContain('[data-surface="autoimg"] *');
    expect(indexCss).toContain('transition-delay: 0ms !important');

    const panelCss = readSource('components/panel-aviso-corte/panel-styles.css');
    expect(panelCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(panelCss).toContain('.pac-app *::before');

    expect(indexCss).toContain('@media (max-width: 980px)');
    expect(indexCss).toContain('@media (max-width: 1279px) and (min-width: 900px)');
    expect(indexCss).toContain('@media (max-width: 899px)');
  });

  it('keeps surface parts addressable without depending on fragile utility order', () => {
    const formatos = readSource('components/formatos/FormatosView.tsx');
    const ubicaciones = readSource('components/UbicacionesView.tsx');
    const optimizer = readSource('components/image-optimizer/index.tsx');
    const autoimg = readSource('components/autoimg/AutoIMGApp.tsx');
    const technicalReports = readSource('components/technical-reports/TechnicalReportsApp.tsx');
    const reportesCampo = readSource('components/reportes-campo/ReportesCampoApp.tsx');
    const reportesHeader = readSource('components/reportes-campo/components/HeaderForm.tsx');
    const reportesPhotos = readSource('components/reportes-campo/components/PhotoManager.tsx');
    const evidencia = readSource('components/evidencia-volanteo/EvidenciaVolanteoApp.tsx');
    const fichas = readSource('components/fichas-tecnicas/FichasTecnicasApp.tsx');
    const fichasPreview = readSource('components/fichas-tecnicas/PreviewPanel.tsx');
    const panelImages = readSource('components/panel-aviso-corte/components/ImageUploader.tsx');
    const evidenciaImages = readSource('components/evidencia-volanteo/components/ImageUploader.tsx');
    const sharedImageUploader = readSource('components/ui/ImageUploader.tsx');
    const reportShell = readSource('components/report-workspace/ReportWorkspaceShell.tsx');

    expect(formatos).toContain('data-surface="formatos"');
    expect(formatos).toContain('data-surface-part="preview"');
    expect(formatos).toContain('data-surface-part="sidebar"');
    expect(ubicaciones).toContain('data-surface="ubicaciones"');
    expect(ubicaciones).toContain('data-surface-part="workspace"');
    expect(optimizer).toContain('data-surface="image-optimizer"');
    expect(optimizer).toContain('data-surface-part="workspace"');
    expect(autoimg).toContain('data-surface="autoimg"');
    expect(technicalReports).toContain('surface="technical-reports"');
    expect(reportShell).toContain('role="tablist"');
    expect(reportShell).toContain('aria-selected={mobileTab ===');
    expect(reportesCampo).toContain('data-surface="reportes-campo"');
    expect(reportesCampo).toContain('useReducedMotion');
    expect(reportesHeader).toContain('useReducedMotion');
    expect(reportesPhotos).toContain('useReducedMotion');
    expect(evidencia).toContain('data-surface="evidencia-volanteo"');
    expect(fichas).toContain('surface="fichas-tecnicas"');
    expect(reportShell).toContain('data-mobile-tab={mobileTab}');
    expect(fichas).toContain('"data-focus-mode": focusMode ? "on" : "off"');
    expect(fichas).not.toContain("gridTemplateColumns: '0px 1fr 0px'");
    const fichasCss = readSource('components/technical-reports/technical-reports.css');
    expect(fichasCss).toContain('.ft-app .tr-workspace.is-focus');
    expect(fichasCss).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(fichasCss).toContain('width: min(100%, 210mm)');
    expect(fichasCss).not.toContain('zoom:');
    expect(fichasPreview).toContain("width: 'min(100%, 210mm)'");
    expect(fichasPreview).toContain('tr-preview-wrap');
    expect(reportesPhotos).toContain('role="button"');
    expect(reportesPhotos).toContain('inputRef.current?.click()');
    expect(panelImages).toContain('SharedImageUploader');
    expect(evidenciaImages).toContain('SharedImageUploader');
    expect(sharedImageUploader).toContain('role="button"');
    expect(sharedImageUploader).toContain('tabIndex={0}');
  });

  it('keeps technical report rows at their content height when the list overflows', () => {
    const css = readSource('components/technical-reports/technical-reports.css');
    const row = css.match(/\[data-surface="technical-reports"\] \.tr-list-item\s*\{([^}]+)\}/)?.[1];
    expect(row).toContain('flex-shrink: 0');
  });

  it('uses theme tokens for Volantes responsive controls', () => {
    const volantes = readSource('components/volantes/VolantesView.tsx');

    expect(volantes).toContain('data-surface="volantes"');
    expect(volantesCss).toContain('--vgen-on-danger: var(--text-on-danger)');
    expect(volantesCss).toContain('background: var(--vgen-danger)');
    expect(volantesCss).toContain('@media (max-width: 800px)');
  });

  it('keeps the empty chat hint on one line without clipping multiline drafts', () => {
    const css = readSource('components/agent/agent.css');
    const editor = css.match(/\.agent-workspace \.agent-composer-input\s*\{([^}]+)\}/)?.[1];
    const hint = css.match(/\.agent-composer-input\[data-empty="true"\]::before\s*\{([^}]+)\}/)?.[1];
    expect(editor).toContain('white-space: pre-wrap');
    expect(editor).toContain('overflow-y: auto');
    expect(hint).toContain('white-space: nowrap');
    expect(hint).toContain('text-overflow: ellipsis');
    expect(css).toMatch(/@container [^{]+\{\s*[^{}]*\.agent-composer-input\[data-empty="true"\]::before\s*\{[^}]*attr\(data-short-placeholder\)/);
  });

  it('keeps the composer border steady when a picker takes focus outside the chat', () => {
    const css = readSource('components/agent/agent.css');
    const rule = css.match(/\.agent-composer:focus-within[^{]*\{[^}]+\}/)?.[0];
    expect(rule).toContain('.agent-composer-toggle');
    expect(rule).toContain('[aria-expanded="true"]');
    expect(rule).toContain('border-color: var(--border-control)');
  });

  it('uses the same reading width for chat messages and the composer dock', () => {
    const agentCss = readSource('components/agent/agent.css');

    expect(agentCss).toMatch(
      /\.agent-reading-column > \*\s*\{[^}]*max-width:\s*var\(--agent-reading-width(?:,\s*[^)]+)?\)/,
    );
    expect(agentCss).toMatch(
      /:is\(\.agent-composer-dock, \.agent-return-latest\)\s*\{[^}]*max-width:\s*var\(--agent-reading-width\)/,
    );
  });
});
