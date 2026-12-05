import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ResultPanel } from './UbicacionesView';

const outputDir = 'C:\\salida';

describe('UbicacionesView ResultPanel', () => {
  it('shows the success panel without a fallidos note when none failed', () => {
    render(<ResultPanel result={{ success: true, data: { generados: 5, fallidos: 0, consolidado: false } }} outputDir={outputDir} />);
    expect(screen.getByText('Proceso completado')).toBeInTheDocument();
    expect(screen.getByText('5 PDFs')).toBeInTheDocument();
    expect(screen.queryByText(/omitida/)).not.toBeInTheDocument();
  });

  it('surfaces fallidos as an amber note when some rows failed', () => {
    render(<ResultPanel result={{ success: true, data: { generados: 3, fallidos: 2, consolidado: false } }} outputDir={outputDir} />);
    expect(screen.getByText('3 PDFs')).toBeInTheDocument();
    expect(screen.getByText('2 filas omitidas por error')).toBeInTheDocument();
  });

  it('singularizes the fallidos note for a single failure', () => {
    render(<ResultPanel result={{ success: true, data: { generados: 4, fallidos: 1, consolidado: false } }} outputDir={outputDir} />);
    expect(screen.getByText('1 fila omitida por error')).toBeInTheDocument();
  });

  it('reports rows omitted for invalid coordinates separately from rendering failures', () => {
    render(
      <ResultPanel
        result={{
          success: true,
          data: {
            generados: 3,
            fallidos: 1,
            omitidasSinCoordenadas: 2,
            consolidado: false,
            consolidatedPath: null,
            outputDir,
          },
        }}
        outputDir={outputDir}
      />,
    );
    expect(screen.getByText('3 PDFs')).toBeInTheDocument();
    expect(screen.getByText('1 fila omitida por error')).toBeInTheDocument();
    expect(screen.getByText('2 filas omitidas por falta de coordenadas válidas')).toBeInTheDocument();
  });

  it('does not show a green check when every row failed', () => {
    render(<ResultPanel result={{ success: true, data: { generados: 0, fallidos: 5, consolidado: false } }} outputDir={outputDir} />);
    expect(screen.getByText('Proceso completado con errores')).toBeInTheDocument();
    expect(screen.getByText('0 PDFs')).toBeInTheDocument();
    expect(screen.getByText('5 filas omitidas por error')).toBeInTheDocument();
    expect(screen.queryByText('Proceso completado')).not.toBeInTheDocument();
  });

  it('shows the consolidado wording with page count', () => {
    render(<ResultPanel result={{ success: true, data: { generados: 4, fallidos: 0, consolidado: true } }} outputDir={outputDir} />);
    expect(screen.getByText('1 PDF consolidado')).toBeInTheDocument();
    expect(screen.getByText('4 páginas')).toBeInTheDocument();
  });

  it('shows geocoding failures by row code and reason', () => {
    render(
      <ResultPanel
        result={{
          success: true,
          data: {
            generados: 0,
            fallidos: 0,
            omitidasSinCoordenadas: 2,
            consolidado: true,
            geocodeFailures: [
              { cod_componente: 'UBI-1', motivo: 'missing_address' },
              { cod_componente: 'UBI-2', motivo: 'not_found' },
            ],
          },
        }}
        outputDir={outputDir}
      />,
    );

    expect(screen.getByText('Proceso completado con errores')).toBeInTheDocument();
    expect(screen.getByText('2 direcciones sin resolver')).toBeInTheDocument();
    expect(screen.getByText('0 PDFs')).toBeInTheDocument();
    expect(screen.queryByText('1 PDF consolidado')).not.toBeInTheDocument();
    expect(screen.queryByText(/omitidas por falta de coordenadas/)).not.toBeInTheDocument();
    expect(screen.getByText(/UBI-1: sin dirección.*UBI-2: sin resultado o servicio no disponible/)).toBeInTheDocument();
  });

  it('shows consolidatedPath filename when fallback name was used', () => {
    render(
      <ResultPanel
        result={{
          success: true,
          data: {
            generados: 2,
            fallidos: 0,
            consolidado: true,
            consolidatedPath: 'C:\\salida\\ubicaciones_consolidado_2.pdf',
          },
        }}
        outputDir={outputDir}
      />,
    );
    expect(screen.getByText(/ubicaciones_consolidado_2\.pdf/)).toBeInTheDocument();
  });
});
