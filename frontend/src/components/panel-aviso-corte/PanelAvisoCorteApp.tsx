import type { DocumentFormat } from '@/utils/deliverRenderedDocument';
import { useCallback, useMemo, useState } from 'react';
import { AlertTriangle, Download, Loader2 } from 'lucide-react';
import { useToast } from '../../hooks/useToast';
import { useDialog } from '../../hooks/useDialog';
import { useKeyboardShortcut } from '../../hooks/useKeyboardShortcut';
import { saveFeatureHistory } from '../../utils/history';
import { usePanelSession } from './hooks/usePanelSession';
import { exportPanelDocument } from './utils/exportPdf';
import { DEFAULT_PANEL_TEMPLATE, MSG_CUADRANTE_REQUIRED, MSG_NO_PANELS, type PanelTemplateId } from './constants';
import HeaderForm from './components/HeaderForm';
import LogoPicker from './components/LogoPicker';
import ImageUploader from './components/ImageUploader';
import ExcelImporter from './components/ExcelImporter';
import MatchRuleEditor from './components/MatchRuleEditor';
import AddressColumnSelector from './components/AddressColumnSelector';
import SummaryPanel from './components/SummaryPanel';
import SheetPreview from './components/SheetPreview';
import ExportBar from './components/ExportBar';
import ThemedSelect from '../ui/ThemedSelect';
import './panel-styles.css';
import Button from '@/components/ui/Button';
import { errorMessage } from '@/utils/errors';

function exportBlocker(session: ReturnType<typeof usePanelSession>) {
  if (!session.previewPanels.length) return MSG_NO_PANELS;
  if (!session.excelSource && !session.headerForm.cuadrante.trim()) return MSG_CUADRANTE_REQUIRED;
  return null;
}

export default function PanelAvisoCorteApp() {
  const session = usePanelSession();
  const { addToast } = useToast();
  const { confirm } = useDialog();
  const [exportFormat, setExportFormat] = useState<DocumentFormat>('pdf');
  const templateId: PanelTemplateId = DEFAULT_PANEL_TEMPLATE;

  const imagesMap = useMemo(() => {
    const map = new Map<string, string>();
    session.images.forEach((img) => map.set(img.file.name, img.objectUrl));
    return map;
  }, [session.images]);

  const totalPages = session.previewPanels.length;
  const currentPanel = session.previewPanels[session.currentPageIndex] || null;

  const handleExport = useCallback(async () => {
    const blocker = exportBlocker(session);
    if (blocker) {
      addToast({ message: blocker, type: 'error' });
      return;
    }
    const imageMap = new Map(session.images.map((i) => [i.file.name, i]));
    session.setIsExporting(true);
    try {
      const { filename } = await exportPanelDocument(
        session.previewPanels,
        null,
        session.logoRight?.file ?? null,
        imageMap,
        exportFormat,
        templateId,
        session.exportMode,
      );
      if (!filename) return;
      await saveFeatureHistory('panel_aviso_corte', filename, { format: exportFormat, template: templateId, panels: session.previewPanels.length }, session.previewPanels.length);
      addToast({ message: `Exportado: ${filename}`, type: 'success' });
    } catch (e: unknown) {
      addToast({ message: errorMessage(e, `Error al exportar ${exportFormat.toUpperCase()}`), type: 'error' });
    } finally {
      session.setIsExporting(false);
    }
  }, [session, exportFormat, templateId, addToast]);

  useKeyboardShortcut('Enter', handleExport, { ctrl: true, preventDefault: true });

  const handleClearImages = useCallback(async () => {
    const ok = await confirm({
      title: 'Limpiar imágenes',
      description: '¿Estás seguro de que deseas eliminar todas las imágenes cargadas?',
      type: 'destructive',
      confirmLabel: 'Limpiar',
    });
    if (ok) session.clearImages();
  }, [confirm, session]);

  const logoCenterUrl = session.logoRight?.objectUrl ?? null;

  return (
    <div className="pac-app flex h-full overflow-hidden">
      <div className="pac-sidebar flex flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-base)] overflow-y-auto">
        <div className="flex flex-col gap-3 p-3.5">
          <div className="pac-sidebar-section">
            <HeaderForm
              value={session.headerForm}
              onChange={session.setHeaderForm}
              disabled={!!session.excelSource}
            />
            <LogoPicker
              right={session.logoRight}
              onRight={session.setLogoRight}
            />
          </div>

          <div className="pac-sidebar-section">
            <ImageUploader
              images={session.images}
              onAdd={session.addImages}
              onRemove={session.removeImage}
              onClear={handleClearImages}
            />
            <ExcelImporter source={session.excelSource} onSource={session.setExcelSource} />
          </div>

          {session.excelSource && (
            <div className="pac-sidebar-section">
              <MatchRuleEditor
                rule={session.matchRule}
                columns={session.excelSource.columns}
                onChange={session.setMatchRule}
              />
              <AddressColumnSelector
                value={session.addressColumn}
                columns={session.excelSource.columns}
                onChange={session.setAddressColumn}
              />
            </div>
          )}

          <div className="pac-sidebar-export__row">
            <ThemedSelect
              aria-label="Formato de exportación"
              value={exportFormat}
              onChange={(value) => setExportFormat(value as DocumentFormat)}
              options={[
                { value: 'pdf', label: 'PDF' },
                { value: 'docx', label: 'Word' },
              ]}
              triggerClassName="pac-sidebar-export__select"
            />
            <Button variant="none" size="none"
              aria-label="Exportar documento"
              onClick={handleExport}
              disabled={!session.previewPanels.length || session.isExporting}
              className="pac-sidebar-export__btn"
            >
              {session.isExporting ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Download size={14} />
              )}
              {session.isExporting ? 'Exportando…' : `Exportar ${exportFormat.toUpperCase()}`}
            </Button>
          </div>

          {session.isMatching && (
            <div role="status" className="flex items-center gap-2 px-1 text-xs text-[var(--text-muted)]">
              <Loader2 size={14} className="animate-spin" />
              Emparejando imágenes…
            </div>
          )}

          {session.matchResult && (
            <SummaryPanel
              result={session.matchResult}
              exportMode={session.exportMode}
              onExportModeChange={session.setExportMode}
            />
          )}
        </div>

        {session.errors.length > 0 && (
          <div role="alert" className="mt-auto px-4 py-2 border-t border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--accent-red)_5%,transparent)]">
            <div className="flex items-start gap-2">
              <AlertTriangle size={14} className="text-[var(--accent-red)] mt-0.5 shrink-0" />
              <div className="flex flex-col gap-0.5 flex-1">
                {session.errors.map((err, i) => (
                  <span key={i} className="text-xs text-[var(--accent-red)]">{err}</span>
                ))}
                <Button variant="none" size="none" className="text-xs text-[var(--text-muted)] self-start hover:underline" onClick={session.clearErrors}>Descartar</Button>
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="pac-preview flex-1 flex flex-col bg-[var(--bg-elevated)] overflow-hidden">
        {totalPages > 0 && (
          <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-5 py-2.5">
            <ExportBar
              totalPages={totalPages}
              pageIndex={session.currentPageIndex}
              onPrev={() => session.setCurrentPageIndex(Math.max(0, session.currentPageIndex - 1))}
              onNext={() => session.setCurrentPageIndex(Math.min(totalPages - 1, session.currentPageIndex + 1))}
            />
          </div>
        )}

        <div className="pac-preview-scroll flex-1 overflow-auto px-6 pb-6 pt-2 flex items-start">
          {currentPanel ? (
            <SheetPreview
              panel={currentPanel}
              templateId={templateId}
              logoCenterUrl={logoCenterUrl}
              images={imagesMap}
            />
          ) : (
            <SheetPreview
              panel={{
                cuadrante: session.headerForm.cuadrante,
                fechaCorte: session.headerForm.fechaCorte,
                motivo: session.headerForm.motivo,
                imagenes: [],
                sourceRowIndex: null
              }}
              templateId={templateId}
              logoCenterUrl={logoCenterUrl}
              images={imagesMap}
            />
          )}
        </div>
      </div>
    </div>
  );
}
