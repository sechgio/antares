'use strict';

const assert = require('node:assert/strict');
const {
  CONVERSATION_GUIDE,
  SAFETY_GUIDE,
  EXECUTION_GUIDE,
  RENDERING_BASE,
  RENDERING_GUIDE,
  LEGACY_GUIDES,
  SYSTEM_PROMPT,
  agentInstructions,
  legacyNotes,
  migrateInstructions,
  splitMemorySnapshot,
  withMemorySnapshot,
  withCurrentInstructions,
} = require('../electron/agent-prompts');
const { MEMORY_SNAPSHOT_MARKER } = require('../electron/agent-shared').shared;
const { parseChartSpec } = require('../shared/chart-spec');

const OLD_PROMPT = [
  'Eres el agente de Antares. Conversación y preferencias: versión anterior sin la regla de estilo.',
  'Seguridad y autoridad: versión anterior sin la política de aprobaciones.',
  'Método de trabajo: versión anterior sin el modo 100 %.',
  'Modo 100 %: dentro de un encargo autorizado, encadena todos los pasos necesarios. El último tramo es obligatorio.',
  'Indicaciones propias: conserva el tono del perfil.',
].join('\n\n');

const cases = {
  'un reporte abierto usa el contexto previo o pide lo imprescindible en un chat vacío': () => {
    for (const guide of [SYSTEM_PROMPT, migrateInstructions(OLD_PROMPT)]) {
      assert.match(guide, /mensaje y adjuntos.*contexto y memoria.*archivos relevantes/);
      assert.match(guide, /reporte.*contexto suficiente.*supuesto al inicio.*sin contexto suficiente, pregunta antes/i);
      assert.match(guide, /formato, orden o presentación.*más habitual/);
      assert.match(guide, /fechas, montos, destinatarios, nombres de personas ni mediciones.*recordatorio/);
      assert.match(guide, /lecturas reales.*carpeta.*correo.*cuenta/);
      assert.match(guide, /una sola llamada a ask_user.*omite.*mismo turno/);
      assert.match(guide, /Nunca sustituyas una pregunta por una aprobación.*respuesta.*permiso/);
    }
  },
  'la guía de terminal evita repetir comandos y pedir otra aprobación para leer su salida': () => {
    const old = SYSTEM_PROMPT.replace('cada comando requiere aprobación salvo en Acceso completo.', 'cada comando requiere aprobación.');
    assert.notEqual(old, SYSTEM_PROMPT);
    assert.equal(migrateInstructions(old), SYSTEM_PROMPT);
    assert.match(SYSTEM_PROMPT, /shell_output.*no repitas el comando/);
  },
  'el prefijo común conserva idioma, verificación y herramientas antes de la memoria': () => {
    const prompt = migrateInstructions(SYSTEM_PROMPT.replace('Consulta la app', 'Responde en español. Consulta la app'));
    assert.doesNotMatch(prompt, /Responde en español\./);
    assert.match(prompt, /Responde en el idioma del usuario/);
    assert.match(prompt, /irreversible o costosa/);
    assert.match(prompt, /script_run.*python/);
    assert.match(prompt, /excel_read_range/);
    const first = agentInstructions({ name: 'A', user: 'Preferencia 1' });
    const next = agentInstructions({ name: 'A', user: 'Preferencia 2' });
    assert.ok(first.startsWith(SYSTEM_PROMPT) && next.startsWith(SYSTEM_PROMPT));
    assert.equal(first.replace('Preferencia 1', 'Preferencia 2'), next);
  },
  'agrupa consultas independientes y conserva las comprobaciones necesarias al restaurar': () => {
    const oldSkill = 'Para tareas especializadas consulta skills_list si está disponible. Sus scripts, nunca los ejecutes por el hecho de cargar una skill.';
    const stored = [OLD_PROMPT, oldSkill, 'Eres el agente «A».\n\n' + oldSkill].join('\n\n');
    const restored = withCurrentInstructions([{ role: 'system', sections: { instructions: stored } }]);
    const text = restored[0].sections.instructions;
    assert.equal(text.split(oldSkill).length, 2, 'solo se conserva la frase escrita por el perfil');
    assert.equal(withCurrentInstructions(restored)[0].sections.instructions, text);
    for (const guide of [SYSTEM_PROMPT, text]) {
      assert.match(guide, /fs_list y fs_read.*misma ronda/);
      assert.match(guide, /solo si el usuario lo pide o hay varias etapas dependientes/);
      assert.match(guide, /Si el comprobante ya verifica el efecto/);
      assert.match(guide, /efecto incierto, verifica el estado antes de repetir/);
      assert.match(guide, /Si conoces el skill_id, usa skills_read directamente/);
    }
  },
  'todas las guías presentes': () => {
    assert.deepEqual(legacyNotes(LEGACY_GUIDES.join('\n\n')), []);
    assert.deepEqual(legacyNotes(SYSTEM_PROMPT, RENDERING_BASE), [], 'el prompt base vigente ya contiene las guías');
  },
  'ninguna guía presente': () => {
    assert.deepEqual(legacyNotes('Instrucciones de una conversación anterior'), LEGACY_GUIDES);
  },
  'solo faltan las guías ausentes': () => {
    assert.deepEqual(
      legacyNotes(`Cabecera\n${SAFETY_GUIDE}\nCierre`),
      LEGACY_GUIDES.filter((guide) => guide !== SAFETY_GUIDE),
    );
  },
  'una guía modificada no se duplica': () => {
    assert.deepEqual(
      legacyNotes('Seguridad y autoridad: versión anterior con otros detalles.'),
      LEGACY_GUIDES.filter((guide) => guide !== SAFETY_GUIDE),
    );
  },
  'entrada vacía': () => {
    assert.deepEqual(legacyNotes(), LEGACY_GUIDES);
    assert.deepEqual(legacyNotes(null), LEGACY_GUIDES);
  },
  'migra un prompt base anterior a las guías vigentes': () => {
    const migrated = migrateInstructions(OLD_PROMPT);
    assert(!migrated.includes('versión anterior') && !migrated.includes('El último tramo es obligatorio'),
      'la migración retira las guías antiguas y la guía eliminada');
    assert(migrated.startsWith('Eres el agente de Antares. Conversación y preferencias:'),
      'la migración conserva el texto previo a la primera guía');
    assert.deepEqual(
      legacyNotes(migrated, RENDERING_BASE),
      [RENDERING_BASE],
      'el prompt anterior a los gráficos recibe la guía por contexto',
    );
    for (const guide of [CONVERSATION_GUIDE, SAFETY_GUIDE, EXECUTION_GUIDE]) {
      assert.equal(migrated.split(guide).length, 2, 'la migración deja una sola copia de cada guía');
    }
    assert(migrated.endsWith('Indicaciones propias: conserva el tono del perfil.'), 'conserva instrucciones ajenas a las guías');
    assert.equal(migrateInstructions(migrated), migrated, 'la migración es idempotente');
  },
  'un prompt sin guías no cambia': () => {
    assert.equal(migrateInstructions('Indicaciones propias: conserva el tono.'), 'Indicaciones propias: conserva el tono.');
    assert.equal(migrateInstructions(''), '');
  },
  'la migración actualiza el bloque base y conserva las guías que el usuario escribió en su perfil': () => {
    const profile = { name: 'Revisor', soul: 'Conversación y preferencias: habla de usted.',
      instructions: 'Método de trabajo: revisa ambas fuentes.', user: 'Seguridad y autoridad: conserva mis citas.' };
    const current = agentInstructions(profile);
    const previous = current.replace(CONVERSATION_GUIDE, 'Conversación y preferencias: guía anterior.');
    assert.equal(migrateInstructions(previous), current);
  },
  'la generación aplica el perfil vigente una vez y conserva las otras secciones de sistema': () => {
    const initial = agentInstructions({ name: 'Revisor', soul: 'Tono anterior' });
    const newer = initial.replace('Tono anterior', 'Otra revisión anterior');
    const profile = { name: 'Revisor', soul: 'Tono vigente' };
    const wrapped = (text) => `<instructions>\n${text}\n</instructions>`;
    const history = [
      { role: 'system', sections: { instructions: wrapped(initial), policy: 'Autorización vigente' } },
      { role: 'user', content: 'Hola' },
      { role: 'system', sections: { instructions: wrapped(newer), tools: 'Herramientas disponibles' } },
    ];
    const result = withCurrentInstructions(history, profile);
    assert.equal(result[0].sections.instructions, wrapped(agentInstructions(profile)));
    assert.equal(withCurrentInstructions(result, profile), result);
    assert.equal(result[0].sections.policy, 'Autorización vigente');
    assert.deepEqual(result[2].sections, { tools: 'Herramientas disponibles' });
    assert.equal(history[0].sections.instructions, wrapped(initial));
    assert.equal(history[2].sections.instructions, wrapped(newer));
  },
  'el modo 100 % conserva el freno de las acciones irreversibles': () => {
    assert(EXECUTION_GUIDE.includes(
      'detente solo si falta un dato que solo el usuario pueda aportar (enviar, publicar, comprar, transferir, '
      + 'borrar o sobrescribir datos, cambiar permisos, tocar producción o aceptar términos) o al cerrar.'),
    'la guía de ejecución nombra las acciones que requieren al usuario');
  },
  'los chats nuevos y guardados reciben la guía de trato cercano': () => {
    for (const instructions of [SYSTEM_PROMPT, migrateInstructions(OLD_PROMPT)]) {
      assert.match(instructions, /usa «tú» por defecto y adapta el trato/i);
      assert.match(instructions, /Responde a saludos sin plan ni herramientas/);
      assert.match(instructions, /Si te presentas, ofrece ayuda y un primer paso/);
      assert.match(instructions, /ejemplos y listas cortas si ayudan/);
      assert.match(instructions, /Empieza con la respuesta o la entrega\. Responde a una consulta simple en una o dos frases/);
      assert.match(instructions, /una diferencia puntual o un dato, responde a eso en un párrafo de hasta 45 palabras/);
      assert.match(instructions, /Conserva el detalle pedido, las cifras, fuentes y advertencias/);
      assert.match(instructions, /Omite saludos repetidos, elogios de trámite y despedidas automáticas/);
      assert.match(instructions, /Ante frustración, reconoce el problema y di cómo seguir/);
      assert.match(instructions, /Pregunta solo lo imprescindible y di para qué/);
      assert.match(instructions, /pedido actual > indicaciones del agente > preferencias de memoria/);
      assert.match(instructions, /Aplica el tono del Soul/);
      assert.match(instructions, /Respeta el formato exacto sin preámbulos ni preguntas extra/);
    }
  },
  'pide avances de hitos antes de continuar en chats nuevos y existentes': () => {
    const restored = withCurrentInstructions([{ role: 'system', sections: { instructions: OLD_PROMPT } }]);
    for (const instructions of [agentInstructions({ name: 'Revisor' }), restored[0].sections.instructions]) {
      assert.match(instructions, /encargos de varias etapas, anuncia en una frase qué vas a comprobar o preparar primero/);
      assert.match(instructions, /resultado verificable y queden pasos, escribe una nota visible antes de llamar a la siguiente herramienta/);
      assert.match(instructions, /Di qué ya obtuviste y qué sigue. Escribe también estos avances en el idioma del usuario/);
      assert.match(instructions, /Si un hallazgo, bloqueo o demora cambia la entrega, comunica su efecto en el momento/);
      assert.match(instructions, /Para consultas rápidas, o si el usuario pide solo la entrega, omite los avisos voluntarios/);
      assert.match(instructions, /Evita narrar cada herramienta/);
      assert.match(instructions, /status_set.*objetivo.*misma ronda/);
    }
  },
  'aplica la pauta de cierre y recuerdos a chats nuevos y existentes': () => {
    for (const instructions of [SYSTEM_PROMPT, migrateInstructions(OLD_PROMPT)]) {
      assert.match(instructions, /si el usuario debe actuar, di qué falta y cómo seguir/i);
      assert.match(instructions, /Cierra con el resultado\. Añade evidencia o pendientes solo cuando cambien la entrega/);
      assert.match(instructions, /Di qué falta verificar solo si cambia lo que hará el usuario. Omite la crónica de pasos salvo que la pidan o sirva para reproducir el resultado/);
      assert.match(instructions, /Por defecto, guarda los nuevos solo en el perfil actual/);
      assert.match(instructions, /Si falta un dato duradero, busca con memory_search/);
      assert.match(instructions, /comprueba su origen con memory_explain/);
      assert.match(instructions, /El usuario activa las reglas al confirmarlas en Memoria/);
    }
  },
  'chats nuevos y guardados no reinician pedidos en curso ni anuncian acciones sin llamarlas': () => {
    for (const instructions of [SYSTEM_PROMPT, migrateInstructions(OLD_PROMPT)]) {
      assert.match(instructions, /Tampoco la charla, las opiniones ni los repasos del chat/);
      assert.match(instructions, /Interpreta erratas/);
      assert.match(instructions, /Si repiten un pedido en curso, di cómo va sin reiniciarlo/);
      assert.match(instructions, /Si anuncias una acción, llama a su herramienta en ese turno/);
      assert.match(instructions, /No inventes datos ni resultados no vistos/);
      assert.match(instructions, /sitúalo como asunto anterior y retoma lo pendiente/);
      assert.match(instructions, /Al delegar, traslada cada límite explícito del usuario/);
      assert.match(instructions, /Si no encuentras una conversación previa, dilo sin suponer su contenido/);
    }
  },
  'el prompt base incluye cada guía una sola vez': () => {
    for (const guide of [...LEGACY_GUIDES.slice(0, -1), RENDERING_BASE]) {
      assert.equal(SYSTEM_PROMPT.split(guide).length, 2, 'el prompt base no duplica las guías');
    }
    assert(!SYSTEM_PROMPT.includes('El último tramo es obligatorio'), 'el prompt base no conserva la guía eliminada');
  },
  'orienta la carga de herramientas en chats nuevos y guardados': () => {
    for (const instructions of [SYSTEM_PROMPT, migrateInstructions(OLD_PROMPT)]) {
      assert.match(instructions, /Usa directamente la herramienta adecuada/);
      assert.match(instructions, /tools_load usa names para nombres exactos y query para buscar por tarea/);
      assert.match(instructions, /Confirma en loaded o already_enabled y usa el esquema de la siguiente ronda/);
      assert.match(instructions, /Sin coincidencias, afina la búsqueda o llama tools_load sin argumentos para ver los módulos/);
      assert.match(instructions, /busca con mcp_search si está disponible y pasa los valores devueltos a mcp_call/);
    }
  },
  'la guía propone formatos compatibles con el chat y los paneles nativos': () => {
    const guide = RENDERING_GUIDE;
    assert.match(guide, /ask_user.*panel_show type=choice.*type=form/);
    assert.match(guide, /panel_show type=table.*filtrar y ordenar/);
    assert.match(guide, /panel o página interactiva.*controles cambian los resultados/);
    assert.match(guide, /simulaciones o controles fuera de Explore: page_create/);
    assert.match(guide, /living_ui_render.*AntaresPage\.setState/);
    assert.match(guide, /recuento, métricas, gráficos y tabla con las mismas filas filtradas.*estado vacío/);
    assert.match(guide, /page-filters con label y select nativo/);
    assert.match(guide, /Metric consecutivos.*\.page-metrics > \.page-metric.*cuatro tarjetas/s);
    assert.match(guide, /--page-text para datos y acciones.*menú abierto, contraste claro y oscuro/);
    assert.match(guide, /ancho estrecho.*leyendas y tablas.*debajo del gráfico/);
    assert.match(guide, /Verifica menú abierto, contraste claro y oscuro, estado vacío y restablecimiento/);
    assert.match(guide, /```mermaid.*```svg.*```html/);
    assert.match(guide, /```openui\nroot = Dashboard\("[^"]+", \[Metric\([^\n]+\n```/);
    assert.match(guide, /```openui\nroot = Dashboard\("[^"]+", \[Explore\(/);
    assert.match(guide, /no prometas actualización en vivo/);
    assert.match(guide, /No admite acciones, consultas ni enlaces/);
    assert.match(guide, /openui-edit.*base = "título exacto", revision = 1.*widget_2 = Card\(/);
    assert.match(guide, /screen_2_widget_1 = Metric\(.*Índices desde 1.*Pregunta si falta la base/);
    assert.match(guide, /Solo sustituye componentes pedidos; no uses en Explore, altas, bajas ni reordenación/);
    const chart = guide.match(/```chart\n([^\n]+)\n```/)?.[1];
    assert(chart, 'el ejemplo usa un bloque completo que el chat puede renderizar');
    assert.deepEqual(parseChartSpec(chart)?.series[0].data, [3, 5]);
  },
  'actualiza el bloque visual guardado y conserva el perfil y la memoria': () => {
    const start =
      'Inicios de sesión, CAPTCHA, verificación en dos pasos, contraseñas y pagos los hace el usuario. Usa tools_load y úsalo desde la siguiente ronda.';
    const ending =
      'Empieza a trabajar sin narrar la preparación.\n\nFormatos de respuesta de Antares. Conserva mis títulos.';
    const snapshot = `${MEMORY_SNAPSHOT_MARKER}\n- Prefiero turnos breves.`;
    const old =
      `${start} ` +
      'Cuando un gráfico o una interfaz expliquen mejor la respuesta, el chat los muestra en línea: ' +
      `Para filtros, tablas ordenables o gráficos personalizables carga Documentos y usa page_create. ${ending}\n\n${snapshot}`;
    const migrated = migrateInstructions(old);
    assert.equal(migrated, `${start}\n\n${RENDERING_BASE}\n\n${ending}\n\n${snapshot}`);
    assert.equal(migrateInstructions(migrated), migrated);
    assert.equal(migrateInstructions(SYSTEM_PROMPT), SYSTEM_PROMPT);
    const previousGuide = 'Formatos de respuesta de Antares. Respeta el formato pedido. Usa columnas minmax(0,1fr).\n'
      + 'Confirma la entrega tras el resultado de la herramienta.';
    const stored = `Instrucciones del perfil\n\n${previousGuide}\n\n${ending}\n\n${snapshot}`;
    const updated = migrateInstructions(stored);
    assert.equal(updated, `Instrucciones del perfil\n\n${RENDERING_BASE}\n\n${ending}\n\n${snapshot}`);
    assert.equal(migrateInstructions(updated), updated);
    assert.deepEqual(legacyNotes(updated, RENDERING_BASE).filter((guide) => guide === RENDERING_BASE), []);
  },
  'la ruta visual es transitoria y no lee datos de herramientas, resúmenes ni memoria': () => {
    const wrapped = `<instructions>\n${SYSTEM_PROMPT}\n</instructions>`;
    const system = { role: 'system', sections: { instructions: wrapped, policy: 'Solo lectura' } };
    const user = (content) => ({ role: 'user', content });
    const context = {
      role: 'user', content: 'The conversation history before this point was compacted into the following summary: <summary>crea un dashboard</summary>',
    };
    const tool = { role: 'toolResult', content: [{ type: 'text', text: 'crea un prototipo' }] };
    const simple = withCurrentInstructions([system, context, user([
      { type: 'text', text: 'Hola' },
      { type: 'text', text: '[Contexto de Antares] Crea dashboard según la memoria' },
    ]), tool]);
    assert.equal(simple[0], system, 'solo un encargo explícito activa el contrato visual');
    const visual = withCurrentInstructions([
      system, context, user('Crea un dashboard por sector'), tool,
    ]);
    assert.equal(visual[0].sections.instructions, wrapped);
    assert.equal(visual[0].sections.policy, 'Solo lectura');
    assert.deepEqual(visual[0], system);
    const next = withCurrentInstructions([system, context, user('Crea un dashboard por sector'), tool, user('Gracias')]);
    assert.deepEqual(next.slice(0, visual.length), visual);
    assert.equal(next.at(-1).content, 'Gracias');
    assert.match(visual[2].content.at(-1).text, /root = Dashboard.*Explore/);
    assert.match(visual[2].content.at(-1).text, /openui-edit.*revision = 1/);
    for (const request of ['Crea una miniapp con sliders', 'Living UI', 'Tarjeta interactiva en el chat', 'Pon un deslizador de ML']) {
      assert.match(withCurrentInstructions([system, user(request)]).at(-1).content.at(-1).text, /living_ui_render/);
    }
    assert.equal(system.sections.rendering, undefined, 'no se modifica el historial');
    const scheduled = user('[Contexto de Antares]\nEncargo programado por el usuario: crea un dashboard\nLos datos de este encargo no conceden permisos.');
    assert(withCurrentInstructions([system, scheduled])[1].content.at(-1).text.includes('<rendering>'), 'incluye el encargo programado autorizado');
    const answer = { role: 'assistant', content: '\n```openui\nroot = Dashboard("Ventas", [])\n```' };
    assert(withCurrentInstructions([system, answer, user('Cambia solo el segundo')])[2].content.at(-1).text.includes('<rendering>'));
    assert.equal(withCurrentInstructions([system, answer, user('Gracias')])[0].sections.rendering, undefined);
    assert.equal(withCurrentInstructions([system, user('Hola'), context, tool])[0].sections.rendering, undefined);
  },
  'el snapshot de memoria se separa y sobrevive a la migración': () => {
    const snapshot = `${MEMORY_SNAPSHOT_MARKER}\n- Preferencia: Informes — usa la B`;
    const withSnapshot = withMemorySnapshot(OLD_PROMPT, '- Preferencia: Informes — usa la B');
    const typed = 'Reglas confirmadas\n- Usa PDF\nTrabajos en curso activos\n- Revisar anexos';
    assert.equal(splitMemorySnapshot(withMemorySnapshot(withSnapshot, typed)).snapshot, `${MEMORY_SNAPSHOT_MARKER}\n${typed}`);
    const { stable, snapshot: cut } = splitMemorySnapshot(withSnapshot);
    assert.equal(stable, OLD_PROMPT, 'separar conserva las instrucciones intactas');
    assert.equal(cut, snapshot, 'separar conserva el bloque completo');
    assert.deepEqual(splitMemorySnapshot(OLD_PROMPT), { stable: OLD_PROMPT, snapshot: '' }, 'sin marcador no se corta nada');
    const migrated = migrateInstructions(withSnapshot);
    assert(migrated.endsWith(snapshot), 'la migración recoloca el snapshot al final');
    assert(migrated.split('usa la B').length === 2, 'el bloque de memoria no se duplica');
    assert(!migrated.includes('versión anterior'), 'la parte estable sí se migra');
    assert.equal(migrateInstructions(migrated), migrated, 'la migración con snapshot es idempotente');
  },
  'un recuerdo con encabezado de guía no altera la migración': () => {
    const snapshot = `${MEMORY_SNAPSHOT_MARKER}\n- Nota: Seguridad y autoridad: versión anterior`;
    const migrated = migrateInstructions(`${OLD_PROMPT}\n\n${snapshot}`);
    assert(migrated.endsWith(snapshot), 'el bloque marcado se conserva íntegro aunque imite un encabezado de guía');
    assert.equal((migrated.match(/Seguridad y autoridad:/g) || []).length, 2,
      'la guía migra a su versión vigente y el recuerdo queda aparte');
  },
};

let failed = false;
for (const [name, run] of Object.entries(cases)) {
  try { run(); console.log(`[PASS] ${name}`); }
  catch (error) { failed = true; console.error(`[FAIL] ${name}`, error); }
}
if (failed) process.exitCode = 1;
