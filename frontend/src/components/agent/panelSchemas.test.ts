import { describe, expect, it } from 'vitest';
import {
  parseChoicePanel,
  parseFormPanel,
  parsePageAdjustments,
  parsePagePanel,
  parsePanel,
  parseQuestionItems,
  parseQuestionResult,
  parseTablePanel,
} from './panelSchemas';

describe('panelSchemas', () => {
  it('valida las propiedades según el tipo de panel y descarta datos ajenos a la vista', () => {
    const props = { prompt: '¿Formato?', options: ['PDF'] };
    expect(parsePanel({ type: 'choice', props, id: 'p1' })).toEqual({ type: 'choice', props });
    expect(parsePanel({ type: 'form', props })).toBeNull();
    expect(parsePanel({ type: 'constructor', props })).toBeNull();
  });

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

  it('acepta los límites inclusivos y conserva solo los campos admitidos', () => {
    const options = Array(12).fill('A');
    expect(parseChoicePanel({ prompt: 'x', options })?.options).toEqual(options);
    const field = { name: 'n', label: 'Número', type: 'number', required: false };
    const fields = Array(30).fill({ ...field, extra: true });
    expect(parseFormPanel({ fields, submit_label: 'Listo', extra: true })).toStrictEqual({
      fields: Array(30).fill(field),
      submit_label: 'Listo',
    });
    const adjustments = { bloque: { text: 'x'.repeat(2000) } };
    expect(parsePageAdjustments(adjustments)).toEqual(adjustments);
  });

  it('rechaza campos nulos, opciones no textuales y respuestas que no sean un objeto', () => {
    const field = { name: 'n', label: 'Nombre' };
    expect(parseFormPanel({ fields: [{ ...field, type: null }] })).toBeNull();
    expect(parseFormPanel({ fields: [{ ...field, options: [1] }] })).toBeNull();
    expect(parseFormPanel({ fields: [field], submit_label: null })).toBeNull();
    expect(parseQuestionResult({ answers: [] })).toBeNull();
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

  it('rechaza una clave de prototipo inválida en lugar de ignorarla', () => {
    const invalid = { ['__proto__']: false };
    expect(parsePageAdjustments(invalid)).toBeNull();
    expect(parsePageAdjustments({ bloque: invalid })).toBeNull();
    expect(parseQuestionResult({ answers: invalid })).toBeNull();
  });

  it('valida de 1 a 8 preguntas con identificadores únicos', () => {
    expect(parseQuestionItems([{ id: 'a', prompt: 'p' }])).toEqual([{ id: 'a', prompt: 'p' }]);
    expect(parseQuestionItems([])).toBeNull();
    expect(parseQuestionItems(Array(4).fill({ id: 'a', prompt: 'p' }))).toBeNull();
    const items = Array.from({ length: 9 }, (_, i) => ({ id: String(i), prompt: 'Pregunta ' + i }));
    expect(parseQuestionItems(items.slice(0, 8))).toHaveLength(8);
    expect(parseQuestionItems(items)).toBeNull();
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
