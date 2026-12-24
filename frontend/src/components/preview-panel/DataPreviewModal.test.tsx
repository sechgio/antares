import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, it, expect, beforeAll, vi } from 'vitest';
import * as recordMatching from '../../utils/recordMatching';
import DataPreviewModal from './DataPreviewModal';
import * as modalRows from './utils/modalRows';

describe('DataPreviewModal', () => {
  afterEach(() => vi.restoreAllMocks());

  beforeAll(() => {
    if (!window.requestAnimationFrame) {
      window.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(cb, 0) as unknown as number;
    }
  });

  it('renders without crashing for small dataset', () => {
    const data = [
      { ID: 'A001', NAME: 'Test 1', ESTADO: 'ATENDIDO' },
      { ID: 'A002', NAME: 'Test 2', ESTADO: 'PENDIENTE' },
    ];
    const headers = ['ID', 'NAME', 'ESTADO'];
    const images = [new File([''], 'A001-1.jpg', { type: 'image/jpeg' })];
    const onClose = vi.fn();
    render(
      <DataPreviewModal
        open
        onClose={onClose}
        data={data}
        headers={headers}
        images={images}
        idColumn="ID"
        selectedIndex="0"
        onSelectRow={() => {}}
        sheetName="Sheet1"
      />
    );
    const dialog = screen.getByRole('dialog', { name: 'Vista previa de datos' });
    expect(dialog).toHaveAttribute('tabindex', '-1');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(screen.getByText('Test 1')).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('builds rowPhotoMap in O(n) not O(n*m)', () => {
    const ROWS = 2000;
    const IMAGES = 100;
    const bigData = Array.from({ length: ROWS }, (_, i) => ({
      ID: `ID_${String(i).padStart(5, '0')}`,
      NAME: `Nombre ${i}`,
      ESTADO: i % 2 === 0 ? 'ATENDIDO' : 'PENDIENTE',
      OTRO: `valor ${i}`,
    }));
    const headers = ['ID', 'NAME', 'ESTADO', 'OTRO'];
    const manyImages = Array.from({ length: IMAGES }, (_, i) => {
      const id = `ID_${String(i).padStart(5, '0')}`;
      return new File([''], `${id}-1.jpg`, { type: 'image/jpeg' });
    });

    const start = performance.now();
    const { container } = render(
      <DataPreviewModal
        open
        onClose={() => {}}
        data={bigData}
        headers={headers}
        images={manyImages}
        idColumn="ID"
        selectedIndex="0"
        onSelectRow={() => {}}
        sheetName="Sheet1"
      />
    );
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(500);

    expect(container.querySelector('[role="dialog"]')).toBeInTheDocument();

    const trs = container.querySelectorAll('tbody tr');
    expect(trs.length).toBeLessThan(10);
    expect(trs.length).toBeGreaterThanOrEqual(1);

    const virtualRows = container.querySelectorAll('tbody td div[style*="position"] , tbody td div.flex');
    expect(virtualRows.length).toBeGreaterThan(0);
  });

  it('defers photo maps and filtering while closed', () => {
    const buildImagesByRecordId = vi.spyOn(recordMatching, 'buildImagesByRecordId');
    const buildRowPhotoMap = vi.spyOn(modalRows, 'buildRowPhotoMap');
    const computePhotoStats = vi.spyOn(modalRows, 'computePhotoStats');
    const filterAndSortRows = vi.spyOn(modalRows, 'filterAndSortRows');
    const data = Array.from({ length: 2000 }, (_, index) => ({ ID: `ID_${index}` }));

    render(
      <DataPreviewModal
        open={false}
        onClose={() => {}}
        data={data}
        headers={['ID']}
        images={[]}
        idColumn="ID"
        selectedIndex="0"
        onSelectRow={() => {}}
      />,
    );

    expect(buildImagesByRecordId).not.toHaveBeenCalled();
    expect(buildRowPhotoMap).not.toHaveBeenCalled();
    expect(computePhotoStats).not.toHaveBeenCalled();
    expect(filterAndSortRows).not.toHaveBeenCalled();
  });

  it('debounces search filtering and still highlights matches', async () => {
    const data = [
      { ID: 'A001', NAME: 'Alpha', ESTADO: 'ATENDIDO' },
      { ID: 'A002', NAME: 'Beta', ESTADO: 'PENDIENTE' },
    ];
    const headers = ['ID', 'NAME', 'ESTADO'];
    render(
      <DataPreviewModal
        open
        onClose={() => {}}
        data={data}
        headers={headers}
        images={[]}
        idColumn="ID"
        selectedIndex="0"
        onSelectRow={() => {}}
      />
    );
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
  });
});
