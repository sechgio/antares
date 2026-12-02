import { beforeEach, expect, it, vi } from 'vitest';
import { agentApi } from '../../api/agentApi';
import { _resetImagePreviewCache, loadPreview, readyPreview, type PreviewRequest } from './imagePreviewCache';

const MB = 1024 * 1024;
const request = (index: number): PreviewRequest => ({
  sessionId: 's',
  artifactId: 'a',
  fileIndex: index,
  fullSize: false,
  file: {
    name: `${index}.png`,
    title: `${index}`,
    sha256: `h${index}`,
    mime: 'image/png',
    size: 1,
    width: 1,
    height: 1,
  },
});

beforeEach(() => {
  vi.restoreAllMocks();
  _resetImagePreviewCache();
});

it('expulsa primero las miniaturas menos usadas al superar el presupuesto y nunca las pendientes', async () => {
  const pending: Array<() => void> = [];
  vi.spyOn(agentApi, 'agentArtifactAction').mockImplementation(
    (params) =>
      new Promise((resolve) => {
        pending.push(() => resolve({ png_base64: 'x'.repeat(6 * MB), sha256: params.sha256 }));
      }),
  );
  const loads = [0, 1, 2, 3].map((index) => loadPreview(request(index)));
  await new Promise((resolve) => setTimeout(resolve, 0));
  pending[0]();
  pending[1]();
  pending[2]();
  await Promise.all(loads.slice(0, 3));
  expect(readyPreview(request(0))).toBeUndefined();
  expect(readyPreview(request(1))).toBeDefined();
  expect(readyPreview(request(2))).toBeDefined();
  expect(loadPreview(request(3))).toBe(loads[3]);
  pending[3]();
  await loads[3];
  expect(readyPreview(request(1))).toBeUndefined();
  expect(readyPreview(request(3))).toBeDefined();
});
