import { describe, expect, it } from 'vitest';
import {
  parseChoicePanel,
  parseFormPanel,
  parsePageAdjustments,
  parsePagePanel,
  parseQuestionItems,
  parseQuestionResult,
  parseTablePanel,
} from './panelSchemas';

describe('panelSchemas', () => {
  it('acepta un panel choice válido y elimina claves desconocidas', () => {
    const parsed = parseChoicePanel({
      prompt: '¿Siguiente paso?',
      options: ['A', 'B'],
      extra: 1,
    });
    expect(parsed).toEqual({ prompt: '¿Siguiente paso?', options: ['A', 'B'] });
  });

  it.each([
    [{ prompt: '', options: ['A'] }, 'prompt vacío'],
    [{ prompt: 'x', options: [] }, 'sin opciones'],
    [{ prompt: 'x', options: Array(13).fill('a') }, 'más de 12 opciones'],
    [{ prompt: 'x', options: ['a', 2] }, 'opción no textual'],
    [null, 'no objeto'],
  ])('rechaza choice inválido: %s', (input) => {
    expect(parseChoicePanel(input)).toBeNull();
  });

  it('aplica el default type=text y conserva optionales del form', () => {
    const parsed = parseFormPanel({
      fields: [
        { name: 'n', label: 'Nombre' },
        {
          name: 'c',
          label: 'Color',
          type: 'select',
          options: ['rojo'],
          required: true,
        },
      ],
    });
    expect(parsed?.fields[0]).toEqual({
      name: 'n',
      label: 'Nombre',
      type: 'text',
    });
    expect(parsed?.fields[1]).toEqual({
      name: 'c',
      label: 'Color',
      type: 'select',
      options: ['rojo'],
      required: true,
    });
  });

  it('rechaza form con type inválido, required no booleano o más de 30 campos', () => {
    expect(parseFormPanel({ fields: [{ name: 'n', label: 'l', type: 'bogus' }] })).toBeNull();
    expect(parseFormPanel({ fields: [{ name: 'n', label: 'l', required: 'sí' }] })).toBeNull();
    expect(parseFormPanel({ fields: Array(31).fill({ name: 'n', label: 'l' }) })).toBeNull();
    expect(parseFormPanel({ fields: [] })).toBeNull();
    expect(parseFormPanel({ title: 3, fields: [{ name: 'n', label: 'l' }] })).toBeNull();
  });

  it('valida tabla con columnas, filas mixtas y nulls', () => {
    const parsed = parseTablePanel({ columns: ['A'], rows: [['x', 2, null]] });
    expect(parsed).toEqual({ columns: ['A'], rows: [['x', 2, null]] });
    expect(parseTablePanel({ columns: [], rows: [] })).toBeNull();
    expect(parseTablePanel({ columns: ['A'], rows: [[{}]] })).toBeNull();
    expect(parseTablePanel({ columns: ['A'], rows: 'no-array' })).toBeNull();
  });

  it('valida page con los tres campos obligatorios no vacíos', () => {
    expect(parsePagePanel({ artifact_id: 'a', sha256: 's', title: 't' })).toEqual({
      artifact_id: 'a',
      sha256: 's',
      title: 't',
    });
    expect(parsePagePanel({ artifact_id: '', sha256: 's', title: 't' })).toBeNull();
    expect(parsePagePanel({ artifact_id: 'a', sha256: 's' })).toBeNull();
  });

  it('valida adjustments anidados con límite de 2000 caracteres', () => {
    expect(parsePageAdjustments({ bloque: { text: 'hola', size: 3 } })).toEqual({ bloque: { text: 'hola', size: 3 } });
    expect(parsePageAdjustments({ bloque: { text: 'x'.repeat(2001) } })).toBeNull();
    expect(parsePageAdjustments({ bloque: { text: true } })).toBeNull();
    expect(parsePageAdjustments('no')).toBeNull();
    expect(parsePageAdjustments({ bloque: 'no-objeto' })).toBeNull();
  });

  it('valida preguntas entre 1 y 3 con id y prompt texto', () => {
    expect(parseQuestionItems([{ id: 'a', prompt: 'p' }])).toEqual([{ id: 'a', prompt: 'p' }]);
    expect(parseQuestionItems([])).toBeNull();
    expect(parseQuestionItems(Array(4).fill({ id: 'a', prompt: 'p' }))).toBeNull();
    expect(parseQuestionItems([{ id: 'a' }])).toBeNull();
  });

  it.each([NaN, Infinity, -Infinity])('rechaza el número no finito %s en celdas y ajustes', (value) => {
    expect(parseTablePanel({ columns: ['A'], rows: [[value]] })).toBeNull();
    expect(parsePageAdjustments({ bloque: { size: value } })).toBeNull();
  });

  it('valida el resultado de preguntas como record de strings', () => {
    expect(parseQuestionResult({ answers: { a: 'sí' } })).toEqual({
      answers: { a: 'sí' },
    });
    expect(parseQuestionResult({ answers: { a: 1 } })).toBeNull();
    expect(parseQuestionResult({})).toBeNull();
  });
});
