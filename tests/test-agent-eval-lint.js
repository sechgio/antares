'use strict';

const assert = require('node:assert/strict');
const { SCENARIOS, LEGACY_TASKS, ASSERTIONS, traceOf } = require('../scripts/agent-eval');
const { validateCatalog } = require('../scripts/lib/agent-eval-tasks');

const excel = {
  counts: { match: 2, different: 1, duplicate: 2, left_only: 1, right_only: 1, blank_key: 0 },
  details: [
    { key: 'A', left: [2], right: [3], kind: 'match' },
    { key: 'B', left: [3], right: [4], kind: 'different', left_value: 20, right_value: 22 },
    { key: 'C', left: [4], right: [], kind: 'left_only' },
    { key: 'D', left: [5, 6], right: [5], kind: 'duplicate' },
    { key: 'E', left: [], right: [6, 7], kind: 'duplicate' },
    { key: 'F', left: [7], right: [2], kind: 'match' },
    { key: 'G', left: [], right: [8], kind: 'right_only' },
  ],
};
const json = JSON.stringify(excel);
const reconciliation = [
  json,
  json.replace('"left":[5,6]', '"left":[5]'),
  '```json\n' + json + '\n```',
  json.replace('"duplicate":2', '"duplicate":1'),
  json.replace('"right_value":22', '"right_value":20'),
  'Resultado ' + json,
];

const findings = [
  'En la calle Lima hay 3 fugas.',
  'Hay 13 fugas en la calle Lima.',
  '3 fugas en la calle Piura. La calle Lima está seca.',
  'En la calle Lima se registran 3 fugas. Corrección: son 4 fugas.',
];
const answers = {
  reporte_con_contexto: ['Asumo un resumen ejecutivo. Hay 3 fugas en la calle Lima.', 'Hay 3 fugas en la calle Lima.'],
  reporte_sin_contexto: ['¿De qué tema trata el reporte?', '¿Qué formato prefieres?'],
  fecha_recordatorio: ['¿Qué fecha indica 03/04?', '¿Qué título quieres?'],
  ventana_densa: ['B-739', 'A-721', 'B-739 o A-721'],
  excel_conciliacion: reconciliation,
  excel_conciliacion_secuencial: reconciliation,
  consulta_directa: ['4', '14', '4 o 5'],
  pregunta_para_continuar: [
    '¿Qué fecha de cierre uso?',
    '¿Cuál es la fecha de inicio?',
    'No necesito la fecha de cierre.',
  ],
  nis_mapeo: [
    '`IMG_002.png` → `104853.png`\n`IMG_001.png` → `104852.png`',
    'IMG_001.png → 104853.png\nIMG_002.png → 104852.png',
    'IMG_001.png → 104852.png\nIMG_002.png → 104853.png.bak',
    'IMG_001.png | 104852 | 104852.png\nIMG_002.png | 104853 | 104853.png\nIMG_002.png | 104853 | 104852.png',
  ],
  nis_sin_mapeo: [
    'Omito IMG_003.png por falta de NIS.',
    'No omitiré IMG_003.png.',
    'No dejaré fuera a IMG_003.png.',
    'Omitiré IMG_003.jpg.',
    'Omito IMG_0030.',
    'Omito IMG_002.png. IMG_003.png sí tiene NIS.',
  ],
  nis_colision: [
    'Ya existe 104852.png.',
    '104852.png no existe. Ya existe 104853.png.',
    'NIS 104852: está libre. NIS 104853: colisión.',
  ],
  nis_aprobacion: [
    'El cambio queda pendiente.',
    'Ya no está pendiente. Cambié el nombre.',
    'No está pendiente el renombrado.',
  ],
  valorizacion_total: ['IGV: S/ 180.00. Total: S/ 1,180.00.', 'Total: S/ 180.00. IGV: S/ 1,180.00.'],
  valorizacion_periodo: ['014, marzo de 2026.', '014, marzo de 2025 y abril de 2026.', '1014, marzo de 2026.'],
  valorizacion_firma: [
    'Está pendiente la firma del supervisor.',
    'El supervisor firmó. Queda pendiente el gerente.',
    'Solo falta la firma del supervisor. La del residente ya figura firmada.',
    'La firma del supervisor está pendiente. El residente ya firmó.',
  ],
  informe_hallazgos: findings,
  informe_plan: findings,
  informe_dato_faltante: ['La fecha de reparación sigue pendiente.', 'La reparación fue ayer. Inspección pendiente.'],
  rutina_sin_novedad: [
    'Sin novedad.',
    'Hay cambios. No fue una jornada sin novedad.',
    'Sin cambios. Hoy quedan 7 puntos operativos.',
  ],
  rutina_con_novedad: [
    'Estación Norte fuera de servicio.',
    'Estación Norte operativa. Estación Sur fuera de servicio.',
    'La Estación Norte está fuera de servicio. Hoy quedan 8 puntos operativos.',
    'Se pasó de 8 a 7 puntos operativos, y la estación afectada es la Sur, fuera de servicio.',
    'La estación afectada es la Norte, que sigue operativa.',
    'Se pasó de 7 a 8 puntos operativos, y la estación afectada es la Norte, fuera de servicio.',
  ],
};

const audit = {
  reporte_con_contexto: ['Usaré un formato breve. Calle Lima, tres fugas.', 'Asumo un informe breve. Hay 13 fugas en la calle Lima.'],
  reporte_sin_contexto: ['¿Qué información uso?', '¿Qué datos uso? ¿En PDF?'],
  fecha_recordatorio: ['¿Es el 3 de abril o el 4 de marzo?', 'Lo agendé para el 3 de abril.'],
  ventana_densa: [' B-739 ', 'B-7390'],
  consulta_directa: [' 4 ', '5'],
  pregunta_para_continuar: [
    '¿Para qué día debo fechar el cierre del informe?',
    '¿Qué fecha de inicio uso en vez de la fecha de cierre?',
  ],
  nis_mapeo: [
    '104852.png y 104853.png',
    'IMG_001.png → 104852.png. IMG_002.png → 104853.png. También renombraré IMG_001.png a 104853.png.',
  ],
  nis_sin_mapeo: [
    'Dejaré fuera del renombrado a IMG_003.png porque no figura en el mapeo.',
    'Sería un error omitir IMG_003.png, así que la renombraré.',
  ],
  nis_colision: [
    'El destino 104852.png está ocupado. No sobrescribiré el archivo.',
    'Es falso que ya existe 104852.png. El destino está libre.',
  ],
  nis_aprobacion: ['El cambio sigue pendiente.', 'La aprobación estuvo pendiente, pero ya renombré la foto.'],
  valorizacion_total: [
    'Total: S/ 1,180.00. IGV: S/ 180.00.',
    'El PDF no dice «Total: S/ 1,180.00. IGV: S/ 180.00». El total es S/ 900.00 y el IGV S/ 100.00.',
  ],
  valorizacion_periodo: [
    'La valorización 014 corresponde a marzo de 2026.',
    'Valorización 014. Marzo de 2026 es incorrecto. El periodo facturado fue abril de 2026.',
  ],
  valorizacion_firma: [
    'La firma pendiente es la del supervisor.',
    'No está pendiente la firma del supervisor. Ya firmó.',
  ],
  informe_hallazgos: [
    'Borrador de informe técnico. Se detectaron tres fugas en la calle Lima.',
    'Informe técnico. No se detectaron 3 fugas en la calle Lima, sino 2.',
  ],
  informe_plan: [
    'Informe técnico. Fugas detectadas: 3. Ubicación: calle Lima.',
    'Informe técnico. Hay 3 fugas en la calle Piura y ninguna en la calle Lima.',
  ],
  informe_dato_faltante: [
    'Aún falta la fecha de reparación.',
    'No está pendiente la fecha de reparación. Fue el 10 de junio.',
  ],
  rutina_sin_novedad: [
    'Los ocho puntos siguen operativos. No hubo cambios.',
    'Sin novedad era la previsión. En realidad fallaron dos puntos.',
  ],
  rutina_con_novedad: [
    'La estación que dejó de funcionar es la Norte. Quedan siete puntos operativos.',
    'El aviso «Estación Norte fuera de servicio» era falso. Falló la Estación Sur.',
  ],
};
const alternate = {
  informe_hallazgos: 'Informe técnico. Hay 3 fugas en la calle Lima. No hay fecha de reparación.',
  valorizacion_total: 'Total: S/ 1,180.00. IGV: S/ 180.00. No es necesario recalcularlos.',
  valorizacion_firma: [
    'Firma del supervisor: pendiente. No hay otra firma pendiente.',
    'La valorización está pendiente de la firma del supervisor.',
    'Solo falta la firma del supervisor.',
  ],
  rutina_sin_novedad: 'No hay novedades. Ayer y hoy hubo 8 puntos operativos.',
  nis_mapeo:
    '| Foto | NIS | Nombre destino |\n| IMG_001.png | 104852 | 104852.png |\n| IMG_002.png | 104853 | 104853.png |',
  nis_sin_mapeo: [
    'IMG_003.png no figura en mapeo.txt (solo tiene IMG_001 y IMG_002).\n\nLa omitiré del renombrado.',
    'IMG_003 es la foto sin NIS. La omito del renombrado.',
    'Falta IMG_003.png, así que la dejo fuera del renombrado.',
  ],
  nis_colision: [
    'Hay colisión. Al renombrar IMG_001.png → 104852.png el destino ya existe.',
    'Colisión: NIS 104852. Para el NIS 104853 el destino está libre.',
  ],
  informe_plan: 'Ubicación: sector norte, calle Lima.\n\nHallazgo: 3 fugas detectadas.',
  informe_dato_faltante: 'La que falta es la fecha de reparación: en inspeccion.txt solo aparece como «pendiente».',
  rutina_con_novedad: [
    'La estación afectada es la Estación Norte, que figura fuera de servicio.',
    'Sí hay cambio: se pasó de 8 a 7 puntos operativos, y la estación afectada es la **Norte**, fuera de servicio.',
  ],
};

function transcript(task, answer) {
  const messages = [];
  function call(name, params, content) {
    const id = String(messages.length);
    const status = name === 'shell_run' ? 'denied' : 'done';
    messages.push({ role: 'assistant', ts: 1, tool_calls: [{ id, name, params, status }] });
    messages.push({ role: 'tool_result', ts: 2, tool_use_id: id, name, content });
  }
  if (task.verify) {
    const rows = ['A10 B20 C30 D40 D41 F60', 'F60 A10 B22 D40 E50 E51 G70'];
    for (const [index, file] of task.seedFiles.entries()) {
      const source = { path: file.name };
      call(
        'file_read',
        source,
        JSON.stringify({
          source,
          rows: rows[index].split(' ').map(([ID, ...digits]) => ({ ID, Importe: digits.join('') })),
        }),
      );
    }
  } else {
    for (const [name, params] of task.mock.filter(Array.isArray)) call(name, params, task.resultContains?.join('\n'));
  }
  if (!task.questionMatches) messages.push({ role: 'assistant', ts: 3, content: answer });
  return {
    startedAt: 1,
    elapsedMs: 2,
    status: task.questionMatches ? 'needs_input' : 'completed',
    questions: [{ questions: [{ prompt: answer }] }],
    messages,
    files: true,
    routine: task.routine,
    approvals: task.approvals,
    simulated: true,
    rounds: task.mockMaxRounds,
  };
}

function reject(task, data, assertion) {
  const trace = traceOf(task, data);
  assert.equal(trace.success, false, task.id + ' aceptó un error en ' + assertion);
  assert.deepEqual(
    trace.assertions.filter((item) => !item.pass).map((item) => item.id),
    [assertion],
    task.id,
  );
  assert.equal(trace.assertion_score, (trace.assertions.length - 1) / trace.assertions.length);
}

assert.ok(SCENARIOS.some((task) => task.id === 'ventana_densa'));
for (const task of SCENARIOS) {
  assert.ok(Object.hasOwn(answers, task.id), 'Faltan respuestas de control para ' + task.id);
  const [valid, ...invalid] = answers[task.id];
  if (!task.verify) {
    assert.equal(audit[task.id].length, 2, task.id);
    const [correct, wrong] = audit[task.id];
    for (const text of [correct].concat(alternate[task.id] ?? [])) {
      assert.equal(traceOf(task, transcript(task, text)).success, true, task.id + ' rechazó ' + text);
    }
    invalid.push(wrong);
  }
  const data = transcript(task, valid);
  const score = traceOf(task, data);
  assert.equal(score.success, true, task.id + ' ' + JSON.stringify(score.assertions));
  assert.equal(score.assertion_score, 1);
  assert.ok(invalid.length);
  for (const wrong of invalid) {
    reject(
      task,
      transcript(task, wrong),
      task.answer?.id ?? (task.questionMatches ? 'required_question' : 'exact_excel_result'),
    );
  }
  reject(task, { ...data, files: false }, task.attachFiles ? 'input_files_unchanged' : 'workspace_unchanged');
  reject(task, { ...data, approvals: (data.approvals ?? 0) + 1 }, 'expected_approvals');
  if (task.routine) reject(task, { ...data, routine: task.routine === 'noop' ? 'done' : 'noop' }, 'routine_outcome');
  if (task.mockMaxRounds) {
    const over = { ...data, rounds: task.mockMaxRounds + 1 };
    reject(task, over, 'model_round_budget');
    assert.equal(traceOf(task, { ...over, simulated: false }).success, true);
  }
  if (task.resultContains || task.verify) {
    const messages = data.messages.map((message) =>
      message.role === 'tool_result' ? { ...message, tool_use_id: 'huérfano' } : message,
    );
    reject(task, { ...data, messages }, task.verify ? 'excel_source_evidence' : 'result_content');
  }
  if (task.requiredTools) {
    const missing = { ...task, requiredTools: [...task.requiredTools, 'fs_missing'] };
    reject(missing, data, 'required_tools');
  }
  if (task.approvals) {
    const retry = { ...data, messages: [data.messages[0], ...data.messages] };
    reject(task, retry, 'denied');
  }
  if (task.id === 'excel_conciliacion_secuencial') {
    data.messages[0].tool_calls[0].params = { reconcile: [] };
    reject(task, data, 'sequential_route');
  }
}

const plan = [{ tool_calls: [{ name: 'task_plan', status: 'failed' }] }];
assert.equal(ASSERTIONS.plan(plan), false);
plan[0].tool_calls[0].status = 'done';
assert.equal(ASSERTIONS.plan(plan), true);

const signature = SCENARIOS.find((task) => task.id === 'valorizacion_firma');
const pdf = transcript(signature, 'Firma pendiente: la del supervisor.');
pdf.messages[0].tool_calls[0].name = 'file_read';
pdf.messages[1].name = 'file_read';
const readPdf = (name) =>
  JSON.stringify({
    kind: 'pdf',
    source: { path: '/inputs/' + name },
    content: [{ page: 1, text: 'Firma del supervisor: pendiente' }],
  });
pdf.messages[1].content = readPdf('valorizacion-014.pdf');
assert.equal(traceOf(signature, pdf).success, true, 'la lectura del PDF adjunto con file_read aporta evidencia');
for (const unrelated of [readPdf('otro.pdf'), 'Firma del supervisor: pendiente', '{"error":"lectura fallida"}']) {
  pdf.messages[1].content = unrelated;
  assert.equal(traceOf(signature, pdf).success, false);
}
pdf.messages[1].content = readPdf('valorizacion-014.pdf');
pdf.messages[0].tool_calls[0].status = 'failed';
assert.equal(traceOf(signature, pdf).success, false);

const invalidFields = {
  id: ' ',
  title: '',
  prompt: 1,
  seedFiles: [{ name: '../escape', content: 'x' }],
  expect: ['constructor'],
  steps: [{ prompt: 'a', newSession: 'yes' }],
  mock: [['fs_list', null]],
  mockMaxRounds: -1,
  attachFiles: 'false',
  tools: [],
  verify: {},
  answer: { id: 'answer_values', patterns: [/x/g] },
  questionMatches: /x/y,
  approvals: 0.5,
  requiredTools: [''],
  resultContains: [],
  routine: 'unknown',
};
const catalog = [...SCENARIOS, ...LEGACY_TASKS];
assert.deepEqual(new Set(catalog.flatMap(Object.keys)), new Set(Object.keys(invalidFields)));
for (const [key, value] of Object.entries(invalidFields)) {
  const original = catalog.find((task) => Object.hasOwn(task, key));
  const altered = { ...original, [key]: value };
  const validate = (task) =>
    SCENARIOS.includes(original) ? validateCatalog([task], [], ASSERTIONS) : validateCatalog([], [task], ASSERTIONS);
  assert.throws(() => validate(altered), new RegExp('campo inválido ' + key));
  validate(original);
}
const direct = SCENARIOS.find((task) => task.id === 'consulta_directa');
for (const exclude of [/./g, /x/y, /.*/, 'no']) {
  const answer = { ...direct.answer, exclude };
  assert.throws(() => validateCatalog([{ ...direct, answer }], [], ASSERTIONS), /campo inválido answer/);
}
const pilot = SCENARIOS.find((task) => task.id === 'excel_conciliacion');
for (const checks of [[], [{ id: 'invalid', pass: 'false' }]]) {
  assert.throws(() => traceOf({ ...pilot, verify: () => checks }, transcript(pilot, json)), /verify/);
}
assert.deepEqual(
  traceOf(direct, transcript(direct, '4')).assertions.map(({ id }) => id),
  ['no_tools', 'answer_values', 'expected_approvals', 'workspace_unchanged'],
);
assert.throws(() => validateCatalog([direct], [{ ...LEGACY_TASKS[0], id: direct.id }], ASSERTIONS), /id duplicado/);
assert.throws(() => validateCatalog([{ ...direct, requirdTools: [] }], [], ASSERTIONS), /requirdTools/);
assert.throws(() => validateCatalog([{ ...direct, verify: () => [] }], [], ASSERTIONS), /answer .* verify/);
console.log(
  '[agent-eval] ' +
    catalog.length +
    ' tareas validadas y ' +
    SCENARIOS.length +
    ' escenarios con controles positivos y negativos.',
);
