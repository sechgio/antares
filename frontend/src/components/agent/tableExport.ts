import type { TablePanelProps } from './panelSchemas';
import { parseChartSpec, MAX_POINTS } from '../../../../shared/chart-spec.js';

type Rows = TablePanelProps['rows'];

export function filteredTotals(props: TablePanelProps, rows: Rows) {
  if (!props.totals || rows.length === props.rows.length) return props.totals;
  if (!rows.length) return;
  const totals = [...props.totals];
  let computed = false;
  for (const [index, total] of totals.entries()) {
    if (typeof total !== 'number') continue;
    const sum = (items: Rows) =>
      items.reduce((v, row) => {
        const n = row[index];
        return v + (n === null ? 0 : typeof n === 'number' ? n : NaN);
      }, 0);
    const all = sum(props.rows);
    if (
      !Number.isFinite(all) ||
      Math.abs(all - total) > Number.EPSILON * props.rows.length * Math.max(1, Math.abs(total))
    )
      return;
    computed = true;
    totals[index] = sum(rows);
  }
  return computed ? totals : undefined;
}

export function tableChart(props: TablePanelProps, rows: Rows) {
  if (!props.chart || !rows.length) return null;
  const { label, value, type, order, valueLabels, alt } = props.chart;
  if (label >= props.columns.length || value >= props.columns.length) return null;
  const column = props.columns[value];
  const totals = new Map<string, number>();
  for (const row of rows) {
    const key = String(row[label] ?? 'Sin dato');
    const amount = row[value];
    if (typeof amount !== 'number') return null;
    const sum = (totals.get(key) ?? 0) + amount;
    if (!Number.isFinite(sum)) return null;
    totals.set(key, sum);
  }
  const points = [...totals];
  if (points.length > MAX_POINTS) {
    const rest = points.splice(MAX_POINTS - 1);
    points.push(['Otros', rest.reduce((sum, [, v]) => sum + v, 0)]);
  }
  return parseChartSpec(
    JSON.stringify({
      type,
      title: props.title,
      source: props.source,
      order,
      alt: rows.length === props.rows.length ? alt : undefined,
      valueLabels: valueLabels ?? points.length <= 12,
      unit: typeof column === 'object' ? column.unit : undefined,
      labels: points.map(([key]) => key),
      series: [{ name: typeof column === 'string' ? column : column?.name, data: points.map(([, v]) => v) }],
    }),
  );
}

export function downloadBlob(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

export function spreadsheetText(value: Rows[number][number]) {
  return typeof value === 'string' && /^\s*[=+@-]/.test(value) ? "'" + value : String(value ?? '');
}

export function csv(rows: Rows) {
  return (
    '\uFEFF' +
    rows
      .map((row) =>
        row
          .map((value) => {
            const safe = spreadsheetText(value);
            return '"' + safe.replaceAll('"', '""') + '"';
          })
          .join(','),
      )
      .join('\r\n')
  );
}

export async function workbook(rows: Rows) {
  const { zipSync, strToU8 } = await import('fflate');
  const ns = 'http://schemas.openxmlformats.org/';
  const sheet = ns + 'spreadsheetml/2006/main';
  const rel = ns + 'officeDocument/2006/relationships';
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const relationship = (kind: string, path: string) =>
    strToU8(
      `<Relationships xmlns="${ns}package/2006/relationships"><Relationship Id="r1" Type="${rel}/${kind}" Target="${path}"/></Relationships>`,
    );
  const body = rows
    .map(
      (row) =>
        '<row>' +
        row
          .map((value) => {
            if (typeof value === 'number') return '<c><v>' + value + '</v></c>';
            const content = String(value ?? '')
              .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
              .replaceAll('&', '&amp;')
              .replaceAll('<', '&lt;')
              .replaceAll('>', '&gt;');
            return '<c t="inlineStr"><is><t xml:space="preserve">' + content + '</t></is></c>';
          })
          .join('') +
        '</row>',
    )
    .join('');
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${ns}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${mime}sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}worksheet+xml"/></Types>`,
    ),
    '_rels/.rels': relationship('officeDocument', 'xl/workbook.xml'),
    'xl/workbook.xml': strToU8(
      `<workbook xmlns="${sheet}" xmlns:r="${rel}"><sheets><sheet name="Datos" sheetId="1" r:id="r1"/></sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': relationship('worksheet', 'worksheets/sheet1.xml'),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet xmlns="${sheet}"><sheetData>${body}</sheetData></worksheet>`),
  });
}
