'use strict';

const PARAMETERS = {
  command: 'Comando de PowerShell',
  window_id: 'ID de ventana',
  pid: 'ID del proceso',
  element_token: 'Control observado',
  page_size: 'Máximo de archivos por página',
  file_id: 'ID del archivo remoto',
  values: 'Filas de celdas',
  worksheet: 'Nombre de la hoja',
  max_results: 'Máximo de mensajes',
  cc: 'Destinatarios en copia',
  to: 'Destinatarios principales',
  bcc: 'Destinatarios en copia oculta',
  page: 'Número de página',
  report: 'Datos actualizados del informe',
  destino: 'Carpeta de salida',
  files: 'Rutas de imágenes de origen',
  formato: 'Formato de conversión',
  calidad: 'Calidad de salida',
  optimize_jpeg: 'Optimizar la compresión JPEG',
  conversion_enabled: 'Convertir imágenes',
  resize_ancho: 'Ancho en píxeles',
  resize_alto: 'Alto en píxeles',
  keep_exif: 'Conservar metadatos EXIF',
  usar_rename: 'Renombrar archivos',
  patron: 'Patrón de nombres',
  secuencia: 'Numeración inicial',
  word_separator: 'Separador entre palabras',
  use_column_rename: 'Tomar nombres de una columna',
  mapping: 'Correspondencia entre claves y nombres',
  mapping_path: 'Ruta de la tabla de nombres',
  id_column: 'Columna con identificadores',
  rename_column: 'Columna con nombres nuevos',
  sequence_mode: 'Modo de numeración',
  use_filename_seq: 'Obtener secuencia del nombre original',
  markdown: 'Contenido de la página en Markdown',
  expected_revision_id: 'ID de revisión de la skill antes de editar',
  assumption: 'Supuesto reversible',
  unexpected_outcome: 'Resultado inesperado observado',
  questions: 'Preguntas para el usuario',
  id: 'Identificador del registro',
  prompt: 'Pregunta visible',
  header: 'Encabezado',
  multiSelect: 'Permite elegir varias opciones',
  options: 'Opciones ofrecidas',
  label: 'Etiqueta visible',
  description: 'Descripción del elemento',
  names: 'Nombres exactos',
  edits: 'Cambios en orden',
  find: 'Texto exacto que localizar',
  replace: 'Texto de sustitución',
  title: 'Título visible',
  w: 'Ancho en píxeles',
  h: 'Alto en píxeles',
  x: 'Coordenada horizontal',
  y: 'Coordenada vertical',
  html: 'Contenido HTML',
  artifact_id: 'ID del artefacto',
  board_ids: 'IDs de mesas de trabajo',
  boards: 'Mesas de trabajo',
  css: 'Estilos CSS',
  props: 'Propiedades del componente',
  notes: 'Notas del lienzo',
  kind: 'Clase de elemento',
  text: 'Contenido de texto',
  color: 'Color solicitado',
  remove: 'Elementos que quitar',
  expected_revision: 'Revisión leída antes de editar',
  operations: 'Operaciones en orden',
  op: 'Operación a aplicar',
  depth: 'Profundidad del árbol',
  tag: 'Etiqueta del elemento',
  limit: 'Máximo por página',
  fill: 'Relleno',
  guide: 'Guía de composición',
  number_from: 'Número inicial',
  number_to: 'Número final',
  output_mode: 'Modo de salida',
  path: 'Ruta del recurso',
  detail_offset: 'Inicio del detalle',
  offset: 'Posición inicial desde cero',
  verify_content: 'Comprobar el contenido generado',
  images: 'Imágenes para mostrar',
  script: 'Código de la interacción',
  data: 'Datos de la vista',
  spreadsheet_path: 'Ruta de la hoja de cálculo',
  demo: 'Activar demostración',
  allow_send: 'Permitir respuestas desde la vista',
  refresh: 'Actualizar antes de consultar',
  topic: 'Tema del recuerdo',
  content: 'Contenido solicitado',
  status: 'Estado del elemento',
  next_step: 'Siguiente paso pendiente',
  entity_type: 'Tipo de entidad',
  aliases: 'Nombres alternativos',
  query: 'Texto de búsqueda',
  type: 'Tipo de elemento',
  steps: 'Pasos ordenados',
  tool: 'Nombre de la herramienta',
  purpose: 'Finalidad del paso',
  job_id: 'ID del proceso en segundo plano',
  output_id: 'Referencia de la salida en este chat',
  stream: 'Canal de salida',
  skill_id: 'ID de la skill',
  done_when: 'Criterio verificable de cierre',
  constraints: 'Restricciones del encargo',
  updates: 'Cambios por ID de paso',
  evidence: 'Comprobación observada',
  evidence_ref: 'Referencia de la comprobación',
  dependencies: 'Pasos previos obligatorios',
  ref: 'Referencia observada',
  file_index: 'Índice del archivo',
  sha256: 'Huella SHA-256 del archivo revisado',
  printer_name: 'Nombre de la impresora',
  copies: 'Número de copias',
  pages: 'Páginas para imprimir',
  duplex: 'Impresión a doble cara',
  quality: 'Calidad de impresión',
  layers: 'Capas del lienzo',
  name: 'Nombre del elemento',
  value: 'Valor asignado',
  pageIndex: 'Índice de página',
  index: 'Posición en la lista',
  '--translate-x': 'Desplazamiento horizontal',
  '--translate-y': 'Desplazamiento vertical',
  '--width': 'Ancho',
  '--height': 'Alto',
  '--font-family': 'Tipografía',
  '--color': 'Color de texto',
  '--background-color': 'Color de fondo',
  '--text-align': 'Alineación del texto',
  meta: 'Metadatos de capa',
  fields: 'Campos del formulario',
  key: 'Clave del campo',
  button: 'Botón del ratón',
  keys: 'Secuencia de teclas',
  amount: 'Cantidad de desplazamiento',
  old: 'Fragmento original exacto',
  new: 'Texto nuevo',
  replace_all: 'Reemplazar todas las coincidencias',
  action: 'Operación solicitada',
  ops: 'Cambios de memoria',
  timeout_s: 'Espera máxima en segundos',
  condition: 'Condición de activación',
  due_at: 'Vencimiento ISO 8601 con zona',
  every_minutes: 'Intervalo de repetición en minutos',
  at_local_time: 'Hora local HH:MM',
  days_of_week: 'Días de 0 a 6',
  cron: 'Expresión cron de cinco campos',
  timezone: 'Zona horaria IANA',
  window_minutes: 'Margen en minutos',
  apps: 'Aplicaciones incluidas',
  trigger: 'Evento de activación',
  pattern: 'Patrón de coincidencia',
  task_id: 'ID del encargo',
  spreadsheet_id: 'ID de la hoja de cálculo',
  range: 'Rango de celdas',
  key_column: 'Columna identificadora',
  agent: 'ID o nombre único del agente',
  instructions: 'Instrucciones del agente',
  skill_ids: 'IDs de skills permitidas',
  tools: 'Herramientas disponibles',
  seconds: 'Duración en segundos',
  session_id: 'ID de conversación',
  from: 'Remitente',
  subject_contains: 'Fragmento del asunto',
  repo: 'Repositorio',
  run_id: 'ID de ejecución',
  branch: 'Rama de Git',
  url: 'Dirección de destino',
  expect_status: 'Estado HTTP esperado',
  method: 'Método HTTP',
  secret_name: 'Nombre del secreto guardado',
  scope: 'Alcance permitido',
  ttl_minutes: 'Vigencia en minutos',
  host: 'Servidor autorizado',
  handle: 'Referencia del pase',
  json_body: 'Cuerpo JSON',
  identity: 'Identidad acordada',
  role: 'Rol del agente',
  tone: 'Tono de respuesta',
  avatar: 'Imagen del agente',
  force: 'Forzar la operación',
  folder_id: 'ID de carpeta',
  folder_name: 'Nombre de carpeta',
  dest_folder_id: 'ID de carpeta de destino',
  only_completos: 'Incluir solo registros completos',
  enabled: 'Activar seguimiento',
  filename: 'Nombre del archivo',
  rows: 'Filas de datos',
  format: 'Formato de salida',
  orientation: 'Orientación de página',
  folio_start: 'Folio inicial',
  layout: 'Distribución en página',
  expected_updated_at: 'Última actualización observada',
  input: 'Datos de entrada',
  is_favorite: 'Marcar como favorito',
  sort_order: 'Posición de orden',
  is_done: 'Marcar como terminada',
  priority: 'Prioridad de la tarea',
  assignee_id: 'ID de la persona asignada',
  start_date: 'Fecha de inicio',
  due_date: 'Fecha de entrega',
  body: 'Cuerpo del mensaje',
  checked: 'Estado de selección',
  scale: 'Factor de escala',
  ids: 'IDs de los elementos',
  done_means: 'Criterio de cierre',
  decisions: 'Decisiones del encargo',
  explored: 'Opciones consideradas',
  decided: 'Decisiones aprobadas',
  blockers: 'Obstáculos pendientes',
  scheduled_task_id: 'ID del seguimiento programado',
  ask: 'Decisión solicitada',
  recommended: 'Opción recomendada',
  note: 'Nota de seguimiento',
  expected_version: 'Versión observada antes del cambio',
  chat: 'Chat de destino',
  subject: 'Asunto del mensaje',
  item_id: 'ID del expediente',
  mail_id: 'ID del mensaje',
  why: 'Motivo de la propuesta',
  outcome: 'Resultado del encargo',
  summary: 'Resumen de resultados',
  provider: 'Proveedor elegido',
  reason: 'Motivo',
  task: 'Encargo autocontenido',
  message: 'Texto del mensaje',
  room_id: 'ID de sala',
  assignment: 'Encargo estructurado',
  objective: 'Objetivo verificable',
  inputs: 'Datos de partida',
  include_current: 'Incluir la conversación actual',
  message_id: 'ID del mensaje',
  before: 'Mensajes anteriores',
  after: 'Mensajes posteriores',
};

function describe(schema, key) {
  const result = { ...schema };
  if (key && !result.description && Object.hasOwn(PARAMETERS, key)) result.description = PARAMETERS[key];
  if (schema.properties) {
    result.additionalProperties = false;
    result.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([name, prop]) => [name, describe(prop, name)]),
    );
  }
  if (schema.items) result.items = describe(schema.items);
  return result;
}

const TYPES = new Set(['object', 'array', 'string', 'integer', 'number', 'boolean', 'null']);

function validateNode(schema, path, parameter) {
  const fail = (reason) => {
    throw new Error('Esquema de ' + path + ': ' + reason);
  };
  const types = [schema?.type].flat();
  if (!types.length || !types.every((type) => TYPES.has(type))) fail('falta tipo válido');
  if (parameter && !schema.description?.trim()) fail('falta descripción');
  if (
    schema.enum !== undefined &&
    (!Array.isArray(schema.enum) ||
      !schema.enum.length ||
      schema.enum.some((value) => require('./agent-mcp-proxy').validate({ type: schema.type }, value)))
  )
    fail('enum inválido');
  if (path.endsWith('.action') && !schema.enum) fail('falta enum de acciones');
  for (const [min, max] of [
    ['minimum', 'maximum'],
    ['minLength', 'maxLength'],
    ['minItems', 'maxItems'],
  ]) {
    for (const bound of [min, max]) {
      if (schema[bound] === undefined) continue;
      if (
        !Number.isFinite(schema[bound]) ||
        (min !== 'minimum' && (!Number.isInteger(schema[bound]) || schema[bound] < 0))
      )
        fail('límite inválido en ' + bound);
    }
    if (schema[min] > schema[max]) fail('límites incompatibles');
  }
  if (types.includes('array')) validateNode(schema.items, path + '[]', false);
  if (!schema.properties) return;
  if (!types.includes('object') || Array.isArray(schema.properties) || typeof schema.properties !== 'object')
    fail('propiedades inválidas');
  if (schema.additionalProperties !== false) fail('admite parámetros desconocidos');
  for (const key of schema.required || []) if (!Object.hasOwn(schema.properties, key)) fail('falta ' + key);
  for (const [key, prop] of Object.entries(schema.properties)) validateNode(prop, path + '.' + key, true);
}

function validateToolSchema(spec) {
  if (spec.inputSchema?.type !== 'object' || !spec.inputSchema.properties)
    throw new Error('Esquema inválido de ' + spec.name);
  validateNode(spec.inputSchema, spec.name, false);
}

const ACCESS_LABELS = new Map([
  ['efecto: requiere aprobación salvo en Acceso completo', 'Requiere aprobación salvo en Acceso completo.'],
  ['efecto: requiere aprobación del usuario', 'Requiere aprobación.'],
  ['efecto: requiere aprobación', 'Requiere aprobación.'],
  ['solo lectura en el navegador aislado del agente', 'Solo lectura en navegador aislado.'],
  ['solo lectura', 'Solo lectura.'],
  ['sin efectos', 'Sin efectos.'],
]);

function providerToolDescription(spec) {
  const text = String(spec.description || spec.name);
  if (spec.kind === 'mcp' || spec.mcp_server) return text;
  if (spec.name === 'subagent_run' || spec.name === 'agent_delegate')
    return text.replace(require('./agent-shared').shared.DELEGATION_GUIDE, '').trim();
  const prefix = /^[\p{L} ]+ · (\w+) \(([^)]+)\): /u.exec(text);
  if (!prefix || prefix[1] !== spec.name) return text;
  const label = ACCESS_LABELS.get(prefix[2]);
  if (!label || prefix[2].startsWith('efecto:') !== !!spec.gated) return text;
  return `${label} ${text.slice(prefix[0].length)}`;
}

function providerToolDefinition(spec) {
  return {
    name: spec.name,
    description: providerToolDescription(spec),
    parameters:
      spec.inputSchema && typeof spec.inputSchema === 'object' ? spec.inputSchema : { type: 'object', properties: {} },
  };
}

module.exports = { describe, validateToolSchema, providerToolDefinition };
