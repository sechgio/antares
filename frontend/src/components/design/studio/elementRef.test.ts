import { describe, expect, it } from 'vitest';
import { commentMessage, elementLabel, elementPath } from './elementRef';

describe('elementRef', () => {
  it('describe la ruta con el índice solo cuando hay hermanos del mismo tipo', () => {
    document.body.innerHTML = '<section><p>uno</p><p>dos <b>tres</b></p></section>';
    const bold = document.querySelector('b')!;
    expect(elementPath(bold)).toBe('section > p:nth-of-type(2) > b');
    expect(document.querySelector(elementPath(bold))).toBe(bold);
    expect(elementPath(document.body)).toBe('body');
  });

  it('resume el texto del elemento', () => {
    document.body.innerHTML = `<h1>  Hola\n  mundo </h1><div></div><p>${'x'.repeat(100)}</p>`;
    expect(elementLabel(document.querySelector('h1')!)).toBe('<h1> «Hola mundo»');
    expect(elementLabel(document.querySelector('div')!)).toBe('<div>');
    expect(elementLabel(document.querySelector('p')!)).toBe(`<p> «${'x'.repeat(80)}…»`);
  });

  it('compone el mensaje para el agente', () => {
    expect(commentMessage('Home.html', 'main > h1', '<h1> «Hola»', ' Más grande \n')).toBe(
      'Comentario sobre el artboard Home.html, elemento `main > h1` (<h1> «Hola»):\n\nMás grande',
    );
  });
});
