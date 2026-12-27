import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import FlyerCard from "../components/FlyerCard";
import SheetPreview from "../components/SheetPreview";
import { DEFAULT_BRAND, DEFAULT_FOOTER } from "../constants";
import type { FlyerRecord } from "../types";

const mockRecord: FlyerRecord = {
  id: "rec-1",
  distrito: "LOS OLIVOS",
  fecha: "2026-08-25",
  horaInicio: "09:00",
  horaFin: "17:00",
  reservorio: "R-01",
  sector: "Sector 100",
  zonasAfectadas: "Urb. Pro, Av. Alfredo Mendiola",
};

describe("FlyerCard - Footer Images", () => {
  it("renders default footer logos when no custom footer is passed", () => {
    render(<FlyerCard record={mockRecord} brand={DEFAULT_BRAND} />);

    const logoOperativo = screen.getByAltText("Logo operativo") as HTMLImageElement;
    const servicioAgua = screen.getByAltText("Servicio de agua") as HTMLImageElement;

    expect(logoOperativo).toBeInTheDocument();
    expect(logoOperativo.src).toContain(DEFAULT_FOOTER.logoOperativo);

    expect(servicioAgua).toBeInTheDocument();
    expect(servicioAgua.src).toContain(DEFAULT_FOOTER.servicioAgua);
  });

  it("propagates custom footer configuration through SheetPreview", () => {
    const customFooter = {
      logoOperativo: "data:image/png;base64,customOperativoSheet",
      servicioAgua: "data:image/png;base64,customServicioSheet",
    };

    render(
      <SheetPreview
        brand={DEFAULT_BRAND}
        footer={customFooter}
        heading={{ titulo: "Título Test", subtitulo: "Subtítulo Test" }}
        encabezados={{
          limpiezaReservorios: "LIMPIEZA:",
          zonasAfectadas: "Zonas:",
          detalleZonas: "Detalle:",
        }}
        layoutMode="2-up"
        records={[mockRecord]}
      />
    );

    const logosOperativos = screen.getAllByAltText("Logo operativo") as HTMLImageElement[];
    const serviciosAgua = screen.getAllByAltText("Servicio de agua") as HTMLImageElement[];

    expect(logosOperativos.map((logo) => logo.src)).toEqual(Array(2).fill(customFooter.logoOperativo));
    expect(serviciosAgua.map((logo) => logo.src)).toEqual(Array(2).fill(customFooter.servicioAgua));
  });
});

describe("FlyerCard - Bullet Styles", () => {
  const multiLineRecord: FlyerRecord = {
    ...mockRecord,
    zonasAfectadas: "Urb. Los Olivos\nAv. Marañón\nJr. Las Palmeras",
  };

  it("updates the affected zones as the bullet style changes", () => {
    const { rerender } = render(<FlyerCard record={multiLineRecord} brand={DEFAULT_BRAND} />);
    expect(screen.getByText(/Urb\. Los Olivos/).textContent).toBe(multiLineRecord.zonasAfectadas);

    const styles = [
      ["disc", "• Urb. Los Olivos\n• Av. Marañón\n• Jr. Las Palmeras"],
      ["dash", "– Urb. Los Olivos\n– Av. Marañón\n– Jr. Las Palmeras"],
      ["arrow", "▸ Urb. Los Olivos\n▸ Av. Marañón\n▸ Jr. Las Palmeras"],
      ["check", "✓ Urb. Los Olivos\n✓ Av. Marañón\n✓ Jr. Las Palmeras"],
      ["number", "1. Urb. Los Olivos\n2. Av. Marañón\n3. Jr. Las Palmeras"],
      ["none", multiLineRecord.zonasAfectadas],
    ] as const;
    for (const [bulletStyle, expected] of styles) {
      rerender(<FlyerCard record={{ ...multiLineRecord, bulletStyle }} brand={DEFAULT_BRAND} />);
      expect(screen.getByText(/Urb\. Los Olivos/).textContent, bulletStyle).toBe(expected);
    }
  });
});

describe("FlyerCard - Date line", () => {
  const renderSheet = (exportMode = false, record = mockRecord) =>
    render(
      <SheetPreview
        brand={DEFAULT_BRAND}
        heading={{ titulo: "Título Test", subtitulo: "Subtítulo Test" }}
        encabezados={{
          limpiezaReservorios: "LIMPIEZA:",
          zonasAfectadas: "Zonas:",
          detalleZonas: "Detalle:",
        }}
        exportMode={exportMode}
        layoutMode="2-up"
        records={[record]}
      />,
    );

  it("omits the year in the preview date line", () => {
    renderSheet();

    const dateLines = screen.getAllByText(/25 de agosto/);
    expect(dateLines).toHaveLength(2);
    expect(dateLines.every((line) => !line.textContent?.includes("2026"))).toBe(true);
  });

  it("uses septiembre for the ninth month", () => {
    renderSheet(false, { ...mockRecord, fecha: "2026-09-03" });

    const dateLines = screen.getAllByText(/3 de septiembre/);
    expect(dateLines).toHaveLength(2);
    expect(dateLines.every((line) => !line.textContent?.includes("setiembre"))).toBe(true);
  });

  it("omits the year in the export date line", () => {
    renderSheet(true);

    const dateLines = screen.getAllByText(/25 de agosto/);
    expect(dateLines).toHaveLength(2);
    expect(dateLines.every((line) => !line.textContent?.includes("2026"))).toBe(true);
  });
});
