import type { ChartSpec } from '../../../../shared/chart-spec.js';
import { dashboardText as text } from './dashboardDataset';

export const OPENUI_CHART_TYPES = {
  BarChart: 'bar',
  LineChart: 'line',
  PieChart: 'pie',
  CompareChart: 'line',
} as const;

export function parseOpenUiChart(kind: keyof typeof OPENUI_CHART_TYPES, input: Record<string, unknown>) {
  const { title, unit, labels, values, series } = input;
  const type = OPENUI_CHART_TYPES[kind];
  if (!text(title) || !text(unit, 28) || !Array.isArray(labels) || !labels.every((label) => text(label, 36)))
    return null;
  if (labels.length < (type === 'bar' ? 1 : 2) || labels.length > (type === 'pie' ? 8 : 12)) return null;
  if (new Set(labels).size !== labels.length) return null;
  const points = (list: unknown): list is number[] =>
    Array.isArray(list) && list.length === labels.length && list.every(chartValue);
  const result: ChartSpec = { type, title, labels, series: [] };
  if (kind === 'CompareChart') {
    if (!Array.isArray(series) || series.length < 2 || series.length > 4) return null;
    for (const entry of series as unknown[]) {
      if (!Array.isArray(entry) || entry.length !== 2 || !text(entry[0], 36) || !points(entry[1])) return null;
      if (result.series.some((item) => item.name === entry[0])) return null;
      result.series.push({ name: entry[0], data: entry[1] });
    }
  } else {
    if (!points(values) || (type === 'pie' && (values.some((v) => v < 0) || !values.some((v) => v > 0)))) return null;
    result.series.push({ name: unit, data: values });
  }
  return { kind: 'chart' as const, unit, spec: result };
}

function chartValue(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    (value === 0 || (Math.abs(value) >= 1e-9 && Math.abs(value) <= 1e12))
  );
}
