import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('html-to-image', () => ({ toBlob: vi.fn(async () => new Blob(['png'], { type: 'image/png' })) }));
import MessageMarkdown, { tableColumnsIn } from './MessageMarkdown';
import { cachedBlocks, closeTrailingInline, parseBlocks, splitMarkdownBlocks } from './markdownBlocks';
import { stubClipboard } from './__tests__/fixtures';
import { FilePreviewContext, HtmlOpenContext, localPreviewResource } from './filePreviewContext';

it('abre el HTML mencionado en la respuesta sin convertir rutas parciales ni enlaces web en archivos', () => {
  const open = vi.fn();
  const preview = vi.fn();
  const text = 'Abrí **recomendaciones-caja-2026-11.html**: también revisión.htm, `otro.HTML` y [Ver](<informes/mi página.html>). '
    + 'https://example.com/doc.html [Web](https://example.com/a.html) //servidor/mal.html ../otro.html archivo.html.exe `nota.txt`';
  render(<FilePreviewContext.Provider value={preview}><HtmlOpenContext.Provider value={open}>
    <MessageMarkdown text={text} />
  </HtmlOpenContext.Provider></FilePreviewContext.Provider>);
  const links = screen.getAllByRole('button', { name: /en el navegador/ });
  expect(links).toHaveLength(4);
  for (const link of links) {
    expect(link).toHaveAttribute('data-html-link');
    fireEvent.click(link);
  }
  expect(open.mock.calls).toEqual([['recomendaciones-caja-2026-11.html'], ['revisión.htm'], ['otro.HTML'], ['informes/mi página.html']]);
  expect(screen.getAllByRole('link')).toHaveLength(2);
  expect(preview).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Previsualizar nota.txt' }));
  expect(preview).toHaveBeenCalledWith('nota.txt');
});

it('distingue el visor de archivos local de una fuente web', () => {
  const open = vi.fn();
  render(<FilePreviewContext.Provider value={open}><MessageMarkdown text={'[Excel](<C:/datos/mi archivo.xlsx>) y `resumen.pdf` [web](https://example.com/doc.pdf)'} /></FilePreviewContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Previsualizar Excel' }));

  expect(open).toHaveBeenLastCalledWith('C:/datos/mi archivo.xlsx');

  fireEvent.click(screen.getByRole('button', { name: 'Previsualizar resumen.pdf' }));

  expect(open).toHaveBeenLastCalledWith('resumen.pdf');
  expect(screen.queryByRole('button', { name: 'Previsualizar web' })).toBeNull();
  expect(screen.getByRole('link', { name: 'web' })).toHaveAttribute('href', 'https://example.com/doc.pdf');
  expect(localPreviewResource('file:///C:/mis%20datos/acta.docx')).toBe('C:/mis datos/acta.docx');

  for (const value of ['javascript:alert(1).pdf', 'file://servidor/a.pdf', '//servidor/a.pdf', 'mal.exe', '%00.pdf', '%invalid.pdf']) {
    expect(localPreviewResource(value)).toBeNull();
  }
});

it('agrupa párrafos, listas, encabezados y bloques de código', () => {
  const blocks = parseBlocks('# Resumen\nTexto\nsigue\n\n- uno\n- dos\n1. a\n2. b\n```\nconst x = 1;\n```\n> nota');

  expect(blocks.map((b) => b.kind)).toEqual(['h', 'p', 'ul', 'ol', 'code', 'quote']);
  expect(blocks[2]).toEqual({ kind: 'ul', items: [{ text: 'uno', depth: 0, kind: 'ul' }, { text: 'dos', depth: 0, kind: 'ul' }] });
  expect(blocks[4]).toEqual({ kind: 'code', text: 'const x = 1;' });
});

it('muestra HTML como texto y limita la navegación a fuentes HTTPS', () => {
  const { container } = render(<MessageMarkdown text={'**Total**: `42` filas\n\n- <img src=x onerror=alert(1)>\n- [panel](https://evil.example.com)'} />);

  expect(screen.getByText('Total').tagName).toBe('STRONG');
  expect(screen.getByText('42').tagName).toBe('CODE');
  expect(container.querySelector('img[src="x"]')).toBeNull();
  expect(screen.getByRole('link', { name: 'panel' })).toHaveAttribute('target', '_blank');
  expect(screen.getByRole('link', { name: 'panel' })).toHaveAttribute('rel', 'noopener noreferrer');
  expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'panel' })).toHaveAttribute('href', 'https://evil.example.com/');
  expect(screen.getByRole('link', { name: 'panel' })).toHaveAccessibleDescription('https://evil.example.com/');
});

it('resuelve referencias cuando su destino completo llega y conserva otros protocolos como texto', () => {
  const text = '[Publicación][fuente], [insegura](http://example.com), [privada](https://a:b@example.com) y [archivo](javascript:prompt%281%29)';
  const { rerender } = render(<MessageMarkdown text={text} streaming />);

  expect(screen.queryByRole('link')).not.toBeInTheDocument();

  rerender(<MessageMarkdown text={text + '\n\n[fuente]: <https://example.com/mi fuente>'} />);

  expect(screen.getAllByRole('link')).toHaveLength(1);
  expect(screen.getByRole('link', { name: 'Publicación' })).toHaveAttribute('href', 'https://example.com/mi%20fuente');
});

it('reconoce cercas largas, tildes y énfasis anidado en ambos estados del stream', () => {
  const input = '**Un *detalle***\n\n~~~~text\n~~~\nliteral\n';
  const { container, rerender } = render(<MessageMarkdown text={input} streaming />);

  expect(container.querySelector('strong em')).toHaveTextContent('detalle');
  expect(parseBlocks(input)[1]).toMatchObject({ open: true, text: '~~~\nliteral\n' });

  rerender(<MessageMarkdown text={input + '~~~~\n\nListo'} />);

  expect(screen.getByText('Listo')).toBeVisible();
  expect(parseBlocks(input + '~~~~')[1]).not.toHaveProperty('open');
});

it('no abre cursiva con guiones bajos dentro de palabras', () => {
  const { container } = render(<MessageMarkdown text={'Usa gmail_search, gmail_get y mi_archivo_final.pdf; esto es _cursiva_ y __negrita__.'} />);

  expect(container.textContent).toContain('Usa gmail_search, gmail_get y mi_archivo_final.pdf; esto es cursiva y negrita.');
  expect([...container.querySelectorAll('em')].map((node) => node.textContent)).toEqual(['cursiva']);
  expect(screen.getByText('negrita').tagName).toBe('STRONG');
});

it('da jerarquía semántica a los títulos sin perder el texto durante el streaming', () => {
  render(<MessageMarkdown text={'## Resumen\nUn párrafo.\n\nOtro párrafo.\n\n### Pendientes'} streaming />);

  expect(screen.getByRole('heading', { name: 'Resumen', level: 3 })).toBeVisible();
  expect(screen.getByRole('heading', { name: /Pendientes/, level: 4 })).toBeVisible();
  expect(screen.getByText('Otro párrafo.')).toBeVisible();
});

it('renderiza tablas con alineación, código y barras escapadas sin interpretar HTML', () => {
  render(<MessageMarkdown text={'| Archivo | Estado | Total |\n| :--- | :---: | ---: |\n| `a|b` | **Listo** | 2 |\n| a\\|b | <img src=x> | 3 |'} />);

  expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Archivo', 'Estado', 'Total']);
  expect(screen.getByRole('columnheader', { name: 'Total' })).toHaveStyle({ textAlign: 'right' });
  expect(screen.getByRole('columnheader', { name: 'Estado' })).toHaveStyle({ textAlign: 'center' });
  expect(screen.getByText('a|b', { selector: 'code' })).toBeVisible();
  expect(screen.getByText('a|b', { selector: 'td' })).toBeVisible();
  expect(screen.getByText('Listo').tagName).toBe('STRONG');
  expect(screen.getByText('<img src=x>')).toBeVisible();
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.getByRole('region', { name: 'Tabla de la respuesta' })).not.toHaveClass('overflow-x-auto');
});

it('espera el separador de tabla y conserva celdas incompletas al recibir texto', () => {
  const { rerender } = render(<MessageMarkdown text={'Nombre | Estado\n--- | -'} streaming />);

  expect(screen.queryByRole('table')).toBeNull();

  rerender(<MessageMarkdown text={'Nombre | Estado\n--- | ---\nInforme |'} streaming />);

  expect(screen.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['Informe', '']);

  rerender(<MessageMarkdown text={'Nombre | Estado\n--- | ---\nInforme | Listo\n\nSiguiente paso.'} />);

  expect(screen.getByRole('cell', { name: 'Listo' })).toBeVisible();
  expect(screen.getByText('Siguiente paso.')).toBeVisible();
});

it('amplía una tabla Markdown y permite filtrar, ordenar y copiar sus filas', () => {
  const lines = ['Nombre | Estado', '--- | ---', ...Array.from({ length: 12 }, (_, i) => `Fila ${i + 1} | Listo`)];
  render(<MessageMarkdown text={lines.join('\n')} />);
  fireEvent.click(screen.getByRole('button', { name: 'Ampliar tabla' }));
  const viewer = within(screen.getByRole('dialog', { name: 'Tabla de la respuesta' }));
  fireEvent.change(viewer.getByRole('textbox', { name: 'Filtrar filas' }), { target: { value: 'Fila 12' } });

  expect(viewer.getByRole('cell', { name: 'Fila 12' })).toBeVisible();
  expect(viewer.queryByRole('cell', { name: 'Fila 1' })).not.toBeInTheDocument();
  expect(viewer.getByRole('button', { name: 'Copiar filas para Excel' })).toBeEnabled();
});

it('conserva las barras de texto ordinario y las tablas dentro de código', () => {
  render(<MessageMarkdown text={'a | b\ntexto | normal\n\n```txt\na | b\n--- | ---\n```'} />);

  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getByText(/texto \| normal/)).toBeVisible();
});

it('enmarca el código con su lenguaje y lo copia al terminar de escribirse', () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const { rerender } = render(<MessageMarkdown text={'```ts\nconst x = 1;'} streaming />);

  expect(screen.getByText('ts')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Copiar código' })).not.toBeInTheDocument();

  rerender(<MessageMarkdown text={'```\nconst x = 1;\n```'} />);

  expect(screen.getByText('código')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Copiar código' }));

  expect(writeText).toHaveBeenCalledWith('const x = 1;');
});

it('permite ajustar las líneas largas de un bloque de código', () => {
  const { container } = render(<MessageMarkdown text={'```ts\nconst linea = "muy larga";\n```'} />);
  const pre = container.querySelector('pre')!;

  expect(pre).toHaveClass('overflow-x-auto', 'whitespace-pre');

  const toggle = screen.getByRole('button', { name: 'Ajustar líneas' });
  fireEvent.click(toggle);

  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: 'No ajustar líneas' })).toBeInTheDocument();
  expect(pre).toHaveClass('whitespace-pre-wrap', 'break-words');
  expect(pre).not.toHaveClass('overflow-x-auto');
});

it('divide el streaming solo en cortes seguros entre bloques', () => {
  expect(splitMarkdownBlocks('# Título\n\nPrimer párrafo\n\nSegundo')).toEqual(['# Título\n\n', 'Primer párrafo\n\n', 'Segundo']);
  expect(splitMarkdownBlocks('```ts\nuno\n\ndos\n```\n\nDespués')).toEqual(['```ts\nuno\n\ndos\n```\n\n', 'Después']);
  expect(splitMarkdownBlocks('- uno\n\n  continuación')).toBeNull();
});

it('conserva el estado de los bloques cuando termina el streaming', () => {
  const text = 'Introducción\n\n```ts\nconst x = 1;\n```';
  const { container, rerender } = render(<MessageMarkdown text={text} streaming />);

  expect(container.textContent).toContain('▍');

  fireEvent.click(screen.getByRole('button', { name: 'Ajustar líneas' }));
  rerender(<MessageMarkdown text={text} />);

  expect(screen.getByRole('button', { name: 'No ajustar líneas' })).toHaveAttribute('aria-pressed', 'true');
  expect(container.textContent).not.toContain('▍');
});

it('conserva la jerarquía de las listas anidadas con viñetas y números', () => {
  const text = '- Padre\n  - Hijo\n    - Nieto\n- Otro padre\n  1. Primero\n  2. Segundo\n- Hermano';
  const { container } = render(<MessageMarkdown text={text} />);
  const root = container.querySelector('ul')!;
  const top = [...root.children] as HTMLElement[];

  expect(top).toHaveLength(3);
  expect(top[0]).toHaveTextContent('Padre');
  expect(top[2]).toHaveTextContent('Hermano');

  const childList = top[0].querySelector(':scope > ul');

  expect(childList).not.toBeNull();
  expect(childList).toHaveTextContent('Hijo');
  expect(childList!.querySelector(':scope > li > ul > li')).toHaveTextContent('Nieto');
  const numbered = top[1].querySelector(':scope > ol');
  expect(numbered).not.toBeNull();
  expect([...numbered!.children].map((item) => item.textContent)).toEqual(['Primero', 'Segundo']);
  expect(top[2].querySelector(':scope > ul, :scope > ol')).toBeNull();
});

it('reutiliza los bloques de un mensaje terminado y no cachea el que sigue llegando', () => {
  const text = '# Informe\n\nTexto final';

  expect(cachedBlocks(text, false)).toBe(cachedBlocks(text, false));
  expect(cachedBlocks(text, true)).not.toBe(cachedBlocks(text, true));
  expect(cachedBlocks(text, true)).toEqual(cachedBlocks(text, false));
});

it('dibuja separadores, tachado, tareas, numeración inicial y citas de varias líneas', () => {
  const blocks = parseBlocks('Antes\n\n---\n\n3. tres\n4. cuatro\n\n> uno\n> dos\n\n> otra');

  expect(blocks.map((b) => b.kind)).toEqual(['p', 'hr', 'ol', 'quote', 'quote']);
  expect(blocks[2]).toEqual({
    kind: 'ol',
    items: [
      { text: 'tres', depth: 0, kind: 'ol', start: 3 },
      { text: 'cuatro', depth: 0, kind: 'ol', start: 4 },
    ],
  });
  expect(blocks[3]).toEqual({ kind: 'quote', text: 'uno\ndos' });

  const { container } = render(<MessageMarkdown text={'~~viejo~~ nuevo\n\n* * *\n\n- [x] Hecho\n- [ ] Pendiente\n- normal\n\n2. b'} />);

  expect(screen.getByText('viejo').tagName).toBe('DEL');
  expect(container.querySelectorAll('hr')).toHaveLength(1);

  const boxes = screen.getAllByRole('checkbox');

  expect(boxes.map((box) => (box as HTMLInputElement).checked)).toEqual([true, false]);
  expect(screen.getByText('normal').tagName).toBe('LI');
  expect(container.querySelector('ol')).toHaveAttribute('start', '2');
});

it('copia una tabla terminada para Excel como HTML y texto sin marcas de Markdown', async () => {
  const write = stubClipboard();
  try {
    const table = '| Partida | Metrado |\n| --- | ---: |\n| **Excavación** <zanja> | 1250 |\n| [Relleno](C:/a.xlsx) | `830` |';
    const { rerender } = render(<MessageMarkdown text={table} streaming />);

    expect(screen.queryByRole('button', { name: 'Copiar tabla' })).toBeNull();

    rerender(<MessageMarkdown text={table} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copiar tabla' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const item = write.mock.calls[0][0][0];

    expect(Object.keys(item.items)).toEqual(['text/html', 'text/plain']);
    expect(await item.items['text/plain'].text()).toBe('Partida\tMetrado\nExcavación <zanja>\t1250\nRelleno\t830');
    expect(await item.items['text/html'].text()).toBe('<table><thead><tr><th>Partida</th><th>Metrado</th></tr></thead><tbody>'
      + '<tr><td>Excavación &lt;zanja&gt;</td><td>1250</td></tr><tr><td>Relleno</td><td>830</td></tr></tbody></table>');
    expect(await screen.findByRole('button', { name: 'Copiado' })).toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('muestra una tabla de enlaces como lista: título enlazado, datos breves y motivo debajo', () => {
  const text = '| # | Título | Canal | Duración | Enlace | Motivo |\n|---|---|---|---|---|---|\n'
    + '| 1 | Lluvia sin truenos | Música para dormir | 3:00:00 | [Ver](https://www.youtube.com/watch?v=a) | La opción más neutra para concentrarte |';
  render(<MessageMarkdown text={text} />);

  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getByRole('link', { name: 'Lluvia sin truenos' })).toHaveAttribute('href', 'https://www.youtube.com/watch?v=a');
  expect(screen.getByText('Música para dormir · 3:00:00')).toBeInTheDocument();
  expect(screen.getByText('La opción más neutra para concentrarte')).toBeInTheDocument();
  expect(screen.queryByText('Ver')).toBeNull();
});

it('muestra como lista una tabla de enlaces con URLs sueltas, sin botón de copiar', () => {
  const text = '| Puesto | Título | Canal | Duración | Enlace | Motivo |\n|---|---|---|---|---|---|\n'
    + '| 1 | 8 HOURS Gentle Rain at Night | The Relaxed Guy | 8:00:55 | https://www.youtube.com/watch?v=a | Lluvia nocturna sin música ni truenos |';
  render(<MessageMarkdown text={text} />);

  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getByRole('link', { name: '8 HOURS Gentle Rain at Night' })).toHaveAttribute('href', 'https://www.youtube.com/watch?v=a');
  expect(screen.getByText('The Relaxed Guy · 8:00:55')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Copiar tabla' })).toBeNull();
});

it('enlaza un texto con paréntesis en la etiqueta', () => {
  render(<MessageMarkdown text={'[Lluvia (3 horas Hi-Fi)](https://example.com/a)'} />);

  expect(screen.getByRole('link', { name: 'Lluvia (3 horas Hi-Fi)' })).toHaveAttribute('href', 'https://example.com/a');
});

it('comparte los anchos de columna entre tablas con las mismas cabeceras', () => {
  const columns = tableColumnsIn(
    '| # | Título |\n|---|---|\n| 1 | Corto |\n\nTexto\n\n| # | Título |\n|---|---|\n| 2 | Un título bastante más largo |',
  );
  expect([...columns.values()]).toEqual([['9.68%', '90.32%']]);
});

it('da ancho legible al texto largo y no parte las cifras de una tabla', () => {
  const text = '| Ítem | Código | Saldo | % avance |\n|---|---|---|---|\n'
    + '| Alquiler de máquina de soldar con accesorios incluidos | SERV0059 | 129,397.20 | 46.08 % |';
  render(<MessageMarkdown text={text} />);

  expect(screen.getByRole('cell', { name: /Alquiler de máquina/ })).toHaveClass('is-prose');
  expect(screen.getByRole('cell', { name: 'SERV0059' })).not.toHaveClass('is-numeric');
  expect(screen.getByRole('cell', { name: '129,397.20' })).toHaveClass('is-numeric');
  expect(screen.getByRole('cell', { name: '46.08 %' })).toHaveStyle({ textAlign: 'right' });
  expect(screen.getByRole('columnheader', { name: 'Saldo' })).toHaveStyle({ textAlign: 'right' });
});

it('muestra cada fila como tarjeta cuando la tabla no cabe, sin scroll lateral', () => {
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(900);
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  const text = '| Ítem | Código | Saldo |\n|---|---|---|\n'
    + '| Alquiler de máquina de soldar con accesorios incluidos | SERV0059 | 129,397.20 |';
  render(<MessageMarkdown text={text} />);

  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getByText('Alquiler de máquina de soldar con accesorios incluidos')).toHaveClass('agent-markdown-cards__title');
  expect(screen.getByText('Saldo').nextElementSibling).toHaveTextContent('129,397.20');
  scroll.mockRestore();
  client.mockRestore();
});

it('vuelve de tarjetas a tabla sin perder celdas vacías ni enlaces', () => {
  let resize: () => void;
  vi.stubGlobal('ResizeObserver', class implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) { resize = () => callback([], this); }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const content = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(700);
  const region = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  try {
    const text = '| Zona | Parte | Importe |\n|---|---|---|\n| Norte | [Abrir](https://example.com) |\n| Sur | En curso | 20 |';
    render(<MessageMarkdown text={text} />);
    expect(screen.getAllByRole('cell')[2]).toBeEmptyDOMElement();
    region.mockReturnValue(600);
    act(() => resize());
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText('—')).toBeInTheDocument();
    region.mockReturnValue(700);
    act(() => resize());
    expect(screen.getAllByRole('cell')[2]).toBeEmptyDOMElement();
    expect(screen.getByRole('link', { name: 'Abrir' })).toHaveAttribute('href', 'https://example.com/');
  } finally {
    content.mockRestore();
    region.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('no alterna entre tabla y lista mientras llega una tabla de enlaces', () => {
  const head = 'Opciones:\n\n| # | Título | Enlace |\n|---|---|---|\n';
  const { container, rerender } = render(<MessageMarkdown text={head} streaming />);

  expect(screen.queryByRole('table')).toBeNull();

  rerender(<MessageMarkdown text={`${head}| 1 | Lluvia | [Ver](https://example.com/a) |\n| 2 | Bosq`} streaming />);

  expect(screen.queryByRole('table')).toBeNull();
  expect(container.querySelectorAll('.agent-link-list li')).toHaveLength(1);
  expect(screen.queryByText(/Bosq/)).toBeNull();
});

it('no muestra un encabezado de tabla a medio escribir como texto', () => {
  const { rerender } = render(<MessageMarkdown text={'Datos:\n\n| Partida | Metr'} streaming />);

  expect(screen.getByText('Datos:')).toBeInTheDocument();
  expect(screen.queryByText(/Partida/)).toBeNull();

  rerender(<MessageMarkdown text={'Datos:\n\n| Partida | Metrado |\n'} streaming />);
  expect(screen.queryByText(/Partida/)).toBeNull();
});

it('cierra la marca en curso mientras llega para que las letras no salten al cerrarse', () => {
  expect(closeTrailingInline('El problema es **el segui')).toBe('El problema es **el segui**');
  expect(closeTrailingInline('Usa `bun ins')).toBe('Usa `bun ins`');
  expect(closeTrailingInline('Lee *esto y')).toBe('Lee *esto y*');
  expect(closeTrailingInline('**Nota**: usa `a*b')).toBe('**Nota**: usa `a*b`');
  expect(closeTrailingInline('* elemento de lista')).toBe('* elemento de lista');
  expect(closeTrailingInline('Mira [la documentación](https://developer.mozilla.org/es/do'))
    .toBe('Mira [la documentación](https://developer.mozilla.org/es/do)');
  expect(closeTrailingInline('Mira [la documentación](')).toBe('Mira la documentación');
  expect(closeTrailingInline('Mira [la docu')).toBe('Mira la docu');
  expect(closeTrailingInline('Hecho.\n\nSigue **aq')).toBe('Hecho.\n\nSigue **aq**');
  expect(closeTrailingInline('Revisé el **')).toBe('Revisé el ');
  expect(closeTrailingInline('el **scroll*')).toBe('el **scroll**');
  expect(closeTrailingInline('con ~~nada~')).toBe('con ~~nada~~');
  expect(closeTrailingInline('mira [la documentación]')).toBe('mira la documentación');
  expect(closeTrailingInline('código:\n```')).toBe('código:\n```');
});

it('muestra en negrita y sin marcas el texto que aún llega, sin tocar el código abierto', () => {
  const { container, rerender } = render(<MessageMarkdown text={'El problema es **el segui'} streaming />);

  expect(container.querySelector('strong')).toHaveTextContent('el segui');
  expect(container).not.toHaveTextContent('**');

  rerender(<MessageMarkdown text={'Mira [la documentación](https://developer.mozilla.org/es/do'} streaming />);

  expect(container).not.toHaveTextContent('developer.mozilla.org');
  expect(screen.getByText('la documentación')).toBeInTheDocument();

  rerender(<MessageMarkdown text={'```ts\nconst x = a * b'} streaming />);

  expect(container.querySelector('pre')).toHaveTextContent('const x = a * b');
  expect(container.querySelector('pre')?.textContent).not.toContain('b*');
});
