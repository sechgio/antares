import type { SpreadsheetSheet } from '../../../api/spreadsheetApi';
import { REPORT_FIELDS } from "../constants";
import { formatExcelSerialDMY } from "../../../utils/excel";
import { isDateColumn } from "../utils";
import {
  matchesRecordId,
  naturalSortFilesByName,
} from "../../../utils/recordMatching";

export interface SheetRows extends SpreadsheetSheet {
  rowCount?: number;
}

export function computeAutoMappings(headers: string[]): {
  mappings: Record<string, string>;
  idColumn: string;
} {
  const mappings: Record<string, string> = {};
  REPORT_FIELDS.forEach((field) => {
    const match = headers.find(
      (h) =>
        h.toLowerCase().includes(field.id) ||
        h.toLowerCase().includes(field.label.toLowerCase()),
    );
    if (match) mappings[field.id] = match;
  });
  return { mappings, idColumn: headers[0] || "" };
}

function columnLetter(index: number): string {
  let column = index + 1;
  let letter = "";
  while (column > 0) {
    column -= 1;
    letter = String.fromCharCode(65 + (column % 26)) + letter;
    column = Math.floor(column / 26);
  }
  return letter;
}

function invalidColumns(headers: string[]): string | null {
  const seen = new Map<string, number>();
  for (const [index, header] of headers.entries()) {
    if (!header) continue;
    const key = header.normalize("NFKC").toLowerCase();
    if (["__proto__", "constructor", "prototype"].includes(key)) {
      return `La columna ${columnLetter(index)} tiene una cabecera reservada en la fila 1: «${header}».`;
    }
    const first = seen.get(key);
    if (first !== undefined) {
      return `Cabecera duplicada «${header}» en la fila 1, columnas ${columnLetter(first)} y ${columnLetter(index)}. Renombra una columna en una copia del Excel y vuelve a importar.`;
    }
    seen.set(key, index);
  }
  return null;
}

function validateColumns(headers: string[]): string | null {
  return headers.every((h) => !h) ? "El archivo no tiene cabeceras válidas" : invalidColumns(headers);
}

export function rowsToRecords(
  rows: unknown[][],
): { headers: string[]; data: Record<string, unknown>[] } | { error: string } {
  if (!rows.length) {
    return { error: "El archivo está vacío o no tiene filas con datos" };
  }
  const headers = (rows[0] ?? []).map((v) => String(v ?? "").trim());
  const columnError = validateColumns(headers);
  if (columnError) return { error: columnError };
  const data = rows.slice(1).map((row) => {
    const obj: Record<string, unknown> = {};
    headers.forEach((h, i) => {
      if (!h) return;
      let cellValue = row[i];
      if (
        isDateColumn(h) &&
        typeof cellValue === "number" &&
        cellValue > 1000 &&
        cellValue < 100000
      ) {
        cellValue = formatExcelSerialDMY(cellValue);
      }
      obj[h] = cellValue;
    });
    return obj;
  });
  if (data.length === 0) {
    return { error: "El archivo no contiene filas de datos" };
  }
  return { headers, data };
}

export function pickSheetToLoad(sheets: SheetRows[]): SheetRows | undefined {
  const rowLen = (s: SheetRows) =>
    s.rows.length > 0 ? s.rows.length : (s.rowCount ?? 0);
  const withData = sheets.filter((s) => rowLen(s) > 1);
  const fallback = sheets.filter((s) => rowLen(s) > 0);
  return withData[0] ?? fallback[0];
}

export function validateNewCustomColumn(
  name: string,
  mapping: string,
  existingNames: string[],
): string | null {
  if (!name.trim()) return "El nombre de la columna es requerido";
  if (!mapping) return "Debe seleccionar una columna del Excel";
  if (existingNames.includes(name.trim().toLowerCase())) {
    return "Ya existe una columna con ese nombre";
  }
  return null;
}

export function filterImagesForRecord(
  images: File[],
  data: Record<string, unknown>[],
  selectedIndex: string,
  idColumn: string,
): File[] {
  if (selectedIndex === "" || !idColumn) return [];
  const idx = Number(selectedIndex);
  if (Number.isNaN(idx) || idx < 0 || idx >= data.length) return [];
  const row = data[idx];
  const recordId = String(row[idColumn] ?? "");
  if (!recordId) return [];

  const seen = new Set<string>();
  return images
    .filter((img) => matchesRecordId(img.name, recordId))
    .filter((img) => {
      if (seen.has(img.name)) return false;
      seen.add(img.name);
      return true;
    })
    .sort(naturalSortFilesByName);
}
