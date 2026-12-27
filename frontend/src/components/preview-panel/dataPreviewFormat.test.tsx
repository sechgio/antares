import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import {
  getColumnWidthClass,
  isMonospaceColumn,
  renderStatusBadge,
} from "./dataPreviewFormat";

describe("getColumnWidthClass", () => {
  it.each([
    { headers: ["ID", "NIS", "OT", "NRO SUMINISTRO", "SECTOR", "CUADRILLA"], width: "min-w-[96px]" },
    { headers: ["OBSERVACIONES", "DETALLE", "DESCRIPCION"], width: "min-w-[200px] max-w-[360px]" },
    { headers: ["DIRECCION", "UBICACION"], width: "min-w-[180px] max-w-[300px]" },
    { headers: ["ACTIVIDAD", "TRABAJO"], width: "min-w-[180px] max-w-[280px]" },
    { headers: ["ESTADO", "STATUS", "CONTRATA", "LOCALIDAD", "DISTRITO", "CENTRO", "TIPO RED"], width: "min-w-[120px]" },
    { headers: ["FECHA CORTE", "DATE"], width: "min-w-[104px]" },
    { headers: ["UNA_COLUMNA_MUY_LARGA"], width: "min-w-[150px]" },
    { headers: ["MED"], width: "min-w-[110px]" },
  ])("applies $width to $headers", ({ headers, width }) => {
    for (const header of headers) {
      expect(getColumnWidthClass(header), header).toBe(width);
    }
  });
});

describe("isMonospaceColumn", () => {
  it("solo columnas de identificador", () => {
    for (const h of [
      "ID",
      "NIS",
      "OT",
      "NRO OT",
      "CODIGO",
      "SECTOR",
      "CUADRILLA",
    ]) {
      expect(isMonospaceColumn(h)).toBe(true);
    }
    expect(isMonospaceColumn("DIRECCION")).toBe(false);
  });
});

describe("renderStatusBadge", () => {
  it.each([
    { statuses: ["ATENDIDO", "EJECUTADO"], color: "accent-green" },
    { statuses: ["PENDIENTE", "EN CURSO"], color: "accent-yellow" },
    { statuses: ["CANCELADO", "URGENTE"], color: "accent-red" },
    { statuses: ["OTRO"], color: "bg-elevated" },
  ])("uses $color for $statuses", ({ statuses, color }) => {
    const { container } = render(<>{statuses.map(value => <div key={value}>{renderStatusBadge(value)}</div>)}</>);
    const badges = Array.from(container.children);
    expect(badges).toHaveLength(statuses.length);
    for (const [index, badge] of badges.entries()) {
      expect(badge.innerHTML, statuses[index]).toContain(color);
    }
  });

  it("resalta el query dentro del badge", () => {
    const { container } = render(<>{renderStatusBadge("PENDIENTE", "pend")}</>);
    expect(container.querySelector("mark")).toBeTruthy();
  });
});
