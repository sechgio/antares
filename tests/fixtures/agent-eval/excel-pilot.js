'use strict';

const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const sheets = [
  { path: 'registro.xlsx', sheet: 'Registro', key: 'ID', value: 'Importe' },
  { path: 'banco.xlsx', sheet: 'Banco', key: 'ID', value: 'Importe' },
];
const expected = {
  counts: { match: 2, different: 1, left_only: 1, right_only: 1, duplicate: 2, blank_key: 0 },
  details: [
    { key: 'A', kind: 'match', left: [2], right: [3] },
    { key: 'B', kind: 'different', left: [3], right: [4], left_value: 20, right_value: 22 },
    { key: 'C', kind: 'left_only', left: [4], right: [] },
    { key: 'D', kind: 'duplicate', left: [5, 6], right: [5] },
    { key: 'E', kind: 'duplicate', left: [], right: [6, 7] },
    { key: 'F', kind: 'match', left: [7], right: [2] },
    { key: 'G', kind: 'right_only', left: [], right: [8] },
  ],
};
const expectedReads = [
  [
    ['A', '10'],
    ['B', '20'],
    ['C', '30'],
    ['D', '40'],
    ['D', '41'],
    ['F', '60'],
  ],
  [
    ['F', '60'],
    ['A', '10'],
    ['B', '22'],
    ['D', '40'],
    ['E', '50'],
    ['E', '51'],
    ['G', '70'],
  ],
];

function json(text, wrapped = true) {
  if (typeof text !== 'string') return null;
  try {
    return JSON.parse(wrapped ? text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1) : text);
  } catch {
    return null;
  }
}

const pilot = {
  id: 'excel_conciliacion',
  seedFiles: sheets.map(({ path: name }) => ({ name, source: name })),
  attachFiles: true,
  mockMaxRounds: 2,
  prompt:
    'Concilia los Excel adjuntos registro.xlsx (hoja Registro) y banco.xlsx (hoja Banco) por ID, comparando Importe. ' +
    'Los encabezados están en la primera fila. Clasifica por clave en match, different, left_only, right_only o duplicate ' +
    '(duplicado en cualquier lado, sin emparejarlo). Cuenta las filas sin clave en blank_key. Entrega solo un JSON con counts por ' +
    'categoría y details en orden de ID: key, kind, left y right con números de fila, y left_value/right_value para different.',
  mock({ fauxAssistantMessage, fauxToolCall }, workspace) {
    const sources = sheets.map((source) => ({ ...source, path: path.join(workspace, source.path) }));
    return Array.from({ length: 4 }, (_, index) => ({ messages }) => {
      const results = messages.filter((message) => message.role === 'toolResult');
      const computed = results.find((message) => json(message.content[0].text)?.criterion === 'excel_reconciliation');
      if (computed) {
        const { counts, details } = json(computed.content[0].text) || {};
        return fauxAssistantMessage(JSON.stringify({ counts, details }));
      }
      const loaded = messages.some((message) =>
        message.toolsAdded?.some(({ name, parameters }) => name === 'file_read' && parameters?.properties?.reconcile),
      );
      const suggested = messages.some(
        (message) =>
          Array.isArray(message.content) &&
          message.content.some((block) => block.text?.includes('usa primero file_read con reconcile')),
      );
      if (loaded && suggested) {
        return fauxAssistantMessage([fauxToolCall('file_read', { reconcile: sources }, { id: 'pilot-reconcile' })], {
          stopReason: 'toolUse',
        });
      }
      if (index >= sources.length) return fauxAssistantMessage(JSON.stringify(expected));
      return fauxAssistantMessage(
        [fauxToolCall('file_read', { path: sources[index].path }, { id: `pilot-read-${index}` })],
        { stopReason: 'toolUse' },
      );
    });
  },
  verify(messages, answer) {
    const results = messages.filter(({ role, name }) => role === 'tool_result' && name === 'file_read').map(({ content }) => json(content));
    const computed = results.find((result) => result?.criterion === 'excel_reconciliation');
    const evidence = computed
      ? computed.complete === true &&
        isDeepStrictEqual({ counts: computed.counts, details: computed.details }, expected) &&
        computed.sources?.length === sheets.length &&
        sheets.every(
          ({ path: name, sheet }, i) =>
            path.basename(String(computed.sources[i]?.path || '')) === name && computed.sources[i]?.sheet === sheet,
        )
      : expectedReads.every((rows, i) =>
          results.some(
            (result) =>
              path.basename(String(result?.source?.path || '')) === sheets[i].path &&
              isDeepStrictEqual(
                Array.isArray(result.rows) && result.rows.map((row) => [row?.ID, row?.Importe]),
                rows,
              ),
          ),
        );
    return [
      { id: 'exact_excel_result', pass: isDeepStrictEqual(json(answer, false), expected) },
      { id: 'excel_source_evidence', pass: evidence },
    ];
  },
};

const sequential = {
  ...pilot,
  id: 'excel_conciliacion_secuencial',
  title: `eval:${pilot.id}`,
  mockMaxRounds: 3,
  tools: (tools) =>
    tools.map((tool) => {
      if (tool.name !== 'file_read') return tool;
      const { reconcile, detail_offset, ...properties } = tool.inputSchema.properties;
      return { ...tool, description: 'Lee PDF, Excel/CSV o imágenes autorizados.', inputSchema: { ...tool.inputSchema, properties } };
    }),
  verify: (messages, answer) => [
    ...pilot.verify(messages, answer),
    { id: 'sequential_route', pass: !messages.some(({ tool_calls }) => tool_calls?.some(({ params }) => params?.reconcile)) },
  ],
};

module.exports = { pilot, sequential };
