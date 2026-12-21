import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WithHoverTooltip } from "@/components/ui/HoverTooltip";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import {
  CheckCircle,
  AlertCircle,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Image as ImageIcon,
  FileCode,
  Settings,
  Printer,
  Search,
  Table2,
  Download,
  Loader2,
} from "lucide-react";
import { api } from "../../api";
import { useToast } from "../../hooks/useToast";
import { useBackendStatus } from "../../hooks/useBackendStatus";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useLocalStorageState } from "../../hooks/useLocalStorageState";
import { useLiveRef } from "../../hooks/useLiveRef";
import { mapWithConcurrencyLimit } from "../../utils/mapWithConcurrencyLimit";
import { sanitizeHtmlForPdf } from "../../../../shared/html-sanitizer.js";
import AfterFirstPaint from "../layout/AfterFirstPaint";
import TemplatePicker from "./TemplatePicker";
import ReportRecipePanel, { ReportRecipeReview } from "./ReportRecipePanel";
import { readReportRecipe, reconcileReportRecipe, type ReportRecipe } from "./reportRecipe";
import { REPORT_FIELDS } from "./constants";
import { validateTemplateStructure } from "./utils";
import {
  computeAutoMappings,
  filterImagesForRecord,
  pickSheetToLoad,
  rowsToRecords,
  validateNewCustomColumn,
} from "./utils/sheetLogic";
import {
  buildPdfFilename,
  mergeHtmlDocuments,
  selectRowsForPdfExport,
  type PdfExportScope,
} from "./pdfExport";
import { imageToPdfSource, type PdfQuality } from "../../utils/pdfAssets";
import { askPdfSavePath } from "../../utils/deliverRenderedDocument";
import Step from "./Step";
import { usePersistedLogos } from "./usePersistedLogos";
import { useSpillToken } from "./useSpillToken";
import "./template-picker.css";
import Button from "@/components/ui/Button";
import { errorMessage } from "@/utils/errors";

interface TemplateInfo {
  id: string;
  name: string;
  filename: string;
}

interface CustomColumn {
  id: string;
  name: string;
  mappedTo: string;
}

const CUSTOM_COLS_KEY = "antares_preview_custom_columns";
const loadPreviewPanel = () => import("./PreviewPanel");
const PreviewPanel = lazy(loadPreviewPanel);
const DataPreviewModal = lazy(() => import("./DataPreviewModal"));

function isLocalTemplate(template: { name: string } | null, catalogTemplate: string | null) {
  return template !== null && catalogTemplate === null;
}

function hasRecipeSettings(headers: string[], needsReview: boolean) {
  return headers.length > 0 && !needsReview;
}

function exportUnavailable(rowCount: number, loading: boolean, needsReview: boolean) {
  return rowCount === 0 || loading || needsReview;
}

export default function PreviewPanelView() {
  const { addToast } = useToast();
  const { backendState } = useBackendStatus();
  const panelRef = useRef<HTMLIFrameElement>(null);

  const [data, setData] = useState<Record<string, unknown>[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const currentHeaders = useLiveRef(headers);
  const [images, setImages] = useState<File[]>([]);
  const [sheets, setSheets] = useState<
    Array<{ name: string; rows: unknown[][]; rowCount?: number }>
  >([]);
  const [selectedSheetName, setSelectedSheetName] = useState("");
  const { spillToken, setSpillToken, spillTokenRef, releaseSpillToken } =
    useSpillToken();
  const sheetLoadGenRef = useRef(0);
  const parseGenRef = useRef(0);

  useEffect(
    () => () => {
      parseGenRef.current += 1;
      void releaseSpillToken(spillTokenRef.current);
    },
    [releaseSpillToken],
  );

  const [mappings, setMappings] = useState<Record<string, string>>({});
  const [idColumn, setIdColumn] = useState("");
  const pendingRecipeRef = useRef<ReportRecipe | null>(null);
  const [headingsToReview, setHeadingsToReview] = useState<string[]>([]);
  const [catalogTemplate, setCatalogTemplate] = useState<string | null>(null);
  const mappingNeedsReview = headingsToReview.length > 0;

  const [selectedIndex, setSelectedIndex] = useState("");
  const [searchOrder, setSearchOrder] = useState("");

  const { logoLeft, logoRight, handleLogoUpload } =
    usePersistedLogos((message) => addToast({ message, type: "error" }));

  const [customTemplate, setCustomTemplate] = useState<{
    name: string;
    content: string;
  } | null>(null);
  const [templateStatus, setTemplateStatus] = useState<
    "valid" | "invalid" | null
  >(null);
  const [templateError, setTemplateError] = useState("");
  const [availableTemplates, setAvailableTemplates] = useState<TemplateInfo[]>(
    [],
  );

  const [customColumns, setCustomColumns] = useLocalStorageState<CustomColumn[]>(
    CUSTOM_COLS_KEY,
    {
      parse: (raw) => JSON.parse(raw) as CustomColumn[],
      fallback: [],
    },
  );
  const [showColumnModal, setShowColumnModal] = useState(false);
  const [newColumnName, setNewColumnName] = useState("");
  const [newColumnMapping, setNewColumnMapping] = useState("");
  const [columnError, setColumnError] = useState("");
  const columnDialogRef = useRef<HTMLFormElement>(null);
  const newColumnNameRef = useRef<HTMLInputElement>(null);

  useFocusTrap(columnDialogRef, showColumnModal, newColumnNameRef);

  const [requiresImages, setRequiresImages] = useState(true);

  const [showDataPreview, setShowDataPreview] = useState(false);

  const [isFocusMode, setIsFocusMode] = useState(false);

  const [isPdfLoading, setIsPdfLoading] = useState(false);
  const [pdfLoadingMessage, setPdfLoadingMessage] = useState("");
  const [exportScope, setExportScope] = useState<PdfExportScope>("single");
  const [pdfQuality, setPdfQuality] = useState<PdfQuality>("high");

  const [dragStep2, setDragStep2] = useState(false);
  const [dragStep4, setDragStep4] = useState(false);

  const loadTemplates = useCallback(async () => {
    try {
      const res = await api.templatesList();
      const templates = (res.templates || []).filter(
        (t) =>
          t.source !== "canvas" &&
          !String(t.filename || "").startsWith("canvas:"),
      );
      setAvailableTemplates(templates);
      return templates;
    } catch {
      addToast({ type: "error", message: "No se pudieron actualizar las plantillas." });
      return null;
    }
  }, [addToast]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    loadTemplates().then((templates) => {
      if (cancelled || !templates) return;
      if (templates.length === 0) {
        timer = setTimeout(() => {
          if (!cancelled) void loadTemplates();
        }, 1500);
      }
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [backendState, loadTemplates]);

  const handleTemplateUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.name.endsWith(".html")) {
      setTemplateStatus("invalid");
      setTemplateError("Solo se aceptan archivos .html");
      return;
    }
    try {
      const content = await file.text();
      const validation = validateTemplateStructure(content);
      if (validation.valid) {
        setCatalogTemplate(null);
        setCustomTemplate({ name: file.name, content });
        setTemplateStatus("valid");
        setTemplateError("");
        const lc = content.toLowerCase();
        setRequiresImages(
          lc.includes("report.images") ||
            lc.includes("photo-grid") ||
            lc.includes("panel-fotografico"),
        );
      } else {
        setCatalogTemplate(null);
        setCustomTemplate(null);
        setTemplateStatus("invalid");
        setTemplateError(validation.error);
      }
    } catch {
      setCatalogTemplate(null);
      setCustomTemplate(null);
      setTemplateStatus("invalid");
      setTemplateError("No se pudo leer la plantilla");
    }
  };

  const handleResetTemplate = () => {
    setCatalogTemplate(null);
    setCustomTemplate(null);
    setTemplateStatus(null);
    setTemplateError("");
    setRequiresImages(true);
    const input = document.getElementById("templateInput") as HTMLInputElement;
    if (input) input.value = "";
  };

  const handleBackendTemplateSelect = async (filename: string) => {
    if (!filename) return;
    try {
      const res = await api.templateGet(filename);
      const validation = validateTemplateStructure(res.content);
      if (validation.valid) {
        setCatalogTemplate(filename);
        setCustomTemplate({ name: res.name, content: res.content });
        setTemplateStatus("valid");
        setTemplateError("");
        const lc = res.content.toLowerCase();
        setRequiresImages(
          lc.includes("report.images") ||
            lc.includes("photo-grid") ||
            lc.includes("panel-fotografico"),
        );
      } else {
        setCatalogTemplate(null);
        setCustomTemplate(null);
        setTemplateStatus("invalid");
        setTemplateError(validation.error);
      }
    } catch {
      setTemplateStatus("invalid");
      setTemplateError("Error al cargar la plantilla del servidor");
    }
  };

  const openAgentTemplateRef = useRef(handleBackendTemplateSelect);
  openAgentTemplateRef.current = handleBackendTemplateSelect;
  useEffect(() => {
    const openRequested = () => {
      const id = sessionStorage.getItem('agent:open:previewPanel');
      if (!id || !availableTemplates.length) return;
      sessionStorage.removeItem('agent:open:previewPanel');
      if (availableTemplates.some((template) => template.filename === id)) void openAgentTemplateRef.current(id);
      else addToast({ message: 'La plantilla ya no está disponible', type: 'error' });
    };
    openRequested();
    window.addEventListener('agent:open-module', openRequested);
    return () => window.removeEventListener('agent:open-module', openRequested);
  }, [availableTemplates, addToast]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await parseFile(file);
  };

  const autoMapFields = useCallback((_headers: string[]) => {
    const { mappings, idColumn: fallbackId } = computeAutoMappings(_headers);
    setMappings(mappings);
    setIdColumn((prev) => {
      if (prev && _headers.includes(prev)) return prev;
      return fallbackId;
    });
  }, []);

  const restoreRecipeMappings = useCallback((headings: string[], recipe: ReportRecipe) => {
    const result = reconcileReportRecipe(headings, recipe);
    setMappings(result.mappings);
    setIdColumn(result.idColumn);
    setHeadingsToReview(result.headingsToReview);
  }, []);

  function captureRecipe() {
    return readReportRecipe({
      version: 1,
      template: catalogTemplate,
      idColumn,
      mappings,
      requiresImages,
      exportScope,
      pdfQuality,
    });
  }

  async function applyReportRecipe(recipe: ReportRecipe) {
    let restored: typeof customTemplate = null;
    if (recipe.template) {
      if (!availableTemplates.some((item) => item.filename === recipe.template)) {
        throw new Error("La plantilla guardada ya no está disponible en el catálogo.");
      }
      const data = await api.templateGet(recipe.template);
      const validation = validateTemplateStructure(data.content);
      if (!validation.valid) throw new Error(validation.error || "No se pudo recuperar la plantilla guardada.");
      restored = { name: data.name, content: data.content };
    }
    pendingRecipeRef.current = recipe;
    setCatalogTemplate(recipe.template);
    setCustomTemplate(restored);
    setTemplateStatus(restored ? "valid" : null);
    setTemplateError("");
    setRequiresImages(recipe.requiresImages);
    setExportScope(recipe.exportScope);
    setPdfQuality(recipe.pdfQuality);
    if (currentHeaders.current.length > 0) restoreRecipeMappings(currentHeaders.current, recipe);
  }

  const clearSheetData = useCallback(() => {
    setHeaders([]);
    setData([]);
    setHeadingsToReview([]);
    setSelectedIndex("");
    setShowDataPreview(false);
  }, []);

  const loadSheetData = useCallback(
    (sheet: { name: string; rows: unknown[][] }) => {
      const result = rowsToRecords(sheet.rows);
      if ("error" in result) {
        addToast({ message: `Hoja «${sheet.name}»: ${result.error}`, type: "error" });
        return false;
      }
      setHeaders(result.headers);
      setData(result.data);
      const recipe = pendingRecipeRef.current;
      if (recipe) {
        pendingRecipeRef.current = null;
        restoreRecipeMappings(result.headers, recipe);
      } else {
        autoMapFields(result.headers);
      }
      setSelectedIndex("");
      setShowDataPreview(true);
      return true;
    },
    [addToast, autoMapFields, restoreRecipeMappings],
  );

  const fetchSheetRows = useCallback(
    async (token: string, sheetName: string, isCurrent: () => boolean): Promise<unknown[][]> => {
      const rows: unknown[][] = [];
      let offset = 0;
      for (;;) {
        const page = await api.spreadsheetGetRows({
          result_file_token: token,
          sheet: sheetName,
          offset,
          limit: 2000,
        });
        rows.push(...page.rows);
        if (!page.has_more || !isCurrent()) break;
        offset += page.rows.length;
        await new Promise<void>((r) => setTimeout(r, 0));
      }
      return rows;
    },
    [],
  );

  const handleSheetChange = useCallback(
    async (nextName: string) => {
      clearSheetData();
      setSelectedSheetName(nextName);
      const gen = ++sheetLoadGenRef.current;
      let sh = sheets.find((s) => s.name === nextName);
      if (spillToken) {
        setSheets((prev) =>
          prev.map((s) =>
            s.name === nextName || s.rows.length === 0 ? s : { ...s, rows: [] },
          ),
        );
      }
      if (sh && sh.rows.length === 0 && spillToken) {
        try {
          const rows = await fetchSheetRows(spillToken, nextName, () => gen === sheetLoadGenRef.current);
          if (gen !== sheetLoadGenRef.current) return;
          sh = { ...sh, rows, rowCount: rows.length };
          setSheets((prev) => prev.map((s) => (
            s.name === nextName ? { ...s, rows: [], rowCount: rows.length } : s
          )));
        } catch (err: unknown) {
          if (gen !== sheetLoadGenRef.current) return;
          const msg = errorMessage(err, String(err));
          addToast({
            message: msg || "No se pudo cargar la hoja",
            type: "error",
          });
          return;
        }
      }
      if (sh) loadSheetData(sh);
    },
    [sheets, spillToken, fetchSheetRows, loadSheetData, clearSheetData, addToast],
  );

  const applyParsedSheets = useCallback(
    (
      allSheets: { name: string; rows: unknown[][]; rowCount?: number }[],
      warnings?: string[],
      spillBacked = false,
    ) => {
      if (!allSheets.length) {
        addToast({
          message: "El archivo está vacío o no tiene hojas",
          type: "error",
        });
        return;
      }
      warnings?.forEach((w) => addToast({ message: w, type: "warning" }));
      const pick = pickSheetToLoad(allSheets);
      const sheetsToStore = spillBacked
        ? allSheets.map((sheet) => ({ ...sheet, rows: [] as unknown[][] }))
        : allSheets;
      if (!pick) {
        addToast({
          message: "El archivo está vacío o no tiene filas con datos",
          type: "error",
        });
        setSheets(sheetsToStore);
        return;
      }
      setSheets(sheetsToStore);
      setSelectedSheetName(pick.name);
      if (pick.rows.length > 0) {
        loadSheetData(pick);
      }
    },
    [addToast, loadSheetData],
  );

  const parseFile = async (file: File) => {
    const parseGen = ++parseGenRef.current;
    const prevSpill = spillTokenRef.current;
    const win = window as unknown as {
      electronAPI?: {
        fileStagedCreate: (n: string, s: number) => Promise<{ token: string }>;
        fileStagedAppend: (
          t: string,
          c: ArrayBuffer | Uint8Array | string,
        ) => Promise<unknown>;
        fileStagedComplete: (t: string) => Promise<{ file_token: string }>;
      };
    };

    if (!win.electronAPI?.fileStagedCreate) {
      addToast({
        message: "Importar Excel requiere la app de escritorio Antares",
        type: "error",
      });
      return;
    }

    ++sheetLoadGenRef.current;
    clearSheetData();
    setSheets([]);
    setSelectedSheetName("");

    let resultSpillToken: string | null = null;
    try {
      const { stageAndParseSpreadsheet } =
        await import("../../utils/spreadsheet");
      const res = await stageAndParseSpreadsheet(file, { hydrate: false });

      resultSpillToken = res.result_file_token || null;
      if (parseGen !== parseGenRef.current) {
        if (resultSpillToken && resultSpillToken !== spillTokenRef.current) {
          void releaseSpillToken(resultSpillToken);
        }
        return;
      }

      if (prevSpill && prevSpill !== resultSpillToken) {
        void releaseSpillToken(prevSpill);
      }

      if (resultSpillToken && res.sheet_meta?.length) {
        const token = resultSpillToken;
        spillTokenRef.current = token;
        setSpillToken(token);
        const stubs = res.sheet_meta.map((m) => ({
          name: m.name,
          rows: [] as unknown[][],
          rowCount: m.rowCount,
        }));
        const pick = pickSheetToLoad(stubs);
        if (!pick) {
          applyParsedSheets(stubs, res.warnings, true);
          return;
        }
        const rows = await fetchSheetRows(token, pick.name, () => parseGen === parseGenRef.current);
        if (parseGen !== parseGenRef.current) {
          if (spillTokenRef.current !== token) void releaseSpillToken(token);
          return;
        }
        const loaded = stubs.map((s) =>
          s.name === pick.name ? { ...s, rows, rowCount: rows.length } : s,
        );
        applyParsedSheets(loaded, res.warnings, true);
        return;
      }

      if (resultSpillToken) void releaseSpillToken(resultSpillToken);
      spillTokenRef.current = null;
      setSpillToken(null);
      applyParsedSheets(res.sheets, res.warnings);
    } catch (err: unknown) {
      if (resultSpillToken && resultSpillToken !== spillTokenRef.current) {
        void releaseSpillToken(resultSpillToken);
      } else if (resultSpillToken && parseGen === parseGenRef.current) {
        spillTokenRef.current = null;
        setSpillToken(null);
        void releaseSpillToken(resultSpillToken);
      }
      if (parseGen !== parseGenRef.current) return;
      const msg = errorMessage(err, String(err));
      addToast({
        message: msg || "No se pudo leer el archivo Excel/CSV",
        type: "error",
      });
    }
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).filter((f) =>
      f.type.startsWith("image/"),
    );
    setImages((prev) => [...prev, ...files]);
  };

  const addCustomColumn = () => {
    const allNames = [
      ...REPORT_FIELDS.map((f) => f.label.toLowerCase()),
      ...customColumns.map((c) => c.name.toLowerCase()),
    ];
    const error = validateNewCustomColumn(
      newColumnName,
      newColumnMapping,
      allNames,
    );
    if (error) {
      setColumnError(error);
      return;
    }

    const newCol: CustomColumn = {
      id: `custom_${Date.now()}`,
      name: newColumnName.trim().toUpperCase(),
      mappedTo: newColumnMapping,
    };
    setCustomColumns((prev) => [...prev, newCol]);
    setMappings((prev) => ({ ...prev, [newCol.id]: newColumnMapping }));
    resetColumnModal();
  };

  const handleCustomColumnKeyDown = (
    event: React.KeyboardEvent<HTMLFormElement>,
  ) => {
    if (event.key === "Escape") {
      event.preventDefault();
      resetColumnModal();
      return;
    }
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    if ((event.target as HTMLElement).tagName !== "INPUT") return;
    event.preventDefault();
    addCustomColumn();
  };

  const removeCustomColumn = (id: string) => {
    setCustomColumns((prev) => prev.filter((c) => c.id !== id));
    setMappings((prev) => {
      const n = { ...prev };
      delete n[id];
      return n;
    });
  };

  const resetColumnModal = () => {
    setShowColumnModal(false);
    setNewColumnName("");
    setNewColumnMapping("");
    setColumnError("");
  };

  const filteredImages = useMemo(
    () => filterImagesForRecord(images, data, selectedIndex, idColumn),
    [selectedIndex, data, idColumn, images],
  );

  const stepStates = useMemo(
    () => [
      !!(logoLeft || logoRight),
      templateStatus === "valid",
      data.length > 0,
      !!idColumn,
      !requiresImages || images.length > 0,
      data.length > 0 && (exportScope === "all" || selectedIndex !== ""),
    ],
    [
      logoLeft,
      logoRight,
      templateStatus,
      data.length,
      idColumn,
      requiresImages,
      images.length,
      exportScope,
      selectedIndex,
    ],
  );
  const completedCount = stepStates.filter(Boolean).length;
  const columnOptions = useMemo(
    () => headers.map((h) => ({ value: h, label: h })),
    [headers],
  );

  const rowOptions = useMemo(
    () =>
      data.map((row, idx) => ({
        value: String(idx),
        label: `${idx + 1}. ${idColumn ? String(row[idColumn]) : `Fila ${idx + 1}`}`,
      })),
    [data, idColumn],
  );

  const canPrevRow = selectedIndex !== "" && parseInt(selectedIndex) > 0;
  const canNextRow =
    selectedIndex !== "" && parseInt(selectedIndex) < data.length - 1;
  const goToPrevRow = () => {
    if (canPrevRow) setSelectedIndex(String(parseInt(selectedIndex) - 1));
  };
  const goToNextRow = () => {
    if (canNextRow) setSelectedIndex(String(parseInt(selectedIndex) + 1));
  };

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "." && e.ctrlKey) {
        e.preventDefault();
        setIsFocusMode((v) => !v);
      }
      if (isFocusMode) {
        if (e.key === "ArrowLeft") goToPrevRow();
        if (e.key === "ArrowRight") goToNextRow();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [isFocusMode, canPrevRow, canNextRow, selectedIndex]);

  const handlePrint = () => {
    const iframe = panelRef.current;
    if (iframe?.contentWindow) iframe.contentWindow.print();
  };

  const handleDownloadPdf = async () => {
    if (exportScope === "single" && selectedIndex === "") {
      addToast({
        message: "Selecciona una fila antes de descargar el PDF.",
        type: "error",
      });
      return;
    }

    try {
      setIsPdfLoading(true);
      const selectedRows = selectRowsForPdfExport({
        data,
        selectedIndex,
        exportScope,
        idColumn,
        requiresImages,
        images,
      });

      if (selectedRows.length === 0) {
        throw new Error(
          exportScope === "all"
            ? "No hay registros con imágenes asociadas para consolidar."
            : "No hay una vista previa lista para exportar.",
        );
      }

      const filename = buildPdfFilename({
        exportScope,
        templateName: customTemplate?.name,
        idValue: selectedRows[0]?.idValue,
      });
      const outputPath = await askPdfSavePath(filename, "Guardar PDF");
      if (!outputPath) return;

      setPdfLoadingMessage(
        exportScope === "all"
          ? `Generando PDF consolidado (${selectedRows.length})...`
          : "Generando PDF...",
      );

      const { renderPreviewHtml } = await loadPreviewPanel();
      const localImagePaths: Record<string, string> = {};
      const documents = await mapWithConcurrencyLimit(
        selectedRows,
        2,
        async (item) => {
          const imageSources = await mapWithConcurrencyLimit(
            item.images,
            4,
            (img, imageIndex) =>
              imageToPdfSource(
                img,
                pdfQuality,
                `row-${item.rowIndex}-img-${imageIndex}`,
              ),
          );
          imageSources.forEach((source) => {
            if (source.token && source.fileToken) {
              localImagePaths[source.token] = source.fileToken;
            }
          });
          return renderPreviewHtml({
            data: item.row,
            images: item.images,
            imageUrls: imageSources.map((source) => source.src),
            mappings,
            logoLeft,
            logoRight,
            customTemplate,
            customColumns,
          });
        },
      );

      const html =
        exportScope === "all"
          ? mergeHtmlDocuments(documents)
          : sanitizeHtmlForPdf(documents[0]);
      const res = await api.htmlToPdf({
        html,
        filename,
        outputPath,
        localImagePaths:
          Object.keys(localImagePaths).length > 0 ? localImagePaths : undefined,
      });
      addToast({
        message: res.saved_path
          ? `PDF guardado: ${res.filename || filename}`
          : "PDF generado correctamente.",
        type: "success",
      });
    } catch (err) {
      const message = errorMessage(err, "No se pudo generar el PDF.");
      addToast({ message, type: "error" });
    } finally {
      setIsPdfLoading(false);
      setPdfLoadingMessage("");
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-y-auto bg-[var(--bg-base)] text-[var(--text-primary)] md:flex-row md:overflow-hidden">
      <aside
        className={`flex min-w-0 shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] transition-[width,opacity] duration-300 md:border-b-0 md:border-r ${isFocusMode ? "hidden md:flex md:w-0 md:overflow-hidden md:border-none md:opacity-0" : "w-full md:w-[340px]"}`}
      >
        <div className="shrink-0 h-11 px-3 flex items-center border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2 w-full">
            <div className="flex-1 flex gap-1" aria-hidden>
              {stepStates.map((done, i) => (
                <span
                  key={i}
                  className={`h-1 flex-1 rounded-full transition-colors duration-300 ${done ? "bg-[var(--accent-green)]" : "bg-[var(--border-medium)]"}`}
                />
              ))}
            </div>
            <span className="text-2xs font-semibold text-[var(--text-muted)] tabular-nums shrink-0 leading-none">
              {completedCount}/6
            </span>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
          <Step
            number="0"
            title="Logos y Cabecera"
            icon={<Settings size={12} />}
            defaultOpen={!!(logoLeft || logoRight)}
            status={stepStates[0] ? "done" : "pending"}
          >
            <div className="grid grid-cols-2 gap-1.5">
              {(["left", "right"] as const).map((side) => {
                const logo = side === "left" ? logoLeft : logoRight;
                const inputId =
                  side === "left" ? "logoLeftInput" : "logoRightInput";
                return (
                  <div
                    key={side}
                    className="border border-dashed border-[var(--border-medium)] h-11 rounded-md flex items-center justify-center cursor-pointer hover:bg-[var(--bg-elevated)] relative overflow-hidden transition-colors"
                    onClick={() => document.getElementById(inputId)?.click()}
                  >
                    {logo ? (
                      <img
                        src={logo}
                        className="h-full object-contain"
                        alt={`Logo ${side}`}
                      />
                    ) : (
                      <span className="text-2xs text-[var(--text-muted)]">
                        {side === "left" ? "Logo Izq" : "Logo Der"}
                      </span>
                    )}
                  </div>
                );
              })}
              <input
                id="logoLeftInput"
                type="file"
                className="sr-only"
                accept="image/*"
                aria-label="Subir logo izquierdo"
                onChange={(e) => {
                  handleLogoUpload(e, "left");
                  e.target.value = "";
                }}
              />
              <input
                id="logoRightInput"
                type="file"
                className="sr-only"
                accept="image/*"
                aria-label="Subir logo derecho"
                onChange={(e) => {
                  handleLogoUpload(e, "right");
                  e.target.value = "";
                }}
              />
            </div>
          </Step>

          <Step
            number="1"
            title="Plantilla"
            icon={<FileCode size={12} />}
            badge={
              templateStatus === "valid" ? (
                <CheckCircle size={12} className="text-[var(--accent-green)]" />
              ) : templateStatus === "invalid" ? (
                <AlertCircle size={12} className="text-[var(--accent-red)]" />
              ) : null
            }
            status={stepStates[1] ? "done" : "pending"}
          >
            <div className="space-y-1.5">
              <label className="block w-full cursor-pointer">
                <div
                  className={`border border-dashed rounded-md py-1.5 px-2 text-center transition-colors text-2xs ${templateStatus === "valid" ? "border-[color:color-mix(in_srgb,var(--accent-green)_50%,transparent)] bg-[color:color-mix(in_srgb,var(--accent-green)_5%,transparent)] text-[var(--accent-green)]" : templateStatus === "invalid" ? "border-[color:color-mix(in_srgb,var(--accent-red)_50%,transparent)] bg-[color:color-mix(in_srgb,var(--accent-red)_5%,transparent)] text-[var(--accent-red)]" : "border-[var(--border-medium)] hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)]"}`}
                >
                  {customTemplate
                    ? customTemplate.name
                    : "Subir Plantilla HTML"}
                </div>
                <input
                  id="templateInput"
                  type="file"
                  className="sr-only"
                  accept=".html"
                  aria-label="Subir plantilla HTML"
                  onChange={(e) => {
                    handleTemplateUpload(e);
                    e.target.value = "";
                  }}
                />
              </label>

              <ReportRecipePanel
                capture={captureRecipe}
                onApply={applyReportRecipe}
                unsupportedTemplate={isLocalTemplate(customTemplate, catalogTemplate)}
                canSave={hasRecipeSettings(headers, mappingNeedsReview)}
                disabled={isPdfLoading}
              />
              <TemplatePicker
                aria-label="Elegir plantilla"
                placeholder={
                  availableTemplates.length === 0
                    ? "Sin plantillas"
                    : "-- Elegir Plantilla --"
                }
                value={catalogTemplate ?? ""}
                options={availableTemplates.map((t) => ({
                  value: t.filename,
                  label: t.name,
                }))}
                onChange={handleBackendTemplateSelect}
              />

              {templateStatus === "invalid" && templateError && (
                <div className="text-2xs text-[var(--accent-red)] px-0.5">
                  ⚠️ {templateError}
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <div
                  className={`flex-1 flex items-center justify-between px-2 py-1 rounded-md text-2xs border ${customTemplate ? "bg-[color:color-mix(in_srgb,var(--accent-green)_5%,transparent)] border-[color:color-mix(in_srgb,var(--accent-green)_20%,transparent)]" : "bg-[var(--bg-elevated)] border-[var(--border-medium)]"}`}
                >
                  <span className="text-[var(--text-muted)]">Activa:</span>
                  <span
                    className={
                      customTemplate
                        ? "text-[var(--accent-green)] font-medium"
                        : "text-[var(--text-muted)]"
                    }
                  >
                    {customTemplate ? customTemplate.name : "Predeterminada"}
                  </span>
                </div>
                {customTemplate && (
                  <WithHoverTooltip
                    label="Usar Plantilla Predeterminada"
                    placement="bottom"
                  >
                    <Button
                      variant="none"
                      size="none"
                      aria-label="Usar plantilla predeterminada"
                      onClick={handleResetTemplate}
                      className="shrink-0 p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors"
                    >
                      <RotateCcw size={12} />
                    </Button>
                  </WithHoverTooltip>
                )}
              </div>

              <div className="flex items-center justify-between px-2 py-1 rounded-md border border-[var(--border-medium)] bg-[var(--bg-elevated)]">
                <div className="flex items-center gap-1.5">
                  <ImageIcon
                    size={12}
                    className={
                      requiresImages
                        ? "text-[var(--text-muted)]"
                        : "text-[var(--accent-yellow)]"
                    }
                  />
                  <span className="text-2xs text-[var(--text-muted)]">
                    Requiere imágenes
                  </span>
                </div>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    aria-label="La plantilla requiere imágenes"
                    checked={requiresImages}
                    onChange={(e) => setRequiresImages(e.target.checked)}
                    className="sr-only peer"
                  />
                  <div className="w-7 h-3.5 bg-[var(--bg-base)] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-[var(--text-on-accent)] after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-[var(--text-primary)] after:rounded-full after:h-2.5 after:w-2.5 after:transition-transform peer-checked:bg-[var(--accent-primary)] border border-[var(--border-medium)]"></div>
                </label>
              </div>
            </div>
          </Step>

          <Step
            number="2"
            title="Datos"
            icon={<FileSpreadsheet size={12} />}
            badge={
              data.length > 0 ? (
                <span className="text-2xs text-[var(--text-muted)] font-medium tabular-nums">
                  {data.length}
                </span>
              ) : null
            }
            status={stepStates[2] ? "done" : "pending"}
          >
            <div className="space-y-1.5">
              <label className="block w-full cursor-pointer">
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragStep2(true);
                  }}
                  onDragEnter={(e) => {
                    e.preventDefault();
                    setDragStep2(true);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node))
                      setDragStep2(false);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragStep2(false);
                    const [file] = Array.from(e.dataTransfer.files || []);
                    if (!file) return;
                    const name = file.name.toLowerCase();
                    if (
                      name.endsWith(".csv") ||
                      name.endsWith(".xlsx") ||
                      name.endsWith(".xls")
                    ) {
                      parseFile(file);
                    }
                  }}
                  className={`border border-dashed rounded-md py-1.5 text-center transition-colors ${dragStep2 ? "border-[var(--accent-primary)] bg-[var(--bg-elevated)]" : "border-[var(--border-medium)] hover:bg-[var(--bg-elevated)]"}`}
                >
                  <span
                    className={`text-2xs ${dragStep2 ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]"}`}
                  >
                    {dragStep2
                      ? "Soltar aquí"
                      : headers.length > 0
                        ? `${data.length} registros cargados`
                        : "Seleccionar Excel / CSV"}
                  </span>
                </div>
                <input
                  type="file"
                  hidden
                  accept=".csv,.xlsx,.xls"
                  onChange={handleFileUpload}
                />
              </label>
              <ReportRecipeReview headings={headingsToReview} onReview={() => setHeadingsToReview([])} />
              {sheets.length > 1 && (
                <div>
                  <label className="block text-[var(--text-muted)] text-2xs mb-0.5 font-semibold uppercase tracking-eyebrow">
                    Hoja
                  </label>
                  <TemplatePicker
                    aria-label="Hoja"
                    placeholder="-- Seleccionar Hoja --"
                    value={selectedSheetName}
                    options={sheets.map((s) => {
                      const n =
                        s.rows.length > 0 ? s.rows.length : (s.rowCount ?? 0);
                      return {
                        value: s.name,
                        label: `${s.name} (${Math.max(0, n - 1)} filas)`,
                      };
                    })}
                    onChange={(v) => {
                      void handleSheetChange(v);
                    }}
                  />
                </div>
              )}
              {data.length > 0 && (
                <Button
                  variant="none"
                  size="none"
                  onClick={() => setShowDataPreview(true)}
                  className="w-full flex items-center justify-center gap-1.5 border border-[var(--border-medium)] hover:border-[var(--text-secondary)] rounded-md py-1 text-center hover:bg-[var(--bg-elevated)] transition text-2xs text-[var(--text-secondary)]"
                >
                  <Table2 size={12} /> Ver Datos
                </Button>
              )}
            </div>
          </Step>

          <AfterFirstPaint fallback={null} immediate={data.length > 0}>
          {() => <>
          <Step
            number="3"
            title="Mapeo de Columnas"
            icon={<Settings size={12} />}
            disabled={headers.length === 0}
            defaultOpen={false}
            status={stepStates[3] ? "done" : "pending"}
          >
            <div className="space-y-1.5">
              <div>
                <label className="block text-[var(--text-muted)] text-2xs mb-0.5 font-semibold uppercase tracking-eyebrow">
                  Columna ID (Clave)
                </label>
                <TemplatePicker
                  aria-label="Columna ID (Clave)"
                  placeholder="-- Seleccionar ID --"
                  value={idColumn}
                  options={columnOptions}
                  onChange={setIdColumn}
                />
              </div>

              <div className="space-y-1 max-h-40 overflow-y-auto pr-0.5">
                {REPORT_FIELDS.map((field) => {
                  const mapped = mappings[field.id] || "";
                  return (
                    <div
                      key={field.id}
                      className="grid grid-cols-[80px_1fr] gap-1.5 items-center"
                    >
                      <span
                        className="text-[var(--text-muted)] text-2xs uppercase font-semibold truncate tracking-eyebrow"
                        title={field.label}
                      >
                        {field.label}
                      </span>
                      <TemplatePicker
                        aria-label={field.label}
                        placeholder="Ignorar"
                        value={mapped}
                        options={columnOptions}
                        onChange={(next) =>
                          setMappings((prev) => ({ ...prev, [field.id]: next }))
                        }
                        triggerClassName={
                          mapped
                            ? "border-l-2 border-l-[var(--accent-green)]"
                            : undefined
                        }
                      />
                    </div>
                  );
                })}

                {customColumns.map((col) => {
                  const mapped = mappings[col.id] ?? col.mappedTo;
                  return (
                    <div
                      key={col.id}
                      className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] gap-1.5 items-center bg-[var(--bg-elevated)] rounded-sm px-1.5 py-0.5"
                    >
                      <span
                        className="text-[var(--text-primary)] text-2xs uppercase font-semibold truncate tracking-eyebrow"
                        title={col.name}
                      >
                        {col.name}
                      </span>
                      <TemplatePicker
                        aria-label={col.name}
                        placeholder="Ignorar"
                        value={mapped}
                        options={columnOptions}
                        onChange={(next) =>
                          setMappings((prev) => ({ ...prev, [col.id]: next }))
                        }
                        triggerClassName={
                          mapped
                            ? "border-l-2 border-l-[var(--accent-primary)]"
                            : undefined
                        }
                      />
                      <WithHoverTooltip label="Eliminar" placement="bottom">
                        <Button
                          variant="none"
                          size="none"
                          aria-label="Eliminar"
                          onClick={() => removeCustomColumn(col.id)}
                          className="text-[var(--accent-red)] hover:opacity-80 text-2xs px-0.5 hover:bg-[color:color-mix(in_srgb,var(--accent-red)_20%,transparent)] rounded-sm transition-colors"
                        >
                          ✕
                        </Button>
                      </WithHoverTooltip>
                    </div>
                  );
                })}
              </div>

              <Button
                variant="none"
                size="none"
                onClick={() => setShowColumnModal(true)}
                className="w-full border border-dashed border-[var(--border-medium)] hover:border-[var(--text-secondary)] text-[var(--text-muted)] hover:text-[var(--text-primary)] rounded-md py-1 text-center hover:bg-[var(--bg-elevated)] transition flex items-center justify-center gap-1.5 text-2xs"
              >
                + Columna Personalizada
              </Button>
            </div>
          </Step>

          <Step
            number="4"
            title={requiresImages ? "Imágenes" : "Imágenes (Opcional)"}
            icon={<ImageIcon size={12} />}
            disabled={!idColumn || !requiresImages}
            badge={
              images.length > 0 ? (
                <span className="text-2xs text-[var(--text-muted)] font-medium tabular-nums">
                  {images.length}
                </span>
              ) : null
            }
            status={stepStates[4] ? "done" : "pending"}
          >
            {requiresImages ? (
              <label className="block w-full cursor-pointer">
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragStep4(true);
                  }}
                  onDragEnter={(e) => {
                    e.preventDefault();
                    setDragStep4(true);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node))
                      setDragStep4(false);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragStep4(false);
                    const dropped = Array.from(
                      e.dataTransfer.files || [],
                    ).filter((f) => f.type.startsWith("image/"));
                    if (dropped.length)
                      setImages((prev) => [...prev, ...dropped]);
                  }}
                  className={`border border-dashed rounded-md py-1.5 text-center transition-colors ${dragStep4 ? "border-[var(--accent-primary)] bg-[var(--bg-elevated)]" : "border-[var(--border-medium)] hover:bg-[var(--bg-elevated)]"}`}
                >
                  <span
                    className={`text-2xs ${dragStep4 ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]"}`}
                  >
                    {dragStep4
                      ? "Soltar aquí"
                      : images.length > 0
                        ? `${images.length} imágenes`
                        : "Subir Carpeta de Fotos"}
                  </span>
                </div>
                <input
                  type="file"
                  className="sr-only"
                  multiple
                  accept="image/*"
                  aria-label="Subir fotos"
                  onChange={(e) => {
                    handleImageUpload(e);
                    e.target.value = "";
                  }}
                />
              </label>
            ) : (
              <div className="border border-dashed border-[var(--border-medium)] rounded-md py-1.5 text-center bg-[var(--bg-elevated)]">
                <span className="text-[var(--text-muted)] text-2xs">
                  No requerido
                </span>
              </div>
            )}
          </Step>

          <Step
            number="5"
            title="Seleccionar y Exportar"
            icon={<Search size={12} />}
            disabled={requiresImages ? images.length === 0 : data.length === 0}
            status={stepStates[5] ? "done" : "pending"}
          >
            <div className="space-y-1.5">
              <div className="relative">
                <Search
                  className="absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
                  size={12}
                />
                <input
                  type="text"
                  placeholder="Buscar orden..."
                  aria-label="Buscar orden"
                  value={searchOrder}
                  onChange={(e) => {
                    const term = e.target.value;
                    setSearchOrder(term);
                    if (term) {
                      const matchIdx = data.findIndex((row, idx) => {
                        const label = idColumn
                          ? String(row[idColumn])
                          : `Fila ${idx + 1}`;
                        return (
                          label.toLowerCase().includes(term.toLowerCase()) ||
                          String(idx + 1).includes(term)
                        );
                      });
                      if (matchIdx !== -1) setSelectedIndex(String(matchIdx));
                    }
                  }}
                  className="w-full pl-7 pr-2 py-1 bg-[var(--bg-elevated)] border border-[var(--border-medium)] rounded-md text-[var(--text-primary)] text-2xs outline-none focus:border-[var(--accent-primary)] placeholder:text-[var(--text-muted)]"
                />
              </div>
              <TemplatePicker
                aria-label="Seleccionar fila"
                placeholder="-- Seleccionar Fila --"
                value={selectedIndex}
                options={rowOptions}
                onChange={setSelectedIndex}
                disabled={exportScope === "all"}
                maxMenuHeight={280}
                direction="down"
                triggerClassName="font-semibold"
              />

              <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-2xs font-medium text-[var(--text-muted)]">
                      Alcance
                    </span>
                    <span className="text-2xs text-[var(--text-muted)]">
                      {exportScope === "all" ? "Consolidado" : "Individual"}
                    </span>
                  </div>
                  <SegmentedControl
                    aria-label="Alcance de exportación"
                    value={exportScope}
                    onChange={setExportScope}
                    options={[
                      { value: "single", label: "Solo actual" },
                      { value: "all", label: `Todo (${data.length})` },
                    ]}
                  />
                </div>

                <div className="space-y-1">
                  <span className="text-2xs font-medium text-[var(--text-muted)]">
                    Calidad
                  </span>
                  <SegmentedControl
                    aria-label="Calidad del PDF"
                    value={pdfQuality}
                    onChange={setPdfQuality}
                    options={[
                      { value: "max", label: "Max" },
                      { value: "high", label: "Buena" },
                      { value: "low", label: "Baja" },
                    ]}
                  />
                </div>

                <div className="space-y-1.5 pt-0.5">
                  <Button
                    variant="none"
                    size="none"
                    onClick={handleDownloadPdf}
                    disabled={
                      (exportScope === "single" && selectedIndex === "") ||
                      exportUnavailable(data.length, isPdfLoading, mappingNeedsReview)
                    }
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent-primary)] py-2 px-3 text-xs font-semibold text-[var(--text-on-accent)] shadow-[0_0_0_1px_color-mix(in_srgb,var(--accent-primary)_40%,transparent)] transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
                  >
                    {isPdfLoading ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Download size={14} />
                    )}
                    {isPdfLoading
                      ? pdfLoadingMessage || "Generando..."
                      : exportScope === "all"
                        ? "PDF Consolidado"
                        : "Descargar PDF"}
                  </Button>
                  <Button
                    variant="none"
                    size="none"
                    onClick={handlePrint}
                    disabled={selectedIndex === "" || exportScope === "all"}
                    className="flex w-full items-center justify-center gap-1.5 rounded-md border border-[var(--border-medium)] bg-[var(--bg-elevated)] py-1.5 text-2xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-active)] hover:text-[var(--text-primary)] disabled:opacity-40"
                  >
                    <Printer size={12} /> Imprimir
                  </Button>
                </div>
              </div>
            </div>
          </Step>
          </>}
          </AfterFirstPaint>
        </div>
      </aside>

      <main className="relative flex h-[65dvh] min-h-80 min-w-0 shrink-0 flex-col overflow-hidden md:h-full md:min-h-0 md:flex-1">
        <AfterFirstPaint fallback={null} immediate={data.length > 0}>
          <PreviewPanel
            ref={panelRef}
            data={selectedIndex !== "" ? data[parseInt(selectedIndex, 10)] : null}
            images={filteredImages}
            mappings={mappings}
            logoLeft={logoLeft}
            logoRight={logoRight}
            customTemplate={customTemplate}
            customColumns={customColumns}
            isFocusMode={isFocusMode}
          />
        </AfterFirstPaint>

        {data.length > 0 && (
          <Suspense fallback={null}>
            <DataPreviewModal
              open={showDataPreview}
              onClose={() => setShowDataPreview(false)}
              data={data}
              headers={headers}
              images={images}
              idColumn={idColumn}
              selectedIndex={selectedIndex}
              onSelectRow={(idx) => setSelectedIndex(String(idx))}
              sheetName={selectedSheetName}
            />
          </Suspense>
        )}

        {showColumnModal && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center animate-fade-in"
            role="presentation"
            style={{
              backgroundColor:
                "color-mix(in srgb, var(--bg-base) 88%, transparent)",
              backdropFilter: "blur(6px)",
            }}
            onClick={(event) => {
              if (event.target === event.currentTarget) resetColumnModal();
            }}
          >
            <form
              ref={columnDialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="preview-column-modal-title"
              tabIndex={-1}
              onSubmit={(event) => {
                event.preventDefault();
                addCustomColumn();
              }}
              onKeyDown={handleCustomColumnKeyDown}
              className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 w-full max-w-md mx-4 shadow-lg animate-scale-in"
            >
              <h3
                id="preview-column-modal-title"
                className="text-[var(--text-primary)] font-semibold text-md mb-4 flex items-center gap-2"
              >
                <span>+</span> Agregar Columna Personalizada
              </h3>
              {columnError && (
                <div className="bg-[color:color-mix(in_srgb,var(--accent-red)_10%,transparent)] border border-[color:color-mix(in_srgb,var(--accent-red)_30%,transparent)] text-[var(--accent-red)] text-xs rounded-lg p-2 mb-3 flex items-center gap-2">
                  <AlertCircle size={14} /> {columnError}
                </div>
              )}
              <div className="space-y-3">
                <div>
                  <label className="block text-[var(--text-secondary)] text-2xs mb-1 font-semibold uppercase tracking-eyebrow">
                    Nombre de la Columna
                  </label>
                  <input
                    ref={newColumnNameRef}
                    type="text"
                    value={newColumnName}
                    onChange={(e) => setNewColumnName(e.target.value)}
                    placeholder="Ej: FECHA CORTE"
                    className="w-full h-8 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
                  />
                </div>
                <div>
                  <label className="block text-[var(--text-secondary)] text-2xs mb-1 font-semibold uppercase tracking-eyebrow">
                    Columna del Excel a Mapear
                  </label>
                  <TemplatePicker
                    aria-label="Columna del Excel a Mapear"
                    placeholder="-- Seleccionar Columna --"
                    value={newColumnMapping}
                    options={columnOptions}
                    onChange={setNewColumnMapping}
                  />
                </div>
              </div>
              <div className="flex gap-3 mt-4">
                <Button
                  variant="none"
                  size="none"
                  onClick={resetColumnModal}
                  className="flex-1 border border-[var(--border-medium)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--text-secondary)] rounded-lg py-2 text-sm transition-colors"
                >
                  Cancelar
                </Button>
                <Button
                  variant="none"
                  size="none"
                  type="submit"
                  className="flex-1 bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] text-[var(--text-on-accent)] rounded-lg py-2 text-sm font-semibold transition-colors"
                >
                  Agregar
                </Button>
              </div>
            </form>
          </div>
        )}

        {isFocusMode && (
          <>
            <Button
              variant="none"
              size="none"
              aria-label={
                canPrevRow
                  ? "Registro anterior"
                  : "Registro anterior (deshabilitado)"
              }
              onClick={goToPrevRow}
              disabled={!canPrevRow}
              className={`fixed left-4 top-1/2 -translate-y-1/2 p-2 transition-colors z-modal ${!canPrevRow ? "text-[var(--text-muted)] opacity-30 cursor-not-allowed" : "text-[var(--accent-text)] hover:opacity-100 opacity-70"}`}
            >
              <ChevronLeft size={64} />
            </Button>
            <Button
              variant="none"
              size="none"
              aria-label={
                canNextRow
                  ? "Registro siguiente"
                  : "Registro siguiente (deshabilitado)"
              }
              onClick={goToNextRow}
              disabled={!canNextRow}
              className={`fixed right-4 top-1/2 -translate-y-1/2 p-2 transition-colors z-modal ${!canNextRow ? "text-[var(--text-muted)] opacity-30 cursor-not-allowed" : "text-[var(--accent-text)] hover:opacity-100 opacity-70"}`}
            >
              <ChevronRight size={64} />
            </Button>
            <div
              className="fixed top-4 right-4 z-modal text-[var(--text-muted)] text-2xs font-mono pointer-events-none select-none px-3 py-1 rounded-full"
              style={{
                backgroundColor:
                  "color-mix(in srgb, var(--bg-base) 40%, transparent)",
              }}
            >
              MODO FOCUS (CTRL + .)
            </div>
            <div
              className="fixed bottom-4 left-1/2 -translate-x-1/2 z-modal text-[var(--text-muted)] text-base font-mono px-4 py-2 rounded-full"
              style={{
                backgroundColor:
                  "color-mix(in srgb, var(--bg-base) 40%, transparent)",
              }}
            >
              {selectedIndex !== ""
                ? `${parseInt(selectedIndex) + 1} / ${data.length}`
                : "Sin registro seleccionado"}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
