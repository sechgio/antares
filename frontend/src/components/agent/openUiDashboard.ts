import { createParser, isElementNode, type ElementNode, type LibraryJSONSchema } from '@openuidev/lang-core';
import type { ChartSpec } from '../../../../shared/chart-spec.js';
import { parseTablePanel, type TablePanelProps } from './panelSchemas';

const MAX_SOURCE = 16_384;
const MAX_WIDGETS = 8;
const MAX_ROWS = 100;
const MAX_COLUMNS = 12;

export type DashboardWidget =
  | { kind: 'metric'; label: string; value: string }
  | { kind: 'table'; props: TablePanelProps }
  | { kind: 'chart'; spec: ChartSpec; unit: string };
type Dashboard = { title: string; widgets: DashboardWidget[] };

const component = (props: Record<string, string>) => ({
  properties: Object.fromEntries(Object.entries(props).map(([name, type]) => [name, { type }])),
  required: Object.keys(props),
});
const schema: LibraryJSONSchema = {
  $defs: {
    Dashboard: component({ title: 'string', items: 'array' }),
    Metric: component({ label: 'string', value: 'string' }),
    BarChart: component({ title: 'string', unit: 'string', labels: 'array', values: 'array' }),
    Table: component({ title: 'string', columns: 'array', rows: 'array' }),
  },
};

const parser = createParser(schema, 'Dashboard');

function isBoundedLiteral(source: string): boolean {
  if (source.length > MAX_SOURCE || !/^\s*root\s*=\s*Dashboard\s*\(/u.test(source)) return false;
  const outsideStrings = source.replace(/"(?:\\.|[^"\\\r\n])*"/gu, '""');
  const body = outsideStrings.slice(outsideStrings.indexOf('('));
  if (/[^\d\s"\-+.eE,()[\]]/u.test(body.replace(/\b(?:Metric|Table|BarChart|null)\b/gu, ''))) return false;
  let depth = 0;
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (char === '(' || char === '[') depth += 1;
    if (char === ')' || char === ']') {
      depth -= 1;
      if (depth === 0) return body.slice(i + 1).trim() === '';
    }
    if (depth > 8) return false;
  }
  return false;
}

function text(input: unknown, max = 160): input is string {
  return typeof input === 'string' && input.trim().length > 0 && input.length <= max;
}

function parseTable(input: Record<string, unknown>): TablePanelProps | null {
  if (!text(input.title) || !Array.isArray(input.columns) || input.columns.length > MAX_COLUMNS) return null;
  if (!Array.isArray(input.rows) || input.rows.length > MAX_ROWS) return null;
  const table = parseTablePanel(input);
  if (!table || !table.columns.every((column) => text(column))) return null;
  return table.rows.every(
    (row) => row.length === table.columns.length && row.every((cell) => typeof cell !== 'string' || cell.length <= 500),
  )
    ? table
    : null;
}

function chartValue(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    (value === 0 || (Math.abs(value) >= 1e-9 && Math.abs(value) <= 1e12))
  );
}

function barChart({ title, unit, labels, values }: Record<string, unknown>): DashboardWidget | null {
  if (!text(title) || !text(unit, 28) || !Array.isArray(labels) || !Array.isArray(values)) return null;
  if (!labels.length || labels.length > 12 || labels.length !== values.length) return null;
  if (!labels.every((label) => text(label, 36)) || !values.every(chartValue)) return null;
  return { kind: 'chart', unit, spec: { type: 'bar', title, labels, series: [{ name: unit, data: values }] } };
}

function literalElement(value: unknown): value is ElementNode {
  return isElementNode(value) && !value.partial && value.hasDynamicProps === false;
}

function widget(node: unknown): DashboardWidget | null {
  if (!literalElement(node)) return null;
  const { props } = node;
  if (node.typeName === 'Metric' && text(props.label) && text(props.value)) {
    return { kind: 'metric', label: props.label, value: props.value };
  }
  if (node.typeName === 'BarChart') return barChart(props);
  if (node.typeName !== 'Table') return null;
  const table = parseTable(props);
  return table ? { kind: 'table', props: table } : null;
}

export function parseOpenUiDashboard(source: string): Dashboard | null {
  if (!isBoundedLiteral(source)) return null;
  const { root, meta } = parser.parse(source);
  if (meta.statementCount !== 1 || meta.incomplete || meta.errors.length || !literalElement(root)) return null;
  const { title, items } = root.props;
  if (
    root.typeName !== 'Dashboard' ||
    !text(title) ||
    !Array.isArray(items) ||
    !items.length ||
    items.length > MAX_WIDGETS
  ) {
    return null;
  }
  const widgets: DashboardWidget[] = [];
  for (const item of items) {
    const value = widget(item);
    if (!value) return null;
    widgets.push(value);
  }
  return { title, widgets };
}
