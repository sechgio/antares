import {
  useState,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
} from "react";
import { List } from "react-window";
import { WithHoverTooltip } from "@/components/ui/HoverTooltip";
import {
  Table2,
  Search,
  X,
  Image as ImageIcon,
  ChevronUp,
  ChevronDown,
  ArrowUpDown,
  Check,
  WrapText,
  AlignLeft,
  Info,
  Layers,
  SlidersHorizontal,
  Download,
  Copy,
  PanelRight,
  PanelRightClose,
  RotateCcw,
  CheckCheck,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { buildImagesByRecordId } from "../../utils/recordMatching";
import {
  buildCsvContent,
  buildRowPhotoMap,
  computePhotoStats,
  cycleSort,
  filterAndSortRows,
  toggleHiddenColumn,
} from "./utils/modalRows";
import { normalizePreviewValue } from "./utils";
import Button from "@/components/ui/Button";
import {
  getColumnWidthClass,
  isMonospaceColumn,
  HighlightMatch,
  renderStatusBadge,
} from "./dataPreviewFormat";
import PreviewVirtualRow, { type VirtualRowData } from "./PreviewVirtualRow";

interface DataPreviewModalProps {
  open: boolean;
  onClose: () => void;
  data: Record<string, unknown>[];
  headers: string[];
  images: File[];
  idColumn: string;
  selectedIndex: string;
  onSelectRow: (index: number) => void;
  sheetName?: string;
}

type SortDirection = "asc" | "desc";
type FilterPhotoType = "all" | "with-photos" | "without-photos";
type RowDensity = "compact" | "normal" | "spacious";

export default function DataPreviewModal({
  open,
  onClose,
  data,
  headers,
  images,
  idColumn,
  selectedIndex,
  onSelectRow,
  sheetName,
}: DataPreviewModalProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedQuery = useDebouncedValue(searchQuery, 200);
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<SortDirection>("asc");
  const [photoFilter, setPhotoFilter] = useState<FilterPhotoType>("all");
  const [wrapText, setWrapText] = useState(false);
  const [density, setDensity] = useState<RowDensity>("normal");
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(new Set());
  const [showColumnDropdown, setShowColumnDropdown] = useState(false);
  const [showDetailPane, setShowDetailPane] = useState(false);
  const [columnFilterQuery, setColumnFilterQuery] = useState("");
  const [copiedNotification, setCopiedNotification] = useState<string | null>(
    null,
  );
  const [isFullScreen, setIsFullScreen] = useState(false);

  const [focusedRowIndex, setFocusedRowIndex] = useState<number>(() => {
    const idx = parseInt(selectedIndex, 10);
    return isNaN(idx) ? 0 : idx;
  });

  const searchInputRef = useRef<HTMLInputElement>(null);
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const columnMenuRef = useRef<HTMLDivElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);

  useFocusTrap(modalRef, open && data.length > 0, searchInputRef);

  useEffect(() => {
    const idx = parseInt(selectedIndex, 10);
    if (!isNaN(idx) && idx >= 0 && idx < data.length) {
      setFocusedRowIndex(idx);
    }
  }, [selectedIndex, data.length]);

  useEffect(() => {
    if (!showColumnDropdown) return;
    const onClickOutside = (e: MouseEvent) => {
      if (
        columnMenuRef.current &&
        !columnMenuRef.current.contains(e.target as Node)
      ) {
        setShowColumnDropdown(false);
      }
    };
    window.addEventListener("mousedown", onClickOutside);
    return () => window.removeEventListener("mousedown", onClickOutside);
  }, [showColumnDropdown]);

  const imagesByRecordId = useMemo(
    () =>
      open
        ? buildImagesByRecordId(data as Record<string, string>[], idColumn, images)
        : new Map<string, File[]>(),
    [open, data, idColumn, images],
  );

  const rowPhotoMap = useMemo(
    () => open
      ? buildRowPhotoMap(data, idColumn, imagesByRecordId)
      : new Map<number, { count: number; files: File[] }>(),
    [open, data, idColumn, imagesByRecordId],
  );

  const photoStats = useMemo(
    () => open
      ? computePhotoStats(data, rowPhotoMap)
      : { total: 0, withPhotos: 0, withoutPhotos: 0 },
    [open, data, rowPhotoMap],
  );

  const visibleHeaders = useMemo(() => {
    return headers.filter((h) => !hiddenColumns.has(h));
  }, [headers, hiddenColumns]);

  const filteredAndSortedRows = useMemo(
    () => open
      ? filterAndSortRows({
        data,
        headers,
        rowPhotoMap,
        photoFilter,
        query: debouncedQuery,
        sortCol,
        sortDir,
      })
      : [],
    [open, data, headers, rowPhotoMap, photoFilter, debouncedQuery, sortCol, sortDir],
  );

  const handleHeaderClick = (colKey: string) => {
    const next = cycleSort(sortCol, sortDir, colKey);
    setSortCol(next.sortCol);
    setSortDir(next.sortDir);
  };

  const handleRowClick = useCallback(
    (originalIdx: number) => {
      setFocusedRowIndex(originalIdx);
      onSelectRow(originalIdx);
      onClose();
    },
    [onSelectRow, onClose],
  );

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (showColumnDropdown) {
          setShowColumnDropdown(false);
          return;
        }
        onClose();
        return;
      }

      if (
        document.activeElement === searchInputRef.current &&
        !["ArrowDown", "ArrowUp", "Enter"].includes(e.key)
      ) {
        return;
      }

      if (filteredAndSortedRows.length === 0) return;

      if (e.key === "ArrowDown") {
        e.preventDefault();
        setFocusedRowIndex((prev) => {
          const currentPos = filteredAndSortedRows.findIndex(
            (r) => r.originalIndex === prev,
          );
          const nextPos =
            currentPos === -1
              ? 0
              : Math.min(currentPos + 1, filteredAndSortedRows.length - 1);
          return filteredAndSortedRows[nextPos].originalIndex;
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setFocusedRowIndex((prev) => {
          const currentPos = filteredAndSortedRows.findIndex(
            (r) => r.originalIndex === prev,
          );
          const prevPos = currentPos === -1 ? 0 : Math.max(currentPos - 1, 0);
          return filteredAndSortedRows[prevPos].originalIndex;
        });
      } else if (e.key === "Enter") {
        e.preventDefault();
        const activeItem = filteredAndSortedRows.find(
          (r) => r.originalIndex === focusedRowIndex,
        );
        if (activeItem) {
          onSelectRow(activeItem.originalIndex);
          onClose();
        } else if (filteredAndSortedRows.length > 0) {
          onSelectRow(filteredAndSortedRows[0].originalIndex);
          onClose();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    open,
    onClose,
    filteredAndSortedRows,
    focusedRowIndex,
    onSelectRow,
    showColumnDropdown,
  ]);

  const toggleColumnVisibility = (header: string) => {
    setHiddenColumns((prev) =>
      toggleHiddenColumn(prev, header, headers.length),
    );
  };

  const copyToClipboard = async (text: string, label: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopiedNotification(`${label} copiado`);
        setTimeout(() => setCopiedNotification(null), 2000);
      } else setCopiedNotification('El portapapeles no está disponible');
    } catch {
      setCopiedNotification('No se pudo copiar al portapapeles');
    }
  };

  const exportFilteredToCsv = () => {
    if (filteredAndSortedRows.length === 0) return;
    const csvContent = buildCsvContent(visibleHeaders, filteredAndSortedRows);
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `datos_vista_previa_${sheetName || "export"}_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const VIRTUALIZE_THRESHOLD = 100;
  const ROW_HEIGHT_MAP = { compact: 30, normal: 36, spacious: 44 } as const;
  const virtualRowHeight = ROW_HEIGHT_MAP[density];
  const useVirtual = filteredAndSortedRows.length >= VIRTUALIZE_THRESHOLD;
  const [listHeight, setListHeight] = useState(400);

  useLayoutEffect(() => {
    if (!useVirtual || !open) return;
    const el = tableContainerRef.current;
    if (!el) return;
    const update = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) setListHeight(Math.floor(h));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [useVirtual, open]);

  const currentSelectedOriginalIdx = parseInt(selectedIndex, 10);
  const selectedRecordId =
    idColumn &&
    !isNaN(currentSelectedOriginalIdx) &&
    data[currentSelectedOriginalIdx]
      ? String(data[currentSelectedOriginalIdx][idColumn] ?? "")
      : "";

  const focusedRowData =
    focusedRowIndex >= 0 && focusedRowIndex < data.length
      ? data[focusedRowIndex]
      : null;
  const focusedRowPhotoInfo = rowPhotoMap.get(focusedRowIndex) ?? {
    count: 0,
    files: [],
  };

  const densityPadding =
    density === "compact"
      ? "px-3 py-1 text-xs"
      : density === "spacious"
        ? "px-4 py-3 text-base"
        : "px-3.5 py-2 text-sm";

  const virtualRowProps = useMemo<VirtualRowData>(
    () => ({
      rows: filteredAndSortedRows,
      visibleHeaders,
      selectedIndex,
      focusedRowIndex,
      densityPadding,
      wrapText,
      query: debouncedQuery,
      onSetFocused: setFocusedRowIndex,
      onHandleRowClick: handleRowClick,
    }),
    [
      filteredAndSortedRows,
      visibleHeaders,
      selectedIndex,
      focusedRowIndex,
      densityPadding,
      wrapText,
      debouncedQuery,
      handleRowClick,
    ],
  );

  if (!open || data.length === 0) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 animate-fade-in"
      style={{
        backgroundColor: "color-mix(in srgb, var(--bg-base) 88%, transparent)",
        backdropFilter: "blur(6px)",
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      ref={modalRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="data-preview-modal-title"
    >
      <div
        className={`w-full flex flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] shadow-lg transition-[height,max-width,max-height] duration-200 animate-scale-in ${
          isFullScreen
            ? "h-[96vh] max-w-[98vw]"
            : "h-[90vh] max-h-[940px] max-w-[1500px]"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-surface)_80%,transparent)] px-5 py-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[color:color-mix(in_srgb,var(--accent-primary)_15%,transparent)] text-[var(--accent-text)] border border-[color:color-mix(in_srgb,var(--accent-primary)_30%,transparent)] shadow-sm">
              <Table2 size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h3
                  id="data-preview-modal-title"
                  className="text-md font-semibold tracking-tight text-[var(--text-primary)]"
                >
                  Vista previa de datos
                </h3>
                <span className="inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)]">
                  {data.length} {data.length === 1 ? "registro" : "registros"}
                </span>
                {sheetName && (
                  <span className="hidden sm:inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-0.5 text-xs font-medium text-[var(--text-muted)]">
                    <Layers size={12} /> {sheetName}
                  </span>
                )}
              </div>
              <p className="text-xs text-[var(--text-muted)]">
                {visibleHeaders.length} de {headers.length} columnas visibles
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <div className="relative flex items-center min-w-[210px] sm:min-w-[280px]">
              <Search
                size={14}
                className="pointer-events-none absolute left-2.5 text-[var(--text-muted)]"
              />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar en todas las columnas..."
                aria-label="Buscar en todas las columnas"
                className="h-8 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)] pl-8 pr-7 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition focus:border-[var(--accent-primary)] focus:ring-1 focus:ring-[var(--accent-primary-glow)]"
              />
              {searchQuery && (
                <Button
                  variant="none"
                  size="none"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 rounded-sm p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
                  aria-label="Limpiar búsqueda"
                >
                  <X size={14} />
                </Button>
              )}
            </div>

            <div className="relative" ref={columnMenuRef}>
              <WithHoverTooltip
                label="Configurar columnas visibles"
                placement="bottom"
              >
                <Button
                  variant="none"
                  size="none"
                  onClick={() => setShowColumnDropdown((v) => !v)}
                  className={`flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                    showColumnDropdown || hiddenColumns.size > 0
                      ? "border-[var(--accent-primary)] bg-[color:color-mix(in_srgb,var(--accent-primary)_10%,transparent)] text-[var(--accent-text)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-medium)] hover:text-[var(--text-primary)]"
                  }`}
                  aria-label="Gestionar columnas"
                >
                  <SlidersHorizontal size={14} />
                  <span className="hidden md:inline">Columnas</span>
                  {hiddenColumns.size > 0 && (
                    <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent-primary)] px-1 text-2xs font-semibold text-[var(--text-on-accent)]">
                      {visibleHeaders.length}
                    </span>
                  )}
                </Button>
              </WithHoverTooltip>

              {showColumnDropdown && (
                <div className="absolute right-0 top-full z-50 mt-1.5 w-64 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3 shadow-lg animate-fade-in">
                  <div className="flex items-center justify-between pb-2 border-b border-[var(--border-subtle)]">
                    <span className="text-sm font-semibold text-[var(--text-primary)]">
                      Columnas ({visibleHeaders.length}/{headers.length})
                    </span>
                    <div className="flex gap-1 text-2xs">
                      <Button
                        variant="none"
                        size="none"
                        onClick={() => setHiddenColumns(new Set())}
                        className="text-[var(--accent-text)] hover:underline"
                      >
                        Todas
                      </Button>
                      <span className="text-[var(--text-muted)]">·</span>
                      <Button
                        variant="none"
                        size="none"
                        onClick={() => {
                          const keep = headers.slice(0, 4);
                          setHiddenColumns(
                            new Set(headers.filter((h) => !keep.includes(h))),
                          );
                        }}
                        className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        Básicas
                      </Button>
                    </div>
                  </div>

                  <div className="my-2">
                    <input
                      type="text"
                      value={columnFilterQuery}
                      onChange={(e) => setColumnFilterQuery(e.target.value)}
                      placeholder="Filtrar columna..."
                      aria-label="Filtrar columna"
                      className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
                    />
                  </div>

                  <div className="max-h-52 overflow-y-auto space-y-1 pr-1 pp-data-table-scroll">
                    {headers
                      .filter((h) =>
                        h
                          .toLowerCase()
                          .includes(columnFilterQuery.toLowerCase()),
                      )
                      .map((header) => {
                        const isVisible = !hiddenColumns.has(header);
                        return (
                          <label
                            key={header}
                            className="flex items-center justify-between gap-2 px-2 py-1 rounded-md text-xs hover:bg-[var(--bg-elevated)] cursor-pointer select-none text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            <span className="truncate">{header}</span>
                            <input
                              type="checkbox"
                              checked={isVisible}
                              onChange={() => toggleColumnVisibility(header)}
                              className="rounded-sm border-[var(--border-medium)] accent-[var(--accent-primary)]"
                            />
                          </label>
                        );
                      })}
                  </div>
                </div>
              )}
            </div>

            <div
              className="flex items-center gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5"
              role="group"
              aria-label="Densidad de filas"
            >
              {(
                [
                  { d: "compact", label: "Compacta" },
                  { d: "normal", label: "Normal" },
                  { d: "spacious", label: "Espaciosa" },
                ] as const
              ).map((opt) => (
                <Button
                  variant="none"
                  size="none"
                  key={opt.d}
                  onClick={() => setDensity(opt.d)}
                  className={`h-7 rounded-md px-2.5 text-xs font-medium transition-colors ${
                    density === opt.d
                      ? "bg-[var(--bg-base)] text-[var(--text-primary)] shadow-sm"
                      : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                  }`}
                  aria-label={`Densidad ${opt.label}`}
                  aria-pressed={density === opt.d}
                >
                  {opt.label}
                </Button>
              ))}
            </div>

            <div
              className="flex items-center gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5"
              role="group"
              aria-label="Ajuste de texto"
            >
              <WithHoverTooltip
                label="Texto ajustado a la columna"
                placement="bottom"
              >
                <Button
                  variant="none"
                  size="none"
                  onClick={() => setWrapText(true)}
                  className={`flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${
                    wrapText
                      ? "bg-[var(--bg-base)] text-[var(--text-primary)] shadow-sm"
                      : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                  }`}
                  aria-label="Modo ajustado"
                  aria-pressed={wrapText}
                >
                  <WrapText size={14} />
                  <span className="hidden lg:inline">Ajustado</span>
                </Button>
              </WithHoverTooltip>
              <WithHoverTooltip label="Una línea por celda" placement="bottom">
                <Button
                  variant="none"
                  size="none"
                  onClick={() => setWrapText(false)}
                  className={`flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${
                    !wrapText
                      ? "bg-[var(--bg-base)] text-[var(--text-primary)] shadow-sm"
                      : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                  }`}
                  aria-label="Modo una línea"
                  aria-pressed={!wrapText}
                >
                  <AlignLeft size={14} />
                  <span className="hidden lg:inline">Una línea</span>
                </Button>
              </WithHoverTooltip>
            </div>

            <WithHoverTooltip
              label={
                showDetailPane
                  ? "Ocultar panel de detalle"
                  : "Ver detalle del registro"
              }
              placement="bottom"
            >
              <Button
                variant="none"
                size="none"
                onClick={() => setShowDetailPane((v) => !v)}
                className={`flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                  showDetailPane
                    ? "border-[var(--accent-primary)] bg-[color:color-mix(in_srgb,var(--accent-primary)_10%,transparent)] text-[var(--accent-text)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-medium)] hover:text-[var(--text-primary)]"
                }`}
                aria-label="Alternar panel de detalle"
              >
                {showDetailPane ? (
                  <PanelRightClose size={14} />
                ) : (
                  <PanelRight size={14} />
                )}
                <span className="hidden lg:inline">Detalle</span>
              </Button>
            </WithHoverTooltip>

            <WithHoverTooltip
              label="Descargar tabla filtrada como CSV"
              placement="bottom"
            >
              <Button
                variant="none"
                size="none"
                onClick={exportFilteredToCsv}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-medium)] hover:text-[var(--text-primary)] transition-colors"
                aria-label="Exportar a CSV"
              >
                <Download size={14} />
              </Button>
            </WithHoverTooltip>

            <WithHoverTooltip
              label={isFullScreen ? "Reducir tamaño" : "Pantalla completa"}
              placement="bottom"
            >
              <Button
                variant="none"
                size="none"
                onClick={() => setIsFullScreen((v) => !v)}
                className="hidden sm:flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-medium)] hover:text-[var(--text-primary)] transition-colors"
                aria-label="Alternar pantalla completa"
              >
                {isFullScreen ? (
                  <Minimize2 size={14} />
                ) : (
                  <Maximize2 size={14} />
                )}
              </Button>
            </WithHoverTooltip>

            <WithHoverTooltip
              label="Cerrar vista previa"
              placement="bottom"
              shortcut="Esc"
            >
              <Button
                variant="none"
                size="none"
                onClick={onClose}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-medium)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] transition"
                aria-label="Cerrar vista previa"
              >
                <X size={16} />
              </Button>
            </WithHoverTooltip>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-surface)_40%,transparent)] px-5 py-2">
          <div
            className="flex items-center gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5"
            role="group"
            aria-label="Filtrar por fotos"
          >
            {(
              [
                {
                  f: "all",
                  label: "Todos",
                  count: photoStats.total,
                  icon: null,
                },
                {
                  f: "with-photos",
                  label: "Con fotos",
                  count: photoStats.withPhotos,
                  icon: ImageIcon,
                },
                {
                  f: "without-photos",
                  label: "Sin fotos",
                  count: photoStats.withoutPhotos,
                  icon: null,
                },
              ] as const
            ).map((opt) => (
              <Button
                variant="none"
                size="none"
                key={opt.f}
                onClick={() => setPhotoFilter(opt.f)}
                aria-pressed={photoFilter === opt.f}
                className={`flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${
                  photoFilter === opt.f
                    ? "bg-[var(--bg-base)] text-[var(--text-primary)] shadow-sm"
                    : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                }`}
              >
                {opt.icon && <opt.icon size={12} />}
                <span>{opt.label}</span>
                <span
                  className={`rounded-full px-1.5 text-2xs font-semibold tabular-nums ${
                    photoFilter === opt.f
                      ? "bg-[color:color-mix(in_srgb,var(--accent-primary)_15%,transparent)] text-[var(--accent-text)]"
                      : "bg-[var(--bg-input)] text-[var(--text-muted)]"
                  }`}
                >
                  {opt.count}
                </span>
              </Button>
            ))}
          </div>

          <div className="flex items-center gap-3 text-xs text-[var(--text-muted)]">
            {copiedNotification && (
              <span className="flex items-center gap-1 text-[var(--accent-green)] font-medium animate-fade-in">
                <CheckCheck size={12} /> {copiedNotification}
              </span>
            )}

            {searchQuery && (
              <span>
                Mostrando{" "}
                <strong className="text-[var(--text-primary)]">
                  {filteredAndSortedRows.length}
                </strong>{" "}
                de {data.length} registros
              </span>
            )}

            {sortCol && (
              <Button
                variant="none"
                size="none"
                onClick={() => {
                  setSortCol(null);
                  setSortDir("asc");
                }}
                className="flex items-center gap-1 text-[var(--accent-text)] hover:underline"
              >
                <RotateCcw size={12} /> Quitar orden ({sortCol})
              </Button>
            )}
          </div>
        </div>

        <div className="flex flex-1 min-h-0 overflow-hidden bg-[var(--bg-base)]">
          <div
            ref={tableContainerRef}
            className="pp-data-table-scroll flex-1 overflow-auto select-text relative pb-1"
          >
            {filteredAndSortedRows.length === 0 ? (
              <div className="flex h-64 flex-col items-center justify-center p-6 text-center">
                <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-muted)]">
                  <Search size={24} />
                </div>
                <h4 className="text-md font-semibold text-[var(--text-primary)]">
                  No se encontraron resultados
                </h4>
                <p className="mt-1 max-w-sm text-sm text-[var(--text-muted)]">
                  No hay ningún registro que coincida con los filtros aplicados{" "}
                  {searchQuery && (
                    <span className="font-medium text-[var(--text-primary)]">
                      "{searchQuery}"
                    </span>
                  )}
                  .
                </p>
                <div className="mt-4 flex gap-2">
                  {searchQuery && (
                    <Button
                      variant="none"
                      size="none"
                      onClick={() => setSearchQuery("")}
                      className="rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)] px-3 py-1.5 text-sm text-[var(--text-primary)] hover:border-[var(--accent-primary)] transition-colors"
                    >
                      Limpiar búsqueda
                    </Button>
                  )}
                  {photoFilter !== "all" && (
                    <Button
                      variant="none"
                      size="none"
                      onClick={() => setPhotoFilter("all")}
                      className="rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)] px-3 py-1.5 text-sm text-[var(--text-primary)] hover:border-[var(--accent-primary)] transition-colors"
                    >
                      Ver todos
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <table className="w-full min-w-full border-collapse text-left">
                <thead>
                  <tr className="sticky top-0 z-20 border-b border-[var(--border-medium)] bg-[color:color-mix(in_srgb,var(--bg-elevated)_95%,transparent)] backdrop-blur-md shadow-sm">
                    <th
                      scope="col"
                      aria-sort={sortCol === "#" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                      className="sticky left-0 z-30 w-12 px-3 py-2.5 text-center font-semibold text-2xs uppercase tracking-eyebrow text-[var(--text-secondary)] bg-[color:color-mix(in_srgb,var(--bg-elevated)_95%,transparent)] border-r border-[var(--border-subtle)] cursor-pointer hover:text-[var(--text-primary)] select-none transition-colors"
                      onClick={() => handleHeaderClick("#")}
                      title="Ordenar por número de fila"
                    >
                      <div className="flex items-center justify-center gap-1">
                        <span>#</span>
                        {sortCol === "#" &&
                          (sortDir === "asc" ? (
                            <ChevronUp
                              size={12}
                              className="text-[var(--accent-text)]"
                            />
                          ) : (
                            <ChevronDown
                              size={12}
                              className="text-[var(--accent-text)]"
                            />
                          ))}
                      </div>
                    </th>

                    {visibleHeaders.map((header) => {
                      const isSorted = sortCol === header;
                      return (
                        <th
                          key={header}
                          scope="col"
                          aria-sort={isSorted ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                          onClick={() => handleHeaderClick(header)}
                          className={`group/th px-3.5 py-2.5 font-semibold text-2xs uppercase tracking-eyebrow text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer select-none transition-colors ${getColumnWidthClass(
                            header,
                          )}`}
                          title={`Ordenar por ${header}`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate leading-tight">
                              {header}
                            </span>
                            <span className="shrink-0 text-[var(--text-muted)]">
                              {isSorted ? (
                                sortDir === "asc" ? (
                                  <ChevronUp
                                    size={14}
                                    className="font-semibold text-[var(--accent-text)]"
                                  />
                                ) : (
                                  <ChevronDown
                                    size={14}
                                    className="font-semibold text-[var(--accent-text)]"
                                  />
                                )
                              ) : (
                                <ArrowUpDown
                                  size={12}
                                  className="opacity-0 group-hover/th:opacity-60 transition-opacity"
                                />
                              )}
                            </span>
                          </div>
                        </th>
                      );
                    })}

                    <th
                      scope="col"
                      aria-sort={sortCol === "__fotos__" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                      onClick={() => handleHeaderClick("__fotos__")}
                      className="sticky right-0 z-20 w-28 px-3 py-2.5 text-center font-semibold text-2xs uppercase tracking-eyebrow text-[var(--text-secondary)] bg-[color:color-mix(in_srgb,var(--bg-elevated)_95%,transparent)] border-l border-[var(--border-subtle)] cursor-pointer hover:text-[var(--text-primary)] select-none transition-colors"
                      title="Ordenar por cantidad de fotos vinculadas"
                    >
                      <div className="flex items-center justify-center gap-1.5">
                        <ImageIcon size={14} />
                        <span>Fotos</span>
                        {sortCol === "__fotos__" &&
                          (sortDir === "asc" ? (
                            <ChevronUp
                              size={12}
                              className="text-[var(--accent-text)]"
                            />
                          ) : (
                            <ChevronDown
                              size={12}
                              className="text-[var(--accent-text)]"
                            />
                          ))}
                      </div>
                    </th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {useVirtual ? (
                    <tr>
                      <td colSpan={visibleHeaders.length + 2} className="p-0">
                        <List
                          rowCount={filteredAndSortedRows.length}
                          rowHeight={virtualRowHeight}
                          defaultHeight={listHeight}
                          overscanCount={5}
                          rowComponent={PreviewVirtualRow as never}
                          rowProps={virtualRowProps}
                          style={{ height: listHeight, width: "100%" }}
                          role="list"
                          aria-label="Filas de datos"
                        />
                      </td>
                    </tr>
                  ) : (
                    filteredAndSortedRows.map(
                      ({ row, originalIndex, photoInfo }) => {
                        const isSelected =
                          selectedIndex === String(originalIndex);
                        const isFocused = focusedRowIndex === originalIndex;

                        return (
                          <tr
                            key={originalIndex}
                            tabIndex={0}
                            onClick={() => setFocusedRowIndex(originalIndex)}
                            onDoubleClick={() => handleRowClick(originalIndex)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleRowClick(originalIndex);
                            }}
                            className={`group cursor-pointer transition-colors ${
                              isSelected
                                ? "bg-[color:color-mix(in_srgb,var(--accent-primary)_15%,transparent)] font-medium"
                                : isFocused
                                  ? "bg-[color:color-mix(in_srgb,var(--bg-elevated)_75%,transparent)]"
                                  : "hover:bg-[color:color-mix(in_srgb,var(--accent-primary)_8%,transparent)]"
                            }`}
                          >
                            <td
                              className={`sticky left-0 z-10 px-2 py-2 text-center font-mono text-xs tabular-nums border-r border-[var(--border-subtle)] transition-colors ${
                                isSelected
                                  ? "bg-[var(--bg-base)] font-semibold text-[var(--accent-text)] shadow-[inset_2px_0_0_var(--accent-primary)]"
                                  : isFocused
                                    ? "bg-[var(--bg-elevated)]"
                                    : "bg-[var(--bg-base)] group-hover:bg-[var(--bg-surface)] text-[var(--text-muted)]"
                              }`}
                            >
                              <span
                                className={`inline-flex h-5 w-5 items-center justify-center rounded-sm tabular-nums ${
                                  isSelected
                                    ? "font-semibold text-[var(--accent-text)]"
                                    : isFocused
                                      ? "text-[var(--text-primary)]"
                                      : "text-[var(--text-muted)]"
                                }`}
                              >
                                {originalIndex + 1}
                              </span>
                            </td>

                            {visibleHeaders.map((header) => {
                              const rawValue = row[header];
                              const cellText = normalizePreviewValue(rawValue, "");
                              const isStatusCol =
                                header.toUpperCase().includes("ESTADO") ||
                                header.toUpperCase().includes("STATUS");
                              const isMono = isMonospaceColumn(header);

                              return (
                                <td
                                  key={header}
                                  className={`align-top ${densityPadding} ${
                                    isSelected
                                      ? "text-[var(--text-primary)] font-medium"
                                      : "text-[var(--text-secondary)]"
                                  } ${getColumnWidthClass(header)}`}
                                  title={cellText}
                                >
                                  {isStatusCol && cellText ? (
                                    renderStatusBadge(cellText, debouncedQuery)
                                  ) : (
                                    <div
                                      className={`${
                                        isMono
                                          ? "font-mono text-xs tabular-nums text-[var(--text-primary)]"
                                          : ""
                                      } ${
                                        wrapText
                                          ? "whitespace-normal break-words leading-snug"
                                          : "truncate max-w-xs"
                                      }`}
                                    >
                                      {cellText ? (
                                        <HighlightMatch
                                          text={cellText}
                                          query={debouncedQuery}
                                        />
                                      ) : (
                                        <span className="text-[var(--text-muted)] opacity-50">
                                          —
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </td>
                              );
                            })}

                            <td
                              className={`sticky right-0 z-10 px-3 py-2.5 text-center align-middle border-l border-[var(--border-subtle)] transition-colors ${
                                isSelected
                                  ? "bg-[var(--bg-base)]"
                                  : isFocused
                                    ? "bg-[var(--bg-elevated)]"
                                    : "bg-[var(--bg-base)] group-hover:bg-[var(--bg-surface)]"
                              }`}
                            >
                              {photoInfo.count > 0 ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-[color:color-mix(in_srgb,var(--accent-green)_15%,transparent)] px-2 py-0.5 text-2xs font-semibold text-[var(--accent-green)] whitespace-nowrap">
                                  <ImageIcon size={12} />
                                  {photoInfo.count}
                                </span>
                              ) : (
                                <span className="text-xs text-[var(--text-muted)] opacity-50">
                                  —
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      },
                    )
                  )}
                </tbody>
              </table>
            )}
          </div>

          {showDetailPane && focusedRowData && (
            <aside className="w-80 sm:w-96 border-l border-[var(--border-subtle)] bg-[color:color-mix(in_srgb,var(--bg-surface)_60%,transparent)] flex flex-col overflow-hidden animate-fade-in">
              <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                <div className="flex items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[var(--accent-primary)] font-mono text-sm font-semibold text-[var(--text-on-accent)]">
                    #{focusedRowIndex + 1}
                  </span>
                  <span className="text-base font-semibold text-[var(--text-primary)]">
                    Detalle del Registro
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    variant="none"
                    size="none"
                    onClick={() =>
                      copyToClipboard(
                        JSON.stringify(focusedRowData, null, 2),
                        "Registro JSON",
                      )
                    }
                    className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors"
                    title="Copiar JSON del registro"
                  >
                    <Copy size={14} />
                  </Button>
                  <Button
                    variant="none"
                    size="none"
                    onClick={() => setShowDetailPane(false)}
                    className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors"
                    aria-label="Cerrar panel de detalle"
                  >
                    <X size={16} />
                  </Button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-4 pp-data-table-scroll">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)] flex items-center gap-1.5">
                      <ImageIcon
                        size={14}
                        className="text-[var(--accent-text)]"
                      />
                      Fotos Vinculadas
                    </span>
                    <span
                      className={`text-2xs font-semibold px-2 py-0.5 rounded-full ${
                        focusedRowPhotoInfo.count > 0
                          ? "bg-[color:color-mix(in_srgb,var(--accent-green)_15%,transparent)] text-[var(--accent-green)]"
                          : "bg-[var(--bg-elevated)] text-[var(--text-muted)]"
                      }`}
                    >
                      {focusedRowPhotoInfo.count}{" "}
                      {focusedRowPhotoInfo.count === 1 ? "foto" : "fotos"}
                    </span>
                  </div>

                  {focusedRowPhotoInfo.count > 0 ? (
                    <div className="space-y-1 max-h-32 overflow-y-auto pr-1">
                      {focusedRowPhotoInfo.files.map((file, i) => (
                        <div
                          key={i}
                          className="flex items-center justify-between text-xs text-[var(--text-secondary)] bg-[color:color-mix(in_srgb,var(--bg-elevated)_60%,transparent)] px-2 py-1 rounded-sm"
                        >
                          <span className="truncate font-mono">
                            {file.name}
                          </span>
                          <span className="text-2xs text-[var(--text-muted)] shrink-0 font-mono ml-2">
                            {(file.size / 1024).toFixed(0)} KB
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--text-muted)] italic">
                      No se encontraron fotos que coincidan con el ID de este
                      registro.
                    </p>
                  )}
                </div>

                <div className="space-y-2">
                  <span className="text-2xs font-semibold uppercase tracking-eyebrow text-[var(--text-muted)] block">
                    Campos de Datos
                  </span>
                  {headers.map((header) => {
                    const val = focusedRowData[header];
                    const text = normalizePreviewValue(val, "");
                    return (
                      <div
                        key={header}
                        className="group/field relative rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2.5 hover:border-[var(--border-medium)] transition-colors"
                      >
                        <div className="flex items-center justify-between text-2xs uppercase tracking-eyebrow text-[var(--text-muted)] mb-1 font-semibold">
                          <span className="font-semibold">{header}</span>
                          {text && (
                            <Button
                              variant="none"
                              size="none"
                              onClick={() => copyToClipboard(text, header)}
                              className="opacity-0 group-hover/field:opacity-100 [@media(hover:none)]:opacity-100 group-focus-within/field:opacity-100 p-0.5 rounded-sm text-[var(--text-muted)] hover:text-[var(--text-primary)] transition"
                              title={`Copiar ${header}`}
                            >
                              <Copy size={12} />
                            </Button>
                          )}
                        </div>
                        <div className="text-sm text-[var(--text-primary)] font-medium break-words leading-snug">
                          {text || (
                            <span className="text-[var(--text-muted)] opacity-50 italic">
                              Vacío
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="p-3 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                <Button
                  variant="none"
                  size="none"
                  onClick={() => handleRowClick(focusedRowIndex)}
                  className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] text-[var(--text-on-accent)] text-sm font-semibold transition-colors shadow-sm"
                >
                  <Check size={14} /> Cargar este registro en el visor
                </Button>
              </div>
            </aside>
          )}
        </div>

        <div className="relative z-20 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3 text-xs">
          <div className="flex items-center gap-3 text-[var(--text-secondary)]">
            <span className="flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
              <Info size={14} className="text-[var(--accent-text)]" />
              <span>
                Doble clic en una fila o presiona{" "}
                <kbd className="px-1.5 py-0.5 rounded-sm bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono text-2xs">
                  Enter
                </kbd>{" "}
                para seleccionarla
              </span>
            </span>

            {selectedRecordId && (
              <span className="hidden sm:inline-flex items-center gap-1 rounded-md border border-indigo-500/30 bg-[color:color-mix(in_srgb,var(--accent-primary)_10%,transparent)] px-2 py-0.5 font-medium text-[var(--accent-text)]">
                <Check size={12} />
                Seleccionado: #{currentSelectedOriginalIdx + 1} (
                {selectedRecordId})
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="none"
              size="none"
              onClick={onClose}
              className="rounded-lg border border-[var(--border-medium)] bg-[var(--bg-elevated)] px-4 py-1.5 text-sm font-medium text-[var(--text-secondary)] hover:border-[var(--border-active)] hover:text-[var(--text-primary)] transition-colors"
            >
              Cerrar
            </Button>
            <Button
              variant="none"
              size="none"
              onClick={() => {
                if (focusedRowIndex >= 0 && focusedRowIndex < data.length) {
                  onSelectRow(focusedRowIndex);
                  onClose();
                }
              }}
              className="flex items-center gap-1.5 rounded-lg bg-[var(--accent-primary)] px-4 py-1.5 text-sm font-semibold text-[var(--text-on-accent)] shadow-sm hover:bg-[var(--accent-primary-hover)] transition-colors"
            >
              <Check size={14} />
              Cargar registro #{focusedRowIndex + 1}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
