'use strict';

const MAX_FILL_FIELDS = 16;

const WAIT_MAX_MS = 15_000;
const WAIT_STEP_MS = 250;

const REF = { type: 'string', description: 'Referencia «ref» de un elemento devuelto por web_read' };
const TOOLS = {
  web_open: [
    'Abre una página solicitada en el navegador del agente y devuelve su estado. Prefiere el conector autorizado si ofrece la operación. ' +
      'Para pasos sensibles usa web_handover por separado y verifica la página al volver.',
    {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description:
            'Dirección http(s), búsqueda o ruta de un archivo local previsualizable ' +
            '(.html, .pdf o imagen) del espacio de trabajo (o file://) para verlo en vista previa con recarga en vivo; para leer otro archivo local usa fs_read',
        },
        mode: {
          type: 'string',
          enum: ['ephemeral', 'persistent'],
          description:
            'ephemeral: sesión en memoria que se borra al terminar la tarea, para buscar y leer sitios públicos; ' +
            'persistent: conserva cookies e inicios de sesión, solo si la tarea necesita una sesión iniciada o el usuario lo pide. ' +
            'Por defecto, el modo del perfil del agente',
        },
      },
      required: ['url'],
    },
    false,
  ],
  web_read: [
    'Leer el texto y los elementos interactivos de la página actual: primero los visibles, con su estado; ' +
      'incluye marcos del mismo sitio y componentes con shadow DOM',
    {
      type: 'object',
      properties: { offset: { type: 'integer', minimum: 0, description: 'Carácter inicial del texto' } },
    },
    false,
  ],
  web_screenshot: [
    'Capturar la página actual del navegador del agente',
    {
      type: 'object',
      properties: { full_page: { type: 'boolean', description: 'Capturar toda la página, incluido lo que no se ve' } },
    },
    false,
  ],
  web_back: ['Volver a la página anterior', { type: 'object', properties: {} }, false],
  web_forward: ['Avanzar a la página siguiente', { type: 'object', properties: {} }, false],
  web_reload: ['Recargar la página actual', { type: 'object', properties: {} }, false],
  web_handover: [
    'Esperar un paso manual sensible en la pestaña de este encargo y releerla al pulsar Continuar. Llama a esta herramienta por separado.',
    { type: 'object', properties: {} },
    false,
  ],
  web_text: [
    'Leer el texto completo de la página actual, sin la lista de elementos',
    {
      type: 'object',
      properties: { offset: { type: 'integer', minimum: 0, description: 'Carácter inicial del texto' } },
    },
    false,
  ],
  web_console: ['Leer los mensajes recientes de la consola del navegador', { type: 'object', properties: {} }, false],
  web_network: ['Leer las peticiones de red recientes de la página actual', { type: 'object', properties: {} }, false],
  web_scroll: [
    'Desplazar la página, o un contenedor con desplazamiento propio, y leer lo que aparece',
    {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['down', 'up'], description: 'Hacia dónde desplazar (por defecto down)' },
        pages: { type: 'number', minimum: 0.25, maximum: 10, description: 'Pantallas a desplazar (por defecto 1)' },
        ref: { ...REF, description: 'Contenedor con desplazamiento propio; sin ref se desplaza la página' },
      },
    },
    false,
  ],
  web_hover: [
    'Pasar el puntero sobre un elemento para abrir su menú o su ayuda',
    {
      type: 'object',
      properties: { ref: REF },
      required: ['ref'],
    },
    false,
  ],
  web_wait: [
    'Esperar a que la página muestre un texto, deje de mostrarlo o cambie de dirección, y leerla',
    {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Texto que debe aparecer' },
        gone: { type: 'string', description: 'Texto que debe desaparecer, p. ej. «Cargando»' },
        url: { type: 'string', description: 'Fragmento que debe contener la dirección' },
        timeout_ms: {
          type: 'integer',
          minimum: WAIT_STEP_MS,
          maximum: WAIT_MAX_MS,
          description: 'Espera máxima (por defecto 8000)',
        },
      },
    },
    false,
  ],
  web_find: [
    'Buscar en toda la página, incluidos marcos y shadow DOM, los elementos visibles por su texto, etiqueta, ' +
      'placeholder o rol, y obtener sus refs aunque web_read no los liste',
    {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Texto visible, etiqueta accesible, placeholder o título (sin distinguir mayúsculas)',
        },
        role: {
          type: 'string',
          description: 'Rol ARIA o implícito: button, link, textbox, checkbox, combobox, heading, img…',
        },
        exact: { type: 'boolean', description: 'Exigir el texto exacto, distinguiendo mayúsculas' },
      },
    },
    false,
  ],
  web_click: [
    'Hacer clic en un elemento de la página',
    {
      type: 'object',
      properties: {
        ref: REF,
        double: { type: 'boolean', description: 'Doble clic: abrir, editar en línea o seleccionar una palabra' },
      },
      required: ['ref'],
    },
    true,
  ],
  web_drag: [
    'Arrastrar un elemento y soltarlo sobre otro (tarjetas, listas ordenables, deslizadores); ambos deben verse a la vez',
    {
      type: 'object',
      properties: {
        ref: { ...REF, description: 'Elemento que se arrastra' },
        to: { ...REF, description: 'Elemento sobre el que se suelta' },
      },
      required: ['ref', 'to'],
    },
    true,
  ],
  web_select: [
    'Elegir opciones de un desplegable nativo (select) por su valor o su texto',
    {
      type: 'object',
      properties: {
        ref: REF,
        values: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 50,
          description: 'Valores o textos de las opciones',
        },
      },
      required: ['ref', 'values'],
    },
    true,
  ],
  web_check: [
    'Marcar o desmarcar una casilla, un interruptor o una opción de radio',
    {
      type: 'object',
      properties: { ref: REF, checked: { type: 'boolean' } },
      required: ['ref', 'checked'],
    },
    true,
  ],
  web_fill: [
    'Rellenar de una vez varios campos de texto leídos en el mismo web_read; no envía el formulario',
    {
      type: 'object',
      properties: {
        fields: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_FILL_FIELDS,
          items: { type: 'object', properties: { ref: REF, text: { type: 'string' } }, required: ['ref', 'text'] },
        },
      },
      required: ['fields'],
    },
    true,
  ],
  web_type: [
    'Escribir en un campo de la página',
    {
      type: 'object',
      properties: {
        ref: REF,
        text: { type: 'string' },
        clear: { type: 'boolean', description: 'Vaciar el campo antes de escribir' },
        submit: { type: 'boolean', description: 'Pulsar Enter al terminar' },
      },
      required: ['ref', 'text'],
    },
    true,
  ],
  web_key: [
    'Pulsar teclas en la página (p. ej. «enter», «ctrl+a»)',
    {
      type: 'object',
      properties: { keys: { type: 'string' } },
      required: ['keys'],
    },
    true,
  ],
  web_download: [
    'Descargar un archivo de la web a los borradores de la conversación',
    {
      type: 'object',
      properties: { url: { type: 'string', description: 'Dirección http(s) del archivo' } },
      required: ['url'],
    },
    true,
  ],
  web_upload: [
    'Subir un archivo autorizado de esta conversación a un campo de la página',
    {
      type: 'object',
      properties: {
        ref: REF,
        path: { type: 'string', description: 'Ruta del archivo autorizado en esta conversación' },
      },
      required: ['ref', 'path'],
    },
    true,
  ],
};

module.exports = {
  MAX_FILL_FIELDS,
  WAIT_MAX_MS,
  WAIT_STEP_MS,
  TOOLS,
};
