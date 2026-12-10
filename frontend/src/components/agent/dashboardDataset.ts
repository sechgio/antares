import type { ChartSpec } from '../../../../shared/chart-spec.js';

type Reading = { day: string; group: string; label: string; value: number };
export type DashboardDataset = {
  measure: string;
  unit: string;
  dimension: string;
  source: string;
  rows: Reading[];
};

const MAX_ROWS = 100;
const MAX_GROUPS = 12;
const formatMonth = new Intl.DateTimeFormat('es', { month: 'short', year: '2-digit', timeZone: 'UTC' });

export function dashboardText(input: unknown, max = 160): input is string {
  return typeof input === 'string' && input.trim().length > 0 && input.length <= max;
}

function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const day = new Date(value);
  return !Number.isNaN(+day) && day.toISOString().slice(0, 10) === value;
}

function parseReading(row: unknown): Reading | null {
  if (!Array.isArray(row) || row.length !== 4) return null;
  const [day, group, label, value] = row as unknown[];
  if (!isDay(day) || !dashboardText(group, 36) || !dashboardText(label, 120)) return null;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    Math.abs(value) > 1e9 ||
    (value !== 0 && Math.abs(value) < 1e-6)
  )
    return null;
  return { day, group: group.trim(), label: label.trim(), value };
}

export function parseDashboardDataset(input: Record<string, unknown>): DashboardDataset | null {
  const { measure, unit, dimension, source, rows } = input;
  if (!dashboardText(measure, 48) || !dashboardText(unit, 28) || !dashboardText(dimension, 40)) return null;
  if (!dashboardText(source) || !Array.isArray(rows) || !rows.length || rows.length > MAX_ROWS) return null;
  const readings: Reading[] = [];
  for (const row of rows as unknown[]) {
    const value = parseReading(row);
    if (!value) return null;
    readings.push(value);
  }
  const groups = new Set(readings.map(({ group }) => group));
  const months = new Set(readings.map(({ day }) => day.slice(0, 7)));
  if (groups.size > MAX_GROUPS || months.size > MAX_GROUPS) return null;
  return { measure, unit, dimension, source, rows: readings };
}

export type DashboardFilters = { from: string; to: string; group: string };
export const NO_DASHBOARD_FILTERS: DashboardFilters = { from: '', to: '', group: '' };

function sumBy(rows: Reading[], key: (row: Reading) => string): Map<string, number> {
  const sums = new Map<string, number>();
  for (const row of rows) {
    const label = key(row);
    sums.set(label, (sums.get(label) ?? 0) + row.value);
  }
  return sums;
}

export function dashboardSnapshot(dataset: DashboardDataset, filters: DashboardFilters) {
  const inPeriod = dataset.rows.filter(
    ({ day }) => (!filters.from || day >= filters.from) && (!filters.to || day <= filters.to),
  );
  const rows = filters.group ? inPeriod.filter(({ group }) => group === filters.group) : inPeriod;
  const total = rows.reduce((sum, { value }) => sum + value, 0);
  const trend = sumBy(rows, ({ day }) => day.slice(0, 7));
  const breakdown = sumBy(rows, ({ group }) => group);
  const months = [...trend.keys()].sort();
  const groups = [...breakdown.keys()].sort((left, right) => breakdown.get(right)! - breakdown.get(left)!);
  const trendChart: ChartSpec = {
    type: months.length === 1 ? 'bar' : 'line',
    title: 'Evolución mensual',
    labels: months.map((month) => formatMonth.format(new Date(month + '-01'))),
    series: [{ name: dataset.unit, data: months.map((month) => trend.get(month)!) }],
  };
  const breakdownChart: ChartSpec = {
    type: 'bar',
    title: 'Desglose por categoría',
    labels: groups,
    series: [{ name: dataset.unit, data: groups.map((group) => breakdown.get(group)!) }],
  };
  return { rows, total, average: rows.length ? total / rows.length : null, trendChart, breakdownChart };
}
