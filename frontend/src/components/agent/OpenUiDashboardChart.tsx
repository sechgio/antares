import { useMemo } from 'react';
import type { ChartSpec } from '../../../../shared/chart-spec.js';
import { DataTable, PeleChart } from './ChatChart';

const DASHBOARD_PLOT = { xyChart: { height: 300, showLegend: false } };

export default function OpenUiDashboardChart({ spec }: { spec: ChartSpec }) {
  // The surrounding region provides the visible heading; keep it in the accessible data table.
  const plot = useMemo(() => ({ ...spec, title: '' }), [spec]);
  return (
    <>
      <PeleChart spec={plot} config={DASHBOARD_PLOT} />
      <DataTable spec={spec} />
    </>
  );
}
