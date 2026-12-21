import React, { useState, useCallback } from 'react';
import {
  Upload,
  Folder,
  MapPin,
  Loader2,
  FileSpreadsheet,
  CheckCircle2,
  X,
  Files,
  FileOutput,
  PenTool,
} from 'lucide-react';
import Button from './ui/Button';
import { SegmentedControl } from './ui/SegmentedControl';
import { api } from '../api';
import { useToast } from '../hooks/useToast';
import { useLocalStorageState } from '../hooks/useLocalStorageState';
import { errorMessage } from '../utils/errors';
import { hasValidCoordinates, parseCombinedCoords } from '../utils/coords';
import { DesignPanel } from './ubicaciones/DesignPanel';
import { ManualEntryForm } from './ubicaciones/ManualEntryForm';
import { EmptyPreviewPanel, RealPreviewPanel, ResultPanel } from './ubicaciones/PreviewPanels';
import { UbicacionesBatchPanel } from './ubicaciones/UbicacionesBatchPanel';
import { UbicacionesRecipe, type UbicacionesRecipeSettings } from './ubicaciones/UbicacionesRecipe';
import { useUbicacionesBatch } from './ubicaciones/useUbicacionesBatch';
import { useUbicacionesApiKeys } from './ubicaciones/useUbicacionesApiKeys';
import { hasManualAddress, useUbicacionesPreview } from './ubicaciones/useUbicacionesPreview';
import {
  DEFAULT_MANUAL_DATA,
  DEFAULT_STYLES,
  LS_FORMATO,
  LS_GEOCODE,
  LS_GEOCODE_COUNTRY,
  LS_INPUT_MODE,
  LS_MANUAL_DATA,
  LS_OUTPUT_DIR,
  LS_OUTPUT_MODE,
  LS_PROVIDER,
  LS_ZOOM,
  STORAGE_KEY,
  deepMergeStyles,
  loadCustomStylesFromStorage,
  type CustomStyles,
  type ManualData,
  type OutputMode,
  type Result,
} from './ubicaciones/ubicacionesTypes';

export { ResultPanel, loadCustomStylesFromStorage };

function canStartUbicaciones(
  mode: 'excel' | 'manual', excel: File | null, batchBusy: boolean,
  valid: boolean, geocode: boolean, output: string, processing: boolean,
) {
  return mode === 'excel' ? Boolean(excel) && !batchBusy : (valid || geocode) && !!output && !processing;
}

function shouldShowBatch(mode: 'excel' | 'manual', report: unknown) {
  return mode === 'excel' && Boolean(report);
}

function generateLabel(mode: 'excel' | 'manual', output: OutputMode) {
  if (mode === 'excel') return 'Revisar lote';
  return output === 'consolidado' ? 'Generar PDF Consolidado' : 'Generar PDFs';
}

function BatchStatus({ busy, error }: { busy: boolean; error: string }) {
  if (error) return <p role="alert" className="p-3 text-[var(--accent-red)]">{error}</p>;
  if (busy) return <p role="status" className="p-3 text-[var(--text-muted)]">Procesando lote…</p>;
  return null;
}

export const UbicacionesView: React.FC = () => {
  const { addToast } = useToast();
  const batch = useUbicacionesBatch();
  const clearBatch = batch.clear;
  const [inputMode, setInputMode] = useLocalStorageState<'excel' | 'manual'>(LS_INPUT_MODE, {
    parse: (s) => (s === 'manual' ? 'manual' : 'excel'),
    fallback: 'excel',
    serialize: (v) => v,
  });
  const [manualData, setManualData] = useLocalStorageState<ManualData>(LS_MANUAL_DATA, {
    parse: (s) => ({ ...DEFAULT_MANUAL_DATA, ...JSON.parse(s) }),
    fallback: { ...DEFAULT_MANUAL_DATA },
  });

  const [excelFile, setExcelFile] = useState<File | null>(null);
  const [outputDir, setOutputDir] = useLocalStorageState<string>(LS_OUTPUT_DIR, {
    parse: (s) => s,
    fallback: '',
    serialize: (v) => v || null,
  });
  const [formato, setFormato] = useLocalStorageState<'vertical' | 'horizontal'>(LS_FORMATO, {
    parse: (s) => (s === 'horizontal' ? 'horizontal' : 'vertical'),
    fallback: 'vertical',
    serialize: (v) => v,
  });
  const [outputMode, setOutputMode] = useLocalStorageState<OutputMode>(LS_OUTPUT_MODE, {
    parse: (s) => (s === 'consolidado' ? 'consolidado' : 'individual'),
    fallback: 'individual',
    serialize: (v) => v,
  });
  const [isProcessing, setIsProcessing] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [zoom, setZoom] = useLocalStorageState<number>(LS_ZOOM, {
    parse: (s) => (s ? parseInt(s, 10) : 18),
    fallback: 18,
    serialize: (v) => v.toString(),
  });

  const [provider, setProvider] = useLocalStorageState<string>(LS_PROVIDER, {
    parse: (s) => s || 'osm',
    fallback: 'osm',
    serialize: (v) => v,
  });

  const [geocode, setGeocode] = useLocalStorageState<boolean>(LS_GEOCODE, {
    parse: (s) => s === 'true',
    fallback: false,
    serialize: (v) => (v ? 'true' : 'false'),
  });

  const [geocodeCountry, setGeocodeCountry] = useLocalStorageState<string>(LS_GEOCODE_COUNTRY, {
    parse: (s) => s || 'pe',
    fallback: 'pe',
    serialize: (v) => v || 'pe',
  });

  const { apiKeys, setApiKeys, keysConfigured, storageConfidential } = useUbicacionesApiKeys();

  const [customStyles, setCustomStyles] = useLocalStorageState<CustomStyles>(STORAGE_KEY, {
    parse: (s) => deepMergeStyles(DEFAULT_STYLES, JSON.parse(s)),
    fallback: DEFAULT_STYLES,
  });

  const {
    state: { preview, previewLoading, previewError, previewRowIndex, totalFilas },
    actions: {
      setPreviewRowIndex,
      setTotalFilas,
      setPreviewLoading,
      syncParams,
      triggerPreviewFetch,
      schedulePreview,
      scheduleTextPreview,
      scheduleMapPreview,
      scheduleStylePreview,
      scheduleMapRefetch,
      clearPreview,
    },
    refs: { lastParamsRef, prevFormatoRef },
  } = useUbicacionesPreview({
    excelFile,
    inputMode,
    manualData,
    formato,
    outputDir,
    outputMode,
    customStyles,
    provider,
    zoom,
    apiKeys,
    geocode,
    geocodeCountry,
  });

  const lonInputRef = React.useRef<HTMLInputElement>(null);

  const updateStyle = useCallback(
    (updater: (prev: CustomStyles) => CustomStyles) => {
      setCustomStyles((prev) => {
        const next = updater(prev);
        syncParams({ customStyles: next });
        scheduleStylePreview();
        return next;
      });
    },
    [setCustomStyles, syncParams, scheduleStylePreview],
  );

  const updateZoom = useCallback((newZoom: number) => {
    setZoom(newZoom);
    syncParams({ zoom: newZoom });
    scheduleMapRefetch(100);
  }, [setZoom, syncParams, scheduleMapRefetch]);

  const updateProvider = useCallback((newProvider: string) => {
    setProvider(newProvider);
    syncParams({ provider: newProvider });
    if (excelFile || inputMode === 'manual') {
      scheduleMapRefetch(50);
    }
  }, [setProvider, syncParams, excelFile, inputMode, scheduleMapRefetch]);

  const handleApiKeyChange = useCallback((providerId: string, value: string) => {
    setApiKeys((prev) => {
      const next = { ...prev, [providerId]: value };
      syncParams({ apiKeys: next });
      return next;
    });
    scheduleMapRefetch(300);
  }, [setApiKeys, syncParams, scheduleMapRefetch]);

  const updateGeocode = useCallback((enabled: boolean) => {
    setGeocode(enabled);
    syncParams({ geocode: enabled });
    if (!enabled && inputMode === 'manual' && !hasValidCoordinates(manualData.lat, manualData.lon)) {
      clearPreview();
    } else if (excelFile || inputMode === 'manual') {
      scheduleMapRefetch(50);
    }
  }, [setGeocode, syncParams, excelFile, inputMode, manualData, clearPreview, scheduleMapRefetch]);

  const updateGeocodeCountry = useCallback((value: string) => {
    setGeocodeCountry(value);
    syncParams({ geocodeCountry: value });
    if (geocode && (excelFile || inputMode === 'manual')) {
      scheduleMapRefetch(300);
    }
  }, [setGeocodeCountry, syncParams, geocode, excelFile, inputMode, scheduleMapRefetch]);

  function applyRecipe(settings: UbicacionesRecipeSettings) {
    setFormato(settings.formato);
    setOutputMode(settings.outputMode);
    setZoom(settings.zoom);
    setProvider(settings.provider);
    setGeocode(settings.geocode);
    setGeocodeCountry(settings.geocodeCountry);
    setCustomStyles(settings.customStyles);
    syncParams(settings);
    prevFormatoRef.current = settings.formato;
    clearPreview();
    scheduleMapRefetch(50);
  }

  const resetStyles = useCallback(() => {
    setCustomStyles(DEFAULT_STYLES);
    syncParams({ customStyles: DEFAULT_STYLES });
    scheduleStylePreview();
  }, [setCustomStyles, syncParams, scheduleStylePreview]);

  const loadExcelFile = useCallback(
    (file: File) => {
      setExcelFile(file);
      clearBatch();
      setResult(null);
      clearPreview();
      setPreviewRowIndex(0);
      setTotalFilas(0);
      prevFormatoRef.current = formato;
      syncParams({ excelFile: file, previewRowIndex: 0 });
      setPreviewLoading(true);
      triggerPreviewFetch(0);
    },
    [triggerPreviewFetch, formato, clearBatch, clearPreview, setPreviewRowIndex, setTotalFilas, setPreviewLoading, syncParams, prevFormatoRef],
  );

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      loadExcelFile(e.target.files[0]);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file && /\.(xlsx|xls)$/i.test(file.name)) {
      loadExcelFile(file);
    }
  };

  const handleRemoveExcel = () => {
    clearBatch();
    setExcelFile(null);
    syncParams({ excelFile: null, previewRowIndex: 0 });
    clearPreview();
    setResult(null);
    setPreviewRowIndex(0);
    setTotalFilas(0);
  };

  const handleSelectOutputDir = async () => {
    try {
      const result = await api.dialogFolder({
        title: 'Seleccionar carpeta de salida',
        pickOnly: true,
      });
      if (result.folder) {
        setOutputDir(result.folder);
      } else if (result.paths && result.paths.length > 0) {
        setOutputDir(result.paths[0]);
      }
    } catch (err) {
      addToast({ message: errorMessage(err, 'No se pudo seleccionar la carpeta de salida'), type: 'error' });
    }
  };

  const handleGenerate = async () => {
    if (inputMode === 'excel') {
      if (excelFile) batch.review(excelFile, geocode, geocodeCountry);
      return;
    }
    if (!hasValidManualCoords && !manualCanGeocode) {
      setResult({ success: false, error: 'Ingresa latitud y longitud válidas' });
      return;
    }
    if (!outputDir) return;

    setIsProcessing(true);
    setResult(null);

    try {
      if (!window.electronAPI) {
        setResult({ success: false, error: 'API de Antares no disponible.' });
        return;
      }

      const {
        manualData: genManualData,
        formato: genFormato,
        outputDir: genOutputDir,
        outputMode: genOutputMode,
        customStyles: genStyles,
        provider: genProvider,
        zoom: genZoom,
        apiKeys: genApiKeys,
        geocode: genGeocode,
        geocodeCountry: genGeocodeCountry,
      } = lastParamsRef.current;

      const response = await api.generarUbicaciones({
        excelPath: null,
        outputDir: genOutputDir,
        formato: genFormato,
        consolidado: genOutputMode === 'consolidado',
        customStyles: genStyles as Record<string, unknown>,
        provider: genProvider,
        zoom: genZoom,
        api_key: genApiKeys[genProvider] || '',
        manualData: genManualData,
        geocode: genGeocode,
        geocodeCountry: genGeocodeCountry,
      });
      setResult({ success: true, data: response });
    } catch (err: unknown) {
      setResult({ success: false, error: errorMessage(err, 'Error desconocido') });
    } finally {
      setIsProcessing(false);
    }
  };

  function confirmBatch() {
    if (!excelFile || !outputDir) return;
    batch.generate(excelFile, {
      outputDir, formato, consolidado: outputMode === 'consolidado', provider, zoom,
      customStyles: customStyles as Record<string, unknown>, geocode, geocodeCountry,
    });
  }

  const handleManualChange = (field: keyof typeof manualData, value: string) => {
    setResult(null);
    const combinedCoords = field === 'lat' ? parseCombinedCoords(value) : null;
    const next = { ...lastParamsRef.current.manualData, ...(combinedCoords ?? { [field]: value }) };
    setManualData(next);
    syncParams({ manualData: next });
    if (combinedCoords) lonInputRef.current?.focus();

    const validCoordinates = hasValidCoordinates(next.lat, next.lon);
    if (!validCoordinates && !(geocode && hasManualAddress(next))) {
      clearPreview();
      return;
    }
    const isCoordChange = field === 'lat' || field === 'lon';
    if (isCoordChange || (!validCoordinates && field !== 'cod_componente')) {
      clearPreview();
      scheduleMapPreview(Boolean(combinedCoords));
      return;
    }
    scheduleTextPreview();
  };

  const handlePrevRow = () => {
    if (previewRowIndex > 0) {
      const newIndex = previewRowIndex - 1;
      setPreviewRowIndex(newIndex);
      syncParams({ previewRowIndex: newIndex });
      triggerPreviewFetch(newIndex);
    }
  };

  const handleNextRow = () => {
    if (totalFilas > 0 && previewRowIndex < totalFilas - 1) {
      const newIndex = previewRowIndex + 1;
      setPreviewRowIndex(newIndex);
      syncParams({ previewRowIndex: newIndex });
      triggerPreviewFetch(newIndex);
    }
  };

  const hasValidManualCoords = hasValidCoordinates(manualData.lat, manualData.lon);
  const manualCanGeocode = geocode && hasManualAddress(manualData);
  const canGenerate = canStartUbicaciones(
    inputMode, excelFile, batch.busy, hasValidManualCoords, manualCanGeocode, outputDir, isProcessing,
  );
  const showBatch = shouldShowBatch(inputMode, batch.report);
  const folderName = outputDir ? outputDir.split('\\').pop() || outputDir.split('/').pop() : '';

  const hasData = inputMode === 'excel' ? !!excelFile : true;
  function isPreviewLoading() {
    return previewLoading || (
      inputMode === 'manual' && (hasValidManualCoords || manualCanGeocode) && !preview && !previewError
    );
  }

  return (
    <div data-surface="ubicaciones" className="flex h-full overflow-hidden">
      <div data-surface-part="sidebar" className="w-[340px] flex flex-col max-sm:!max-h-none border-r border-[var(--border-subtle)] bg-[var(--bg-base)] overflow-hidden">
        <div className="shrink-0 flex items-center gap-2.5 px-4 h-11 border-b border-[var(--border-subtle)]">
          <MapPin size={16} className="text-[var(--accent-text)] shrink-0" />
          <h2 className="text-md font-semibold text-[var(--text-primary)]">Generador de Ubicaciones</h2>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3">
          <div className="flex flex-col gap-3">

            <section className="flex flex-col gap-1.5">
              <label className="text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)]">
                Origen de Datos
              </label>
              <SegmentedControl
                value={inputMode}
                onChange={(v) => {
                  const nextMode = v as 'excel' | 'manual';
                  clearBatch();
                  setInputMode(nextMode);
                  syncParams({ inputMode: nextMode });
                  setResult(null);
                  clearPreview();
                  if (nextMode === 'excel' && excelFile) {
                    schedulePreview(previewRowIndex);
                  } else if (nextMode === 'manual' && (hasValidManualCoords || manualCanGeocode)) {
                    schedulePreview(0);
                  }
                }}
                options={[
                  { value: 'excel', label: <><FileSpreadsheet size={12} /> Excel</> },
                  { value: 'manual', label: <><PenTool size={12} /> Manual</> },
                ]}
              />

              {inputMode === 'excel' ? (
                excelFile ? (
                  <div className="flex items-center gap-2 rounded-lg border border-[color:color-mix(in_srgb,var(--accent-green)_25%,transparent)] bg-[var(--accent-green)]/[0.06] px-3 py-2 transition mt-1">
                    <CheckCircle2 size={14} className="text-[var(--accent-green)] shrink-0" />
                    <span className="text-xs font-medium text-[var(--text-primary)] truncate flex-1">
                      {excelFile.name}
                    </span>
                    <span className="text-2xs text-[var(--text-muted)] shrink-0">
                      {(excelFile.size / 1024).toFixed(0)} KB
                    </span>
                    <Button variant="none" size="none"
                      onClick={handleRemoveExcel}
                      aria-label="Quitar archivo Excel"
                      className="p-1 rounded-sm text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors shrink-0"
                    >
                      <X size={12} />
                    </Button>
                  </div>
                ) : (
                  <label
                    onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={handleDrop}
                    className={`group flex items-center gap-2.5 py-2 px-3 rounded-lg border-2 border-dashed transition duration-200 cursor-pointer mt-1 ${
                      isDragging
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)]/[0.06] scale-[1.01]'
                        : 'border-[var(--border-medium)] hover:border-[color:color-mix(in_srgb,var(--accent-primary)_50%,transparent)] hover:bg-[var(--bg-elevated)]'
                    }`}
                  >
                    <FileSpreadsheet
                      size={16}
                      className={`shrink-0 transition-colors ${
                        isDragging
                          ? 'text-[var(--accent-text)]'
                          : 'text-[var(--text-muted)] group-hover:text-[var(--accent-text)]'
                      }`}
                    />
                    <div className="min-w-0">
                      <span className="text-xs font-medium text-[var(--text-secondary)] block leading-tight">
                        Arrastra o haz clic para subir
                      </span>
                      <span className="text-2xs text-[var(--text-muted)] leading-tight">.xlsx, .xls</span>
                    </div>
                    <input type="file" accept=".xlsx,.xls" className="hidden" onChange={handleFileChange} />
                  </label>
                )
              ) : (
                <ManualEntryForm
                  manualData={manualData}
                  onChange={handleManualChange}
                  lonInputRef={lonInputRef}
                  geocodeEnabled={geocode && hasManualAddress(manualData)}
                />
              )}

              <div className="flex flex-col gap-1.5 mt-1">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={geocode}
                    onChange={(e) => updateGeocode(e.target.checked)}
                    className="h-3.5 w-3.5 rounded-sm border-[var(--border-medium)] accent-[var(--accent-primary)]"
                  />
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    Geocodificar direcciones sin coordenadas
                  </span>
                </label>
                {geocode && (
                  <div className="space-y-1 pl-5">
                    <div className="flex items-center gap-2">
                      <label htmlFor="ubicaciones-geocode-country" className="text-2xs font-semibold text-[var(--text-muted)] uppercase shrink-0 tracking-eyebrow">
                        País (ISO)
                      </label>
                      <input
                        id="ubicaciones-geocode-country"
                        type="text"
                        value={geocodeCountry}
                        onChange={(e) => updateGeocodeCountry(e.target.value)}
                        className="bg-[var(--bg-input)] border border-[var(--border-medium)] rounded-sm text-xs px-2 py-1 text-[var(--text-primary)] w-16 outline-none focus:border-[var(--accent-primary)] transition-colors"
                        placeholder="pe"
                        maxLength={30}
                      />
                    </div>
                    <p className="text-2xs text-[var(--text-muted)] leading-tight">
                      Envía a Nominatim · © OpenStreetMap contributors
                    </p>
                  </div>
                )}
              </div>
            </section>

            <section className="flex flex-col gap-1.5">
              <label className="text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)]">
                Carpeta de Destino
              </label>
              <Button variant="none" size="none"
                onClick={handleSelectOutputDir}
                className={`flex items-center gap-2 w-full rounded-lg border px-3 py-2 text-left transition duration-200 ${
                  outputDir
                    ? 'border-[color:color-mix(in_srgb,var(--accent-green)_25%,transparent)] bg-[var(--accent-green)]/[0.06]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-medium)] hover:bg-[var(--bg-elevated)]'
                }`}
              >
                <Folder
                  size={14}
                  className={`shrink-0 ${outputDir ? 'text-[var(--accent-green)]' : 'text-[var(--text-muted)]'}`}
                />
                <div className="flex flex-col min-w-0 flex-1">
                  <span
                    className={`text-xs font-medium truncate ${
                      outputDir ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {folderName || 'Seleccionar carpeta...'}
                  </span>
                  {outputDir && (
                    <span className="text-2xs text-[var(--text-muted)] truncate">{outputDir}</span>
                  )}
                </div>
              </Button>
            </section>

            <section className="flex flex-col gap-2">
              <div className="flex flex-col gap-1.5">
                <label className="text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)]">
                  Orientación
                </label>
                <SegmentedControl
                  value={formato}
                  onChange={(v) => setFormato(v as 'vertical' | 'horizontal')}
                  options={[
                    { value: 'vertical', label: <>↕ Vertical</> },
                    { value: 'horizontal', label: <>↔ Horizontal</> },
                  ]}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)]">
                  Modo de Salida
                </label>
                <SegmentedControl
                  value={outputMode}
                  onChange={(v) => setOutputMode(v as OutputMode)}
                  options={[
                    { value: 'individual', label: <><Files size={12} /> Individual</> },
                    { value: 'consolidado', label: <><FileOutput size={12} /> Consolidado</> },
                  ]}
                />
              </div>
            </section>

            <UbicacionesRecipe
              settings={{ formato, outputMode, zoom, provider, geocode, geocodeCountry, customStyles }}
              columns={batch.headers}
              disabled={isProcessing || batch.busy}
              onApply={applyRecipe}
            />

            <DesignPanel
              customStyles={customStyles}
              onUpdateStyle={updateStyle}
              provider={provider}
              onProviderChange={updateProvider}
              apiKeys={apiKeys}
              onApiKeyChange={handleApiKeyChange}
              keysConfigured={keysConfigured}
              storageConfidential={storageConfidential}
              zoom={zoom}
              onZoomChange={updateZoom}
              onResetStyles={resetStyles}
            />

          </div>
        </div>

        <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-base)] px-4 py-2">
          <Button className="w-full" disabled={!canGenerate} onClick={handleGenerate}>
            {isProcessing ? (
              <>
                <Loader2 size={14} className="animate-spin" />
                Procesando...
              </>
            ) : (
              <>
                <Upload size={14} />
                {generateLabel(inputMode, outputMode)}
              </>
            )}
          </Button>
        </div>
      </div>

      <div data-surface-part="workspace" className="flex-1 flex flex-col bg-[var(--bg-elevated)] overflow-hidden">
        <BatchStatus busy={batch.busy} error={batch.error} />
        {showBatch ? (
          <UbicacionesBatchPanel batch={batch} onConfirm={confirmBatch} outputReady={Boolean(outputDir)} currentGeocode={geocode} />
        ) : result ? (
          <ResultPanel result={result} outputDir={outputDir} />
        ) : hasData ? (
          <RealPreviewPanel
            preview={preview}
            loading={isPreviewLoading()}
            error={previewError}
            rowIndex={inputMode === 'excel' ? previewRowIndex : 0}
            totalFilas={inputMode === 'excel' ? totalFilas : 1}
            isProcessing={isProcessing}
            onPrev={handlePrevRow}
            onNext={handleNextRow}
            onRefresh={() => triggerPreviewFetch(previewRowIndex)}
            inputMode={inputMode}
            manualData={manualData}
          />
        ) : (
          <EmptyPreviewPanel formato={formato} />
        )}
      </div>
    </div>
  );
};
