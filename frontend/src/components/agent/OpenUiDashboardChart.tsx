import { useMemo } from 'react';
import type { ChartSpec } from '../../../../shared/chart-spec.js';
import { DataTable, PeleChart } from './ChatChart';

const MULTI_SERIES_PLOT = { xyChart: { height: 300, showLegend: true } };
const DASHBOARD_PLOT = { xyChart: { height: 300, showLegend: false } };

function plotSpec(spec: ChartSpec): ChartSpec {
  if (spec.type !== 'line') return { ...spec, title: '' };
  const values = spec.series.flatMap(({ data }) => data);
  const max = Math.max(...values);
  const min = Math.min(...values);
  // When values are almost identical, a zero-based axis avoids sub-precision tick intervals.
  const nearFlat = max - min < Math.max(Math.abs(max), Math.abs(min)) * 1e-10;
  return { ...spec, title: '', type: nearFlat ? 'bar' : 'line' };
}

export default function OpenUiDashboardChart({ spec }: { spec: ChartSpec }) {
  // The surrounding region provides the visible heading; keep it in the accessible data table.
  const plot = useMemo(() => plotSpec(spec), [spec]);
  return (
    <>
      <PeleChart spec={plot} config={spec.series.length > 1 ? MULTI_SERIES_PLOT : DASHBOARD_PLOT} />
      <DataTable spec={spec} />
    </>
  );
}
