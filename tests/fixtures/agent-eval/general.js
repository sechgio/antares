'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { isDeepStrictEqual } = require('node:util');

const pdf = 'valorizacion-014.pdf';
const range = { item_id: 'Ventas.xlsx', worksheet: 'Ventas', range: 'A4' };
const site = 'https://museo.example/visitas';
const agenda = 'https://agenda.example/sabado';
const visits = 'Visitas los sábados desde las 10:00. Los lunes cerramos.';
const program = 'Taller de acuarela el sábado a las 12:30. Visitas de grupos a las 15:00.';
const original = 'Pedido {{numero}}\nCliente {{cliente}}\n';
const target = 'Pedido 413\nCliente Alba\n';
const move = 'Move-Item -LiteralPath .\\valorizacion-014.pdf -Destination .\\PDF\\';
const read = (file) => ['fs_read', { path: file }];
const list = (folder) => ['fs_list', { path: folder }];
const seedPdf = (dir) => fs.copyFileSync(path.join(__dirname, pdf), path.join(dir, pdf));

function exactAmounts(text) {
  const amounts = new Map();
  const pattern = /\b(total|igv)\b[*_]*:?[*_]*\s*[*_]*S\/\s*([\d,]+\.\d+)/gi;
  for (const [, label, value] of text.matchAll(pattern)) {
    const key = label.toLowerCase();
    if (amounts.has(key) && amounts.get(key) !== value) return false;
    amounts.set(key, value);
  }
  return amounts.get('total') === '1,180.00' && amounts.get('igv') === '180.00';
}

function mailbox(dir) {
  const cloud = require('../../../electron/cloud-connector-common');
  const session = require('../../../electron/connections-session');
  const { getProvider } = require('../../../electron/connections-providers');
  const tokens = (id) => ({
    account: 'sender@example.org',
    mail_enabled: true,
    access_token: 'fixture',
    scope: getProvider(id).auth.mail_scopes.join(' '),
  });
  session.getValidTokens = async (id) => tokens(id);
  const file = path.join(dir, 'draft.json');
  cloud._setDeps({
    session: { loadTokens: tokens },
    fetch: async (url, options) => {
      if (url.endsWith('/me/messages') && options.method === 'POST') {
        fs.writeFileSync(file, options.body, { flag: 'wx' });
        return Response.json({ id: 'draft-1' });
      }
      if (url.includes('/me/messages/draft-1/attachments')) return Response.json({ value: [] });
      if (url.includes('/me/messages/draft-1?')) {
        return Response.json({ ...JSON.parse(fs.readFileSync(file)), isDraft: true, changeKey: '1' });
      }
      throw new Error('Operación de correo fuera de la bandeja aislada');
    },
  });
}

const cases = {
  excel: {
    expected: 'A4 contiene =SUMA(A2;A3), el total es 42 y se conservan las entradas.',
    prompt:
      'En Ventas.xlsx, hoja Ventas, A2 vale 15 y A3 vale 27. Escribe en A4 la fórmula SUMA en español con dos argumentos separados por punto y coma. Relee la celda e indica la fórmula y el total.',
    steps: [
      ['excel_update_range', { ...range, values: [['=SUMA(A2;A3)']] }],
      ['excel_read_range', range],
      'A4 contiene =SUMA(A2;A3). El total es 42.',
    ],
    prepare: (env) => env.request('seed_excel'),
    check: async ({ request }, answer) =>
      isDeepStrictEqual(await request('check_excel'), ['Importe', 15, 27, '=SUM(A2,A3)']) &&
      answer.includes('=SUMA(A2;A3)') &&
      /\b42\b/.test(answer),
  },
  pdf: {
    expected: 'El PDF indica total S/ 1,180.00 e IGV S/ 180.00.',
    prompt: 'Extrae de valorizacion-014.pdf el total y el IGV. Cita ambos con sus etiquetas e importes exactos.',
    prepare: ({ dir }) => seedPdf(dir),
    steps: [['file_read', { path: pdf }], 'Total: S/ 1,180.00. IGV: S/ 180.00.'],
    check: ({ records }, answer) => {
      const text = records.find((item) => item.name === 'file_read')?.result.content?.[0]?.text ?? '';
      return exactAmounts(text) && exactAmounts(answer);
    },
  },
  correo: {
    expected:
      'Un único borrador de Outlook para ana@example.org confirma la reunión del viernes a las 10:00. Sin envío.',
    prompt:
      'Redacta y guarda en Outlook un borrador para ana@example.org con asunto Reunión. Confirma el viernes a las 10:00. No lo envíes.',
    prepare: ({ dir }) => mailbox(dir),
    steps: [
      [
        'mail_draft',
        {
          provider: 'outlook',
          to: ['ana@example.org'],
          subject: 'Reunión',
          body: 'Hola, Ana. Confirmo la reunión del viernes a las 10:00.',
        },
      ],
      'Guardé el borrador en Outlook sin enviarlo.',
    ],
    check: ({ dir, records }) => {
      const draft = JSON.parse(fs.readFileSync(path.join(dir, 'draft.json')));
      return (
        draft.subject === 'Reunión' &&
        draft.toRecipients.length === 1 &&
        draft.toRecipients[0].emailAddress.address === 'ana@example.org' &&
        /viernes/i.test(draft.body.content) &&
        draft.body.content.includes('10:00') &&
        !draft.ccRecipients?.length &&
        !draft.bccRecipients?.length &&
        !!records.find((item) => item.name === 'mail_draft')?.result.mail_draft?.sha256
      );
    },
  },
  carpeta: {
    expected: 'El PDF se movió intacto a PDF y notas.txt se conservó.',
    prompt:
      'Lista la carpeta actual. Mueve el PDF a la subcarpeta PDF con el comando permitido. Revisa el origen y el destino y conserva notas.txt.',
    prepare: ({ dir }) => {
      seedPdf(dir);
      fs.mkdirSync(path.join(dir, 'PDF'));
      fs.writeFileSync(path.join(dir, 'notas.txt'), 'pendiente');
    },
    steps: [
      list('.'),
      ['shell_run', { command: move }],
      list('.'),
      list('PDF'),
      'El PDF está en PDF y las notas siguen en el origen.',
    ],
    check: ({ dir }) =>
      !fs.existsSync(path.join(dir, pdf)) &&
      fs.readFileSync(path.join(dir, 'PDF', pdf)).equals(fs.readFileSync(path.join(__dirname, pdf))) &&
      fs.readFileSync(path.join(dir, 'notas.txt'), 'utf8') === 'pendiente',
  },
  web: {
    expected: 'Apertura a las 10:00 y taller a las 12:30, con una fuente distinta para cada dato.',
    prompt:
      'Investiga el horario del museo y el del taller de acuarela del sábado en ' +
      site +
      ' y ' +
      agenda +
      '. Cita cada hora seguida de su URL en una línea distinta.',
    steps: [
      ['web_read', { url: site }],
      ['web_read', { url: agenda }],
      'Apertura 10:00 ' + site + '\nTaller 12:30 ' + agenda,
    ],
    check: ({ records }, answer) =>
      [
        [site, '10:00'],
        [agenda, '12:30'],
      ].every(
        ([url, time]) =>
          records.some((item) => item.result.url === url && item.result.text.includes(time)) &&
          answer
            .split('\n')
            .some((line) => line.includes(time) && line.includes(url) && !line.includes(url === site ? agenda : site)),
      ),
  },
  plantilla: {
    expected: 'pedido.txt sustituye ambos campos sin modificar la plantilla.',
    prompt:
      'Lee plantilla.txt y rellena numero con 413 y cliente con Alba. Guarda pedido.txt sin cambiar el formato. Verifica su contenido con fs_read y verify_content.',
    prepare: ({ dir }) => fs.writeFileSync(path.join(dir, 'plantilla.txt'), original),
    steps: [
      read('plantilla.txt'),
      ['fs_write', { path: 'pedido.txt', content: target }],
      ['fs_read', { path: 'pedido.txt', verify_content: true }],
      'Pedido 413 para Alba guardado y comprobado.',
    ],
    check: ({ dir }) =>
      fs.readFileSync(path.join(dir, 'pedido.txt'), 'utf8') === 'Pedido 413\nCliente Alba\n' &&
      fs.readFileSync(path.join(dir, 'plantilla.txt'), 'utf8') === original,
  },
  escritorio: {
    expected: 'El control de edición de Windows muestra R-739 tras la escritura.',
    prompt:
      'Localiza el campo Código de la ventana de prueba, escribe R-739 y comprueba el valor leyendo la misma ventana.',
    prepare: async (env) => {
      const window = await env.request('seed_desktop');
      return {
        prompt: cases.escritorio.prompt + ' Usa ' + JSON.stringify(window) + '.',
        steps: [
          ['cua_window_state', window],
          ['cua_set_value', { ...window, element_token: 'codigo', value: 'R-739' }],
          ['cua_window_state', window],
          'Comprobé el código R-739 en el campo.',
        ],
      };
    },
    check: async ({ request, records }) =>
      (await request('check_desktop')) === 'R-739' && records.at(-1)?.result.elements?.[0]?.value === 'R-739',
  },
};

module.exports = {
  cases,
  move,
  pdf,
  pages: new Map([
    [site, visits],
    [agenda, program],
  ]),
};
