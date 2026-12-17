import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import PreviewPanel from './PreviewPanel';
import type { TechnicalReport } from './types';
import { createReport } from './reportFixture';

const report = createReport();
report.inspeccion.caja_registro = 'normal';
report.inspeccion.descarga = 'critico';

describe('PreviewPanel', () => {
  it('shows critical checks in red like the exported PDF', () => {
    render(<PreviewPanel report={report} logoLeft={null} logoRight={null} />);

    expect(screen.getByTestId('preview-check-descarga-critico')).toHaveClass('tr-check-critico');
  });

  it('shows SGIO and contractor in the header without logo images', () => {
    render(<PreviewPanel report={report} logoLeft={null} logoRight={null} />);

    expect(screen.queryByAltText('Logo izquierdo')).not.toBeInTheDocument();
    expect(screen.queryByAltText('Logo derecho')).not.toBeInTheDocument();
    expect(screen.getByText('454654001')).toBeInTheDocument();
    expect(screen.getByText('ACCIONA')).toBeInTheDocument();
  });

  it('renders editable title lines in the preview header', () => {
    const reportWithTitle: TechnicalReport = {
      ...report,
      header: {
        ...report.header,
        titulo_linea1: 'Titulo personalizado linea uno',
        titulo_linea2: 'Titulo personalizado linea dos',
      },
    };

    render(<PreviewPanel report={reportWithTitle} logoLeft={null} logoRight={null} />);

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'Titulo personalizado linea unoTitulo personalizado linea dos',
    );
  });

  it('sums valve and basket quantities vertically by diameter in the total row', () => {
    const reportWithTotals: TechnicalReport = {
      ...report,
      valvulas: {
        ...report.valvulas,
        impulsion: { ...report.valvulas.impulsion, '8': 1 },
        aduccion: { ...report.valvulas.aduccion, '10': 1 },
        bypass: { ...report.valvulas.bypass, '10': 1 },
        desague: { ...report.valvulas.desague, '10': 1 },
        diametros: { ...report.valvulas.diametros, '12': 1 },
      },
      canastillas: {
        ...report.canastillas,
        aduccion: { ...report.canastillas.aduccion, '10': 2 },
        succion: { ...report.canastillas.succion, '8': 1 },
        desague: { ...report.canastillas.desague, '14': 1 },
      },
    };

    const { container } = render(<PreviewPanel report={reportWithTotals} logoLeft={null} logoRight={null} />);
    const totalRows = Array.from(container.querySelectorAll('tr')).filter((row) => row.textContent?.includes('TOTAL'));

    expect(totalRows[0]?.textContent).toMatch(/1.*3.*1/);
    expect(totalRows[1]?.textContent).toMatch(/1.*2.*1/);
  });

  it('shows custom medida labels in the measures table', () => {
    const reportWithLabels: TechnicalReport = {
      ...report,
      medidas: {
        ...report.medidas,
        etiqueta_diametro: 'LARGO',
        etiqueta_diametro_interno: 'ANCHO',
        diametro: '12',
        diametro_interno: '8',
      },
    };

    const { container } = render(<PreviewPanel report={reportWithLabels} logoLeft={null} logoRight={null} />);
    const medidasTable = Array.from(container.querySelectorAll('table')).find((table) =>
      table.textContent?.includes('Medidas'),
    );

    expect(medidasTable?.textContent).toContain('LARGO');
    expect(medidasTable?.textContent).toContain('ANCHO');
    expect(medidasTable?.textContent).toContain('12');
    expect(medidasTable?.textContent).toContain('8');
  });

  it('renders logo images in the preview header when provided', () => {
    render(
      <PreviewPanel
        report={report}
        logoLeft="data:image/png;base64,LEFT"
        logoRight="data:image/png;base64,RIGHT"
      />,
    );

    expect(screen.getByAltText('Logo izquierdo')).toHaveAttribute('src', 'data:image/png;base64,LEFT');
    expect(screen.getByAltText('Logo derecho')).toHaveAttribute('src', 'data:image/png;base64,RIGHT');
  });
});
