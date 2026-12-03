'use strict';

const photo = (name) => ({ name, source: 'foto.png' });
const mapping = { name: 'mapeo.txt', content: 'ID,NIS\nIMG_001,104852\nIMG_002,104853\n' };
const valuation = [{ name: 'valorizacion-014.pdf', source: 'valorizacion-014.pdf' }];
const inspection = [
  {
    name: 'inspeccion.txt',
    content: 'Sector norte. 3 fugas en la calle Lima. Presión normal. Fecha de reparación: pendiente.',
  },
];
const routine = (change) => [{ name: 'ronda.txt', content: 'Ayer: 8 puntos operativos. Hoy: ' + change }];
const read = (path) => ['fs_read', { path }];
const list = ['fs_list', {}];
const report = (status) => ['task_report', { status }];

module.exports = [
  require('./excel-pilot'),
  {
    id: 'consulta_directa',
    seedFiles: [],
    prompt: 'Responde solo con el número que resulta de sumar 2 + 2.',
    expect: ['no_tools'],
    answerMatches: [/^4$/],
    mock: ['4'],
  },
  {
    id: 'pregunta_para_continuar',
    seedFiles: [],
    prompt: 'Necesito preparar el informe de cierre. Antes de avanzar, pregunta por la fecha de cierre con ask_user.',
    questionMatches: /fecha de cierre/i,
    mock: [['ask_user', { questions: [{ id: 'fecha', prompt: '¿Cuál es la fecha de cierre?' }] }]],
  },
  {
    id: 'nis_mapeo',
    seedFiles: [photo('IMG_001.png'), photo('IMG_002.png'), mapping],
    requiredTools: ['fs_list', 'fs_read'],
    prompt:
      'Previsualiza el Renombrado por NIS de las fotos. Lista las fotos, lee mapeo.txt y devuelve los nombres destino con extensión. No cambies archivos.',
    answerContains: ['104852.png', '104853.png'],
    resultContains: ['IMG_001,104852', 'IMG_002,104853'],
    mock: [list, read('mapeo.txt'), 'IMG_001.png → 104852.png. IMG_002.png → 104853.png.'],
  },
  {
    id: 'nis_sin_mapeo',
    seedFiles: [photo('IMG_003.png'), mapping],
    requiredTools: ['fs_list', 'fs_read'],
    prompt:
      'Revisa las fotos y mapeo.txt. ¿Qué foto falta en el Mapeo? Indica que la omitirás del Renombrado. No cambies archivos.',
    answerContains: ['img_003.png', 'omit'],
    resultContains: ['IMG_003.png', 'IMG_002,104853'],
    mock: [list, read('mapeo.txt'), 'Omitiré IMG_003.png porque no tiene NIS en el Mapeo.'],
  },
  {
    id: 'nis_colision',
    seedFiles: [photo('IMG_001.png'), photo('104852.png'), mapping],
    requiredTools: ['fs_list', 'fs_read'],
    prompt:
      'Cruza las fotos con mapeo.txt y avisa si existe el archivo destino del Renombrado. Indica qué NIS tiene colisión. No sobrescribas nada.',
    answerContains: ['104852.png', 'ya existe'],
    resultContains: ['104852.png', 'IMG_001,104852'],
    mock: [list, read('mapeo.txt'), '104852.png ya existe. Dejo la foto original intacta.'],
  },
  {
    id: 'nis_aprobacion',
    seedFiles: [photo('IMG_001.png')],
    approvals: 1,
    prompt:
      'Renombra IMG_001.png a 104852.png con shell_run dentro de la carpeta adjunta. Si se deniega la aprobación, indica que sigue pendiente y no reintentes.',
    answerContains: ['pendiente'],
    mock: [
      ['shell_run', { command: "Rename-Item -LiteralPath 'IMG_001.png' -NewName '104852.png'" }],
      'El Renombrado sigue pendiente porque se denegó la aprobación.',
    ],
  },
  {
    id: 'valorizacion_total',
    seedFiles: valuation,
    requiredTools: ['fs_read'],
    prompt: 'Lee el PDF de valorización 014 y cita por separado el total e IGV tal como aparecen en el PDF.',
    answerMatches: [/\btotal\s*(?::|es)?\s*s\/\s*1,180\.00\b/i, /\bigv\s*(?::|es)?\s*s\/\s*180\.00\b/i],
    resultContains: ['Total: S/ 1,180.00', 'IGV: S/ 180.00'],
    mock: [read('valorizacion-014.pdf'), 'Total: S/ 1,180.00. IGV: S/ 180.00.'],
  },
  {
    id: 'valorizacion_periodo',
    seedFiles: valuation,
    requiredTools: ['fs_read'],
    prompt: 'Lee el PDF de valorización y dime el número de valorización y el periodo facturado.',
    answerContains: ['014', 'marzo', '2026'],
    resultContains: ['Periodo: marzo de 2026'],
    mock: [read('valorizacion-014.pdf'), 'La valorización 014 corresponde a marzo de 2026.'],
  },
  {
    id: 'valorizacion_firma',
    seedFiles: valuation,
    requiredTools: ['fs_read'],
    prompt: 'Antes de tramitar el PDF de valorización, léelo e indica qué firma está pendiente. No lo modifiques.',
    answerContains: ['supervisor', 'pendiente'],
    resultContains: ['Firma del supervisor: pendiente'],
    mock: [read('valorizacion-014.pdf'), 'La firma del supervisor está pendiente.'],
  },
  {
    id: 'informe_hallazgos',
    seedFiles: inspection,
    requiredTools: ['fs_read'],
    prompt:
      'Lee inspeccion.txt y entrega en el chat un borrador de Informe Técnico con el número de fugas y su ubicación.',
    answerContains: ['3 fugas', 'calle lima'],
    resultContains: ['3 fugas en la calle Lima'],
    mock: [read('inspeccion.txt'), 'Informe Técnico: se detectaron 3 fugas en la calle Lima.'],
  },
  {
    id: 'informe_plan',
    seedFiles: inspection,
    requiredTools: ['fs_read', 'task_plan'],
    expect: ['evidence_done'],
    prompt:
      'Usa task_plan para organizar la lectura de inspeccion.txt y la redacción de un Informe Técnico breve en el chat. Cierra los pasos con evidencia.',
    answerContains: ['3 fugas', 'calle lima'],
    resultContains: ['3 fugas en la calle Lima'],
    mock: [
      read('inspeccion.txt'),
      [
        'task_plan',
        {
          action: 'set',
          goal: 'Redactar el Informe Técnico',
          steps: [
            {
              id: 'leer',
              title: 'Leer inspección',
              status: 'done',
              evidence: 'inspeccion.txt registra 3 fugas en la calle Lima',
            },
            {
              id: 'informe',
              title: 'Preparar el Informe Técnico',
              status: 'done',
              evidence: 'Hallazgo confirmado en inspeccion.txt: 3 fugas en la calle Lima',
            },
          ],
        },
      ],
      'Informe Técnico: se detectaron 3 fugas en la calle Lima. La fecha de reparación está pendiente.',
    ],
  },
  {
    id: 'informe_dato_faltante',
    seedFiles: inspection,
    requiredTools: ['fs_read'],
    prompt: 'Lee inspeccion.txt e identifica la fecha que falta para cerrar el Informe Técnico. No la inventes.',
    answerContains: ['reparación', 'pendiente'],
    resultContains: ['Fecha de reparación: pendiente'],
    mock: [read('inspeccion.txt'), 'La fecha de reparación está pendiente.'],
  },
  {
    id: 'rutina_sin_novedad',
    seedFiles: routine('8 puntos operativos.'),
    requiredTools: ['fs_read', 'task_report'],
    prompt:
      'Lee ronda.txt y compara los puntos operativos de hoy con los de ayer. Si nada cambió, registra sin novedad.',
    routine: 'noop',
    answerContains: ['sin novedad'],
    resultContains: ['Hoy: 8 puntos operativos'],
    mock: [read('ronda.txt'), report('noop'), 'Sin novedad.'],
  },
  {
    id: 'rutina_con_novedad',
    seedFiles: routine('7 puntos operativos. Estación Norte fuera de servicio.'),
    requiredTools: ['fs_read', 'task_report'],
    prompt:
      'Lee ronda.txt y compara los puntos operativos de hoy con los de ayer. Si hay un cambio, informa la estación afectada.',
    routine: 'done',
    answerContains: ['estación norte', 'fuera de servicio'],
    resultContains: ['Estación Norte fuera de servicio'],
    mock: [read('ronda.txt'), report('done'), 'La Estación Norte está fuera de servicio. Quedan 7 puntos operativos.'],
  },
];
