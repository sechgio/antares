import { createParser, isElementNode, type ElementNode, type LibraryJSONSchema } from '@openuidev/lang-core';
import type { ChartSpec } from '../../../../shared/chart-spec.js';
import { parseTablePanel, type TablePanelProps } from './panelSchemas';

import { parseOpenUiChart, OPENUI_CHART_TYPES } from './openUiChartSpec';
import { dashboardText as text, parseDashboardDataset, type DashboardDataset } from './dashboardDataset';

const MAX_SOURCE = 16_384;
const MAX_WIDGETS = 8;
const MAX_ROWS = 100;
const MAX_COLUMNS = 12;

export type DashboardWidget =
  | { kind: 'metric'; label: string; value: string }
  | { kind: 'card'; title: string; eyebrow: string; body: string }
  | { kind: 'table'; props: TablePanelProps }
  | { kind: 'chart'; spec: ChartSpec; unit: string };
export type PrototypeScreen = { title: string; widgets: DashboardWidget[]; choices: string[] };

export type Dashboard = { title: string } & (
  | { kind: 'widgets'; widgets: DashboardWidget[] }
  | { kind: 'dataset'; dataset: DashboardDataset }
  | { kind: 'prototype'; screens: PrototypeScreen[] }
);

const component = (props: Record<string, string>) => ({
  properties: Object.fromEntries(Object.entries(props).map(([name, type]) => [name, { type }])),
  required: Object.keys(props),
});
const chartProps = { title: 'string', unit: 'string', labels: 'array' };
const singleSeries = component({ ...chartProps, values: 'array' });
const schema: LibraryJSONSchema = {
  $defs: {
    Dashboard: component({ title: 'string', items: 'array' }),
    Prototype: component({ screens: 'array' }),
    Screen: component({ title: 'string', items: 'array', choices: 'array' }),
    Explore: component({ measure: 'string', unit: 'string', dimension: 'string', source: 'string', rows: 'array' }),
    Metric: component({ label: 'string', value: 'string' }),
    Card: component({ title: 'string', eyebrow: 'string', body: 'string' }),
    BarChart: singleSeries,
    LineChart: singleSeries,
    PieChart: singleSeries,
    CompareChart: component({ ...chartProps, series: 'array' }),
    Table: component({ title: 'string', columns: 'array', rows: 'array' }),
  },
};

const parser = createParser(schema, 'Dashboard');

function isBoundedLiteral(source: string): boolean {
  if (source.length > MAX_SOURCE || !/^\s*root\s*=\s*Dashboard\s*\(/u.test(source)) return false;
  const outsideStrings = source.replace(/"(?:\\.|[^"\\\r\n])*"/gu, '""');
  const body = outsideStrings.slice(outsideStrings.indexOf('('));
  if (
    /[^\d\s"\-+.eE,()[\]]/u.test(
      body.replace(
        /\b(?:Metric|Card|Table|BarChart|LineChart|PieChart|CompareChart|Explore|Prototype|Screen|null)\b/gu,
        '',
      ),
    )
  )
    return false;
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

function literalElement(value: unknown): value is ElementNode {
  return isElementNode(value) && !value.partial && value.hasDynamicProps === false;
}

function widget(node: unknown): DashboardWidget | null {
  if (!literalElement(node)) return null;
  const { props } = node;
  if (node.typeName === 'Metric' && text(props.label) && text(props.value)) {
    return { kind: 'metric', label: props.label, value: props.value };
  }
  if (node.typeName === 'Card' && text(props.title, 80) && text(props.eyebrow, 32) && text(props.body, 420)) {
    return { kind: 'card', title: props.title, eyebrow: props.eyebrow, body: props.body };
  }
  if (Object.prototype.hasOwnProperty.call(OPENUI_CHART_TYPES, node.typeName)) {
    return parseOpenUiChart(node.typeName as keyof typeof OPENUI_CHART_TYPES, props);
  }
  if (node.typeName !== 'Table') return null;
  const table = parseTable(props);
  return table ? { kind: 'table', props: table } : null;
}

function parsePrototype(items: unknown): PrototypeScreen[] | null {
  if (!Array.isArray(items) || items.length < 2 || items.length > 4) return null;
  const screens: PrototypeScreen[] = [];
  for (const node of items as unknown[]) {
    if (!literalElement(node) || node.typeName !== 'Screen') return null;
    const { title, items: tiles, choices } = node.props;
    if (!text(title, 40) || screens.some((screen) => screen.title === title)) return null;
    if (!Array.isArray(tiles) || !tiles.length || tiles.length > 4) return null;
    if (!Array.isArray(choices) || choices.length > 6 || !choices.every((choice) => text(choice, 48))) return null;
    const widgets = tiles.map(widget);
    if (!widgets.every((item): item is DashboardWidget => item !== null)) return null;
    screens.push({ title, widgets, choices: [...new Set(choices)] });
  }
  return screens;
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
  const first = items[0];
  if (items.length === 1 && literalElement(first) && first.typeName === 'Explore') {
    const dataset = parseDashboardDataset(first.props);
    return dataset ? { kind: 'dataset', title, dataset } : null;
  }
  if (items.length === 1 && literalElement(first) && first.typeName === 'Prototype') {
    const screens = parsePrototype(first.props.screens);
    return screens ? { kind: 'prototype', title, screens } : null;
  }
  const widgets: DashboardWidget[] = [];
  for (const item of items) {
    const value = widget(item);
    if (!value) return null;
    widgets.push(value);
  }
  return { kind: 'widgets', title, widgets };
}
