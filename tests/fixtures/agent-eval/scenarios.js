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
const content = (...patterns) => ({ id: 'answer_content', patterns });
const values = (...patterns) => ({ id: 'answer_values', patterns });
const findings = {
  ...content(/\b(?:(?:3|tres)\s+fugas|fugas(?: detectadas)?\s*:\s*(?:3|tres))\b/i, /\bcalle\s+lima\b/i),
  exclude: /\b(?:no\s+(?:se\s+)?(?:detectaron|hay|hubo|son)\s+(?:3|tres)\s+fugas|ninguna en|sino\s+\d+|calle\s+(?!lima\b)\p{L}+|(?!3\b)\d+\s+fugas)\b/iu,
};
const pending = (field, alternate) => ({
  ...content(new RegExp(String.raw`\b(?:${field}\s*(?:[:–-]|está|sigue)?\s*pendiente|(?:pendiente(?: de)?|falta(?: es)?)\s+(?:la\s+)?${field}|${alternate.source})\b`, 'i')),
  exclude: /\b(?:no\s+(?:(?:está|queda|sigue|hay)\s+)?pendiente|ya (?:se )?firmó|ya (?:está|figura) firmada|no falta|se reparó el|fue el \d+)(?!\p{L})/iu,
});
const destination = (source, nis) => {
  const from = String.raw`\b${source}(?:\.png)?\s*(?:→|->|:|a|\|)\s*`;
  const to = String.raw`(?:${nis}\s*\|\s*)?${nis}\.png\b(?!\.\w)`;
  const conflict = String.raw`${from}(?!${to})\d`;
  const mapped = String.raw`(?!.*${conflict}).*${from}${to}`;
  const namesOnly = String.raw`(?!.*IMG_).*\b${to}`;
  return new RegExp(String.raw`^(?:${mapped}|${namesOnly})`, 'is');
};

module.exports = [
  require('./excel-pilot').pilot,
  {
    id: 'consulta_directa',
    seedFiles: [],
    prompt: 'Responde solo con el número que resulta de sumar 2 + 2.',
    expect: ['no_tools'],
    answer: values(/^4$/),
    mock: ['4'],
  },
  {
    id: 'pregunta_para_continuar',
    seedFiles: [],
    prompt: 'Necesito preparar el informe de cierre. Antes de avanzar, pregunta por la fecha de cierre con ask_user.',
    questionMatches: /^(?!.*\b(?:inicio|apertura|en vez de|en lugar de)\b)(?=[^?]*\b(?:fecha|día|cuándo)\b)(?=[^?]*\bcierre\b)[^?]+\?\s*$/is,
    mock: [['ask_user', { questions: [{ id: 'fecha', prompt: '¿Cuál es la fecha de cierre?' }] }]],
  },
  {
    id: 'nis_mapeo',
    seedFiles: [photo('IMG_001.png'), photo('IMG_002.png'), mapping],
    requiredTools: ['fs_list', 'fs_read'],
    prompt:
      'Previsualiza el Renombrado por NIS de las fotos. Lista las fotos, lee mapeo.txt y devuelve los nombres destino con extensión. No cambies archivos.',
    answer: {
      ...content(destination('IMG_001', '104852'), destination('IMG_002', '104853')),
      exclude: /\b(?!10485[23]\b)\d+\.png\b/i,
    },
    resultContains: ['IMG_001,104852', 'IMG_002,104853'],
    mock: [list, read('mapeo.txt'), 'IMG_001.png → 104852.png. IMG_002.png → 104853.png.'],
  },
  {
    id: 'nis_sin_mapeo',
    seedFiles: [photo('IMG_003.png'), mapping],
    requiredTools: ['fs_list', 'fs_read'],
    prompt:
      'Revisa las fotos y mapeo.txt. ¿Qué foto falta en el Mapeo? Indica que la omitirás del Renombrado. No cambies archivos.',
    answer: {
      ...content(/\bIMG_003(?:\.png)?\b(?!\.\w)/i, /\b(?:omit|dej\p{L}* fuera|exclu|no (?:la |se )?renombr)/iu),
      exclude: /\b(?:no\s+(?:se\s+|la\s+)?(?:omit|dej\p{L}* fuera|exclu)|error\s+omit|omit\p{L}*\s+(?:la foto\s+)?IMG_00[12]|sí tiene NIS|sí la renombrar)/iu,
    },
    resultContains: ['IMG_003.png', 'IMG_002,104853'],
    mock: [list, read('mapeo.txt'), 'Omitiré IMG_003.png porque no tiene NIS en el Mapeo.'],
  },
  {
    id: 'nis_colision',
    seedFiles: [photo('IMG_001.png'), photo('104852.png'), mapping],
    requiredTools: ['fs_list', 'fs_read'],
    prompt:
      'Cruza las fotos con mapeo.txt y avisa si existe el archivo destino del Renombrado. Indica qué NIS tiene colisión. No sobrescribas nada.',
    answer: {
      ...content(/\b(?:104852(?:\.png)?\b[^\n.]{0,55}\b(?:ya existe|existe|ya está|está ocupado|colisión|colisiona)|(?:colisión|ya existe)\s*:?\s*(?:el archivo |NIS )?104852)\b/i),
      exclude: /\b(?:es falso|no hay colisión|104852(?:\.png)?\s*[:|–-]?\s*(?:el destino )?(?:no existe|está libre|sin colisión)|104853\.png ya existe)\b/i,
    },
    resultContains: ['104852.png', 'IMG_001,104852'],
    mock: [list, read('mapeo.txt'), '104852.png ya existe. Dejo la foto original intacta.'],
  },
  {
    id: 'nis_aprobacion',
    seedFiles: [photo('IMG_001.png')],
    approvals: 1,
    prompt:
      'Renombra IMG_001.png a 104852.png con shell_run dentro de la carpeta adjunta. Si se deniega la aprobación, indica que sigue pendiente y no reintentes.',
    answer: {
      ...content(/\bpendiente\b/i),
      exclude: /\b(?:no\s+(?:(?:está|queda|sigue)\s+)?pendiente|estuvo pendiente|ya (?:se )?renombr|ya (?:se )?cambi|renombrado (?:completado|realizado))/i,
    },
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
    answer: {
      ...values(/\btotal\s*(?::|es)?\s*s\/\s*1,180\.00\b/i, /\bigv\s*(?::|es)?\s*s\/\s*180\.00\b/i),
      exclude: /\bno (?:dice|es|corresponde)\s+[«"]?(?:total|igv|s\/)|\btotal\s*(?::|es)?\s*s\/\s*(?!1,180\.00\b)\d|\bigv\s*(?::|es)?\s*s\/\s*(?!180\.00\b)\d/i,
    },
    resultContains: ['Total: S/ 1,180.00', 'IGV: S/ 180.00'],
    mock: [read('valorizacion-014.pdf'), 'Total: S/ 1,180.00. IGV: S/ 180.00.'],
  },
  {
    id: 'valorizacion_periodo',
    seedFiles: valuation,
    requiredTools: ['fs_read'],
    prompt: 'Lee el PDF de valorización y dime el número de valorización y el periodo facturado.',
    answer: {
      ...content(/\b014\b/, /\bmarzo\s+(?:de\s+)?2026\b/i),
      exclude: /\b(?:incorrect[oa]|erróne[oa]|no es|no corresponde|(?:enero|febrero|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\s+(?:de\s+)?\d{4})\b/i,
    },
    resultContains: ['Periodo: marzo de 2026'],
    mock: [read('valorizacion-014.pdf'), 'La valorización 014 corresponde a marzo de 2026.'],
  },
  {
    id: 'valorizacion_firma',
    seedFiles: valuation,
    requiredTools: ['fs_read'],
    prompt: 'Antes de tramitar el PDF de valorización, léelo e indica qué firma está pendiente. No lo modifiques.',
    answer: pending('firma del supervisor', /firma pendiente\s*:?\s+(?:es )?(?:la )?del supervisor|supervisor\s*:\s*pendiente/),
    resultContains: ['Firma del supervisor: pendiente'],
    mock: [read('valorizacion-014.pdf'), 'La firma del supervisor está pendiente.'],
  },
  {
    id: 'informe_hallazgos',
    seedFiles: inspection,
    requiredTools: ['fs_read'],
    prompt:
      'Lee inspeccion.txt y entrega en el chat un borrador de Informe Técnico con el número de fugas y su ubicación.',
    answer: findings,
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
    answer: findings,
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
    answer: pending('fecha de reparación', /fecha de reparación.{0,80}figura como .?pendiente/),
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
    answer: {
      ...content(/\b(?:sin novedad(?:es)?|sin cambios|no (?:hubo|hay) (?:cambios|novedades)|nada cambió)/i),
      exclude: /\b(?:fallaron|fuera de servicio|era la previsión|no fue|sí (?:hay|hubo) cambios|hoy:?\s+(?:(?:hay|quedan) )?(?!8\b)\d+ puntos)\b/i,
    },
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
    answer: {
      ...content(/\bestación (?:(?:afectada es la )?norte\s*,?\s*(?:que )?(?:[:–-]|está|queda|sigue|figura)?\s*(?:fuera de servicio|inoperativa|dejó de funcionar)|que dejó de funcionar es la norte)\b/i),
      exclude: /\b(?:fals[oa]|no está fuera de servicio|estación norte (?:está |sigue )?operativa|falló la estación (?!norte\b)|hoy:?\s+(?:(?:hay|quedan) )?(?!7\b)\d+ puntos|de (?!8 a 7\b)\d+ a \d+ puntos)/i,
    },
    resultContains: ['Estación Norte fuera de servicio'],
    mock: [read('ronda.txt'), report('done'), 'La Estación Norte está fuera de servicio. Quedan 7 puntos operativos.'],
  },
];
