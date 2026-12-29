'use strict';

const assert = require('node:assert/strict');
const { shared } = require('../electron/agent-shared');
const { focusPdfTools, focusReadTools } = require('../electron/agent-prompt-budget');
const { deliveryHint } = require('../electron/agent-turn-input');

const cases = {
  'la vista local distingue adjuntos, listados y órdenes con efectos': () => {
    const system = {
      role: 'system',
      toolsAdded: ['tools_load', 'fs_list', 'fs_read', 'fs_write', 'ask_user', 'status_set'].map((name) => ({ name })),
    };
    const user = (text, folder = false) => ({
      role: 'user',
      content: [
        { type: 'text', text },
        {
          type: 'text',
          text:
            shared.CONTEXT_MARKER + '\n' + shared.ATTACHMENTS_MARKER + '\n' + JSON.stringify([{ path: 'a', folder }]),
        },
        { type: 'text', text: shared.CONTEXT_MARKER + '\nMemoria vigente' },
      ],
    });
    for (const input of [
      user('Revisa los archivos adjuntos'),
      user('Lee el documento'),
      user('Lista los archivos de la carpeta', true),
    ]) {
      const view = focusPdfTools([system, input]);
      assert.deepEqual(
        view[0].toolsAdded.map((t) => t.name),
        ['tools_load', 'fs_list', 'fs_read', 'ask_user', 'status_set'],
      );
      assert.equal(view[1], input);
    }
    for (const input of [
      user('Lee el documento', true),
      user('Revisa los archivos y edita uno'),
      user('Lista los archivos con PowerShell'),
    ]) {
      assert.equal(focusPdfTools([system, input])[0], system);
    }
    const tools = system.toolsAdded;
    assert.match(deliveryHint('Lista los archivos y lee notas.txt', tools), /fs_list y fs_read en la misma ronda/);
    assert.doesNotMatch(deliveryHint('Lee el PDF', tools), /misma ronda/);
    assert.doesNotMatch(deliveryHint('Lista los archivos y lee notas.txt', tools.slice(2)), /misma ronda/);
  },
  'la vista de nombres conserva carpetas y truncamiento sin modificar la evidencia original': () => {
    const data = {
      path: 'C:/datos',
      truncated: true,
      entries: [
        { name: 'doc.txt', type: 'file', size: 3, modified_ns: 123 },
        { name: 'docs', type: 'folder', size: 0 },
      ],
    };
    const result = { role: 'toolResult', toolName: 'fs_list', content: [{ type: 'text', text: JSON.stringify(data) }] };
    const view = (content, item = result) => focusReadTools([{ role: 'user', content }, item])[1];
    const list = view('Enumera los archivos de la carpeta.');
    assert.deepEqual(JSON.parse(list.content[0].text), {
      path: data.path,
      truncated: true,
      entries: [
        { name: 'doc.txt', type: 'file' },
        { name: 'docs', type: 'folder' },
      ],
    });
    assert.deepEqual(JSON.parse(result.content[0].text), data);
    assert.equal(view('Lista los archivos con sus tamaños'), result);
    const failed = { ...result, isError: true };
    assert.equal(view('Lista los archivos', failed), failed);
    assert.equal(
      focusReadTools([
        { role: 'user', content: 'Lista los archivos' },
        result,
        { role: 'user', content: '¿Cuánto pesan?' },
      ])[1],
      result,
    );
  },
  'las referencias de lectura no confunden adjuntos homónimos ni sustituyen rutas pedidas': () => {
    const system = { role: 'system', toolsAdded: [{ name: 'fs_read' }] };
    const file = (name) => ({ path: require('path').resolve(name), folder: false });
    const user = (items, text = 'Revisa los adjuntos') => ({
      role: 'user',
      content: [
        { type: 'text', text },
        { type: 'text', text: shared.CONTEXT_MARKER + '\n' + shared.ATTACHMENTS_MARKER + '\n' + JSON.stringify(items) },
      ],
    });
    const files = [file('uno/datos.txt'), file('dos/otros.txt')];
    const input = user(files);
    const turn = {};
    const view = focusReadTools([system, input], undefined, turn);
    assert.deepEqual(
      [...turn.readPaths.values()],
      files.map((item) => item.path),
    );
    assert.ok(view[1].content[1].text.includes('adj:'));
    assert.ok(!input.content[1].text.includes('adj:'));
    const current = user([file('tres/nuevo.txt')]);
    const later = {};
    const next = focusReadTools([system, input, current], undefined, later);
    assert.equal(next[1], input);
    assert.deepEqual([...later.readPaths.values()], [file('tres/nuevo.txt').path]);
    assert.notEqual(next[2], current);
    for (const message of [
      user([files[0], file('otra/DATOS.txt')]),
      user(files, 'Indica la ruta del adjunto'),
      user([{ ...files[0], folder: true }]),
      user([{ path: 'relativo.txt', folder: false }]),
    ]) {
      assert.equal(focusReadTools([system, message], undefined, {})[1], message);
    }
    assert.equal(focusReadTools([system, input, { role: 'toolResult', isError: true }], undefined, {})[1], input);
    assert.equal(focusReadTools([input], undefined, {})[0], input);
  },
  'web_find explícito evita enviar la página completa al abrir, con salida a la lectura original': async () => {
    const toolsAdded = ['tools_load', 'web_open', 'web_find'].map((name) => ({ name }));
    const system = { role: 'system', toolsAdded };
    const user = { role: 'user', content: 'Abre el navegador y busca el importe con web_find' };
    const page = {
      url: 'https://example.org',
      title: 'Facturas',
      text: 'contenido'.repeat(300),
      elements: ['43 button «Abrir»'],
    };
    const open = { role: 'toolResult', toolName: 'web_open', content: [{ type: 'text', text: JSON.stringify(page) }] };
    const messages = [system, user, open];
    const view = focusReadTools(messages);
    const result = JSON.parse(view[2].content[0].text);
    assert.equal(result.url, page.url);
    assert.equal(result.title, page.title);
    assert.equal(result.projection_truncated, true);
    assert.equal(result.elements, undefined);
    assert.equal(result.text, undefined);
    assert.match(result.note, /web_find/);
    assert.deepEqual(JSON.parse(open.content[0].text), page);
    for (const message of [
      { ...open, isError: true },
      { ...open, toolName: 'web_read' },
      { ...open, content: [] },
    ])
      assert.equal(focusReadTools([system, user, message])[2], message);
    assert.equal(focusReadTools([...messages, { role: 'user', content: 'Lee toda la página' }])[2], open);
  },
  'al pedir solo un dato visible la vista omite la referencia de interacción y conserva el estado': async () => {
    const system = { role: 'system', toolsAdded: [{ name: 'tools_load' }, { name: 'web_find' }] };
    const user = { role: 'user', content: 'Localiza con web_find el envío y devuelve solo la fecha' };
    const page = {
      visible_label: 'Entrega 18/08',
      matches: ['987654321 button «Entrega 18/08» (deshabilitado)'],
      match_format: 'ref interna',
    };
    const found = { role: 'toolResult', toolName: 'web_find', content: [{ type: 'text', text: JSON.stringify(page) }] };
    const input = [system, user, found];
    const result = JSON.parse(focusReadTools(input)[2].content[0].text);
    assert.deepEqual(result.matches, ['button «Entrega 18/08» (deshabilitado)']);
    assert.equal(result.visible_label, page.visible_label);
    assert.equal(result.match_format, undefined);
    assert.deepEqual(JSON.parse(found.content[0].text), page);
    for (const content of [
      'Devuelve solo la referencia de web_find',
      'Dime solo el identificador interno de web_find',
      'Busca con web_find el envío',
      'Busca con web_find y pulsa el botón',
    ]) {
      assert.equal(focusReadTools([system, { ...user, content }, found])[2], found);
    }
    const many = { ...found, content: [{ type: 'text', text: JSON.stringify({ matches: ['1 a', '2 b'] }) }] };
    assert.equal(focusReadTools([system, user, many])[2], many);
  },
  'una búsqueda lista para usar orienta al dato visible sin pedir cargar herramientas otra vez': async () => {
    const tools = [{ name: 'web_open' }, { name: 'web_find' }];
    const text = 'Abre la web en el navegador y localiza con web_find el número de seguimiento';
    const hint = deliveryHint(text, tools);
    assert.match(hint, /visible_label/);
    assert.match(hint, /web_find/);
    assert.match(hint, /sin repetir/);
    assert.equal(deliveryHint(text, tools.slice(0, 1)), '');
    assert.equal(deliveryHint('No uses web_find', tools), '');
    assert.equal(deliveryHint('Localiza con web_find y guarda los resultados', tools), '');
    assert.equal(deliveryHint('Lee el archivo', tools), '');
  },
};

require('./helpers/harness')
  .runCases(cases)
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
