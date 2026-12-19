import { forwardRef, useLayoutEffect, useRef, useState } from "react";
import FlyerCard from "./FlyerCard";
import type {
  BrandConfig,
  FooterConfig,
  FlyerEncabezados,
  FlyerHeading,
  FlyerRecord,
  LayoutMode,
} from "../types";

interface SheetPreviewProps {
  brand: BrandConfig;
  footer?: FooterConfig;
  heading: FlyerHeading;
  encabezados: FlyerEncabezados;
  exportMode?: boolean;
  layoutMode: LayoutMode;
  records: FlyerRecord[];
}

const PAGE_WIDTH = 1123;

const BLANK_RECORD: FlyerRecord = {
  id: "preview-blank",
  distrito: "",
  fecha: "",
  horaInicio: "",
  horaFin: "",
  reservorio: "",
  sector: "",
  zonasAfectadas: "",
};

const buildPages = (
  records: FlyerRecord[],
  layoutMode: LayoutMode,
  isExport?: boolean,
): FlyerRecord[][] => {
  const copies = layoutMode === "2-up" ? 2 : 3;

  if (isExport) {
    return records.map((record) => Array<FlyerRecord>(copies).fill(record));
  }

  const source = records.length > 0 ? records[0] : BLANK_RECORD;
  return [Array<FlyerRecord>(copies).fill(source)];
};

function previewInnerWidth(container: HTMLDivElement) {
  const styles = getComputedStyle(container);
  const padding = parseFloat(styles.paddingLeft) + parseFloat(styles.paddingRight);
  return Math.max(1, (container.clientWidth || PAGE_WIDTH) - (padding || 0));
}

const SheetPreview = forwardRef<HTMLDivElement, SheetPreviewProps>(
  function SheetPreview(
    { brand, footer, heading, encabezados, exportMode = false, layoutMode, records },
    forwardedRef,
  ) {
    const pages = buildPages(records, layoutMode, exportMode);
    const scale = layoutMode === "2-up" ? 1.46 : 1.07;
    const layoutClassName =
      layoutMode === "2-up" ? "layout-two" : "layout-three";
    const internalRef = useRef<HTMLDivElement | null>(null);
    const [previewScale, setPreviewScale] = useState(1);

    const effectiveRef = exportMode ? forwardedRef : internalRef;

    useLayoutEffect(() => {
      if (exportMode) {
        return;
      }

      const node = internalRef.current;
      const container = node?.parentElement;

      if (!node || !container) {
        return;
      }

      const updateScale = () => {
        const availableWidth = previewInnerWidth(container);
        const nextScale = Math.min(1, availableWidth / PAGE_WIDTH);
        setPreviewScale(Number(nextScale.toFixed(4)));
      };

      updateScale();

      const observer = new ResizeObserver(updateScale);
      observer.observe(container);

      return () => observer.disconnect();
    }, [exportMode, layoutMode, records.length]);

    const stackStyle = exportMode ? undefined : { zoom: previewScale };

    const pageStyle = exportMode
      ? {
          display: "grid" as const,
          gridTemplateColumns:
            layoutMode === "2-up"
              ? "repeat(2, max-content)"
              : "repeat(3, max-content)",
          justifyContent: "space-evenly" as const,
          alignContent: "center" as const,
          width: "1123px",
          height: "794px",
          overflow: "hidden" as const,
        }
      : {
          display: "grid" as const,
          gridTemplateColumns:
            layoutMode === "2-up"
              ? "repeat(2, max-content)"
              : "repeat(3, max-content)",
          justifyContent: "space-evenly" as const,
          alignContent: "center" as const,
          width: "1123px",
          minHeight: "794px",
        };

    const pageClassName = exportMode
      ? `sheet-page ${layoutClassName} is-export`
      : `sheet-page ${layoutClassName} is-preview`;

    return (
      <div
        className={`sheet-preview-stack${exportMode ? " is-export" : ""}`}
        ref={effectiveRef}
        style={stackStyle}
      >
        {pages.map((pageRecords, pageIndex) => (
          <div className="sheet-page-shell" key={`${layoutMode}-${pageIndex}`}>
            <section
              className={pageClassName}
              data-export-page={exportMode ? "true" : undefined}
              style={pageStyle}
            >
              {pageRecords.map((record, copyIndex) => (
                <div
                  className="sheet-flyer-slot"
                  key={`${record.id}-copy-${copyIndex}`}
                >
                  <FlyerCard
                    brand={brand}
                    footer={footer}
                    encabezados={encabezados}
                    heading={heading}
                    record={record}
                    scale={scale}
                  />
                </div>
              ))}
            </section>
          </div>
        ))}
      </div>
    );
  },
);

export default SheetPreview;
