import { describe, expect, it, vi } from 'vitest';
import { deleteBoardColumn, deleteEspacio, deleteProyecto, deleteTarea } from '../api/espaciosApi';

const supabase = vi.hoisted(() => {
  const maybeSingle = vi.fn();
  const select = vi.fn(() => ({ maybeSingle }));
  const eq = vi.fn(() => ({ select }));
  const remove = vi.fn(() => ({ eq }));
  return { maybeSingle, select, eq, from: vi.fn(() => ({ delete: remove })) };
});

vi.mock('../../../lib/supabase', () => ({ supabase }));

describe('Espacios delete confirmation', () => {
  it.each([
    ['tareas', deleteTarea],
    ['espacios', deleteEspacio],
    ['proyectos', deleteProyecto],
    ['board_columns', deleteBoardColumn],
  ] as const)('requires a confirmed row for %s', async (table, remove) => {
    supabase.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    await expect(remove('item-1')).rejects.toThrow('No se pudo confirmar');
    supabase.maybeSingle.mockResolvedValueOnce({ data: { id: 'item-1' }, error: null });
    await expect(remove('item-1')).resolves.toBeUndefined();
    expect(supabase.from).toHaveBeenCalledWith(table);
    expect(supabase.eq).toHaveBeenCalledWith('id', 'item-1');
    expect(supabase.select).toHaveBeenCalledWith('id');
  });
});
