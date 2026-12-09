'use strict';

// Complementos vistos desde el agente: qué herramientas se anuncian según la conexión
// y la tarjeta de chat que pide al usuario conectar la app que falta.

const CONNECTION_REQUEST = 'connection_request';

function _providers() {
  return require('./connections-providers').listProviders();
}

function connectedForAgent(spec) {
  const tokens = require('./cloud-connector-common').connectionTokens(spec.id);
  if (!tokens || (!tokens.access_token && !tokens.refresh_token)) return false;
  return !spec.mcp || tokens.mcp === true;
}

function connectedProviderIds() {
  return new Set(
    _providers()
      .filter(connectedForAgent)
      .map((spec) => spec.id),
  );
}

// Una herramienta nativa ligada a proveedores solo se anuncia si alguno de ellos está conectado;
// las MCP de un complemento aparecen solas porque su servidor existe solo mientras está conectado.
function withoutDisconnected(specs, connected = connectedProviderIds()) {
  return specs.filter(
    (spec) =>
      spec.kind !== 'native' || !Array.isArray(spec.providers) || spec.providers.some((id) => connected.has(id)),
  );
}

function requestSpec(connected = connectedProviderIds()) {
  const missing = _providers().filter((spec) => spec.agent_tools !== 'none' && !connected.has(spec.id));
  if (!missing.length) return null;
  return {
    name: CONNECTION_REQUEST,
    module: 'connections',
    kind: 'meta',
    gated: false,
    replay_safe: true,
    description: 'Pide al usuario conectar una app que la tarea necesita; luego termina el turno.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        provider: { type: 'string', enum: missing.map((spec) => spec.id) },
        reason: { type: 'string', maxLength: 200 },
      },
      required: ['provider'],
    },
  };
}

async function request(args, sessionId) {
  const { requireSession, validation } = require('./agent-shared');
  const provider = typeof args?.provider === 'string' ? args.provider.trim() : '';
  const spec = _providers().find((item) => item.id === provider);
  if (!spec || spec.agent_tools === 'none') {
    throw validation('Indica una app de Complementos que dé herramientas al agente. Ejemplo: {"provider":"notion"}');
  }
  if (connectedForAgent(spec)) {
    return {
      text: JSON.stringify({
        connected: true,
        message: `${spec.label} ya está conectada; busca sus herramientas con tools_load o mcp_search.`,
      }),
    };
  }
  if ((await requireSession(sessionId)).delegation) {
    throw validation(`Pide a quien te delegó la tarea que el usuario conecte ${spec.label} en Complementos`);
  }
  const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 200) : '';
  return {
    text: JSON.stringify({
      connection_request: { provider: spec.id, label: spec.label, ...(reason ? { reason } : {}) },
      message: `Tarjeta mostrada. Espera a que el usuario conecte ${spec.label} y te pida continuar.`,
    }),
  };
}

// Lo que el agente ve hoy: las herramientas de apps conectadas y, si falta alguna, la petición para conectarla.
function forAgent(specs) {
  const connected = connectedProviderIds();
  const ask = requestSpec(connected);
  return [...withoutDisconnected(specs, connected), ...(ask ? [ask] : [])];
}

function catalogAvailability({ names, specs, found, allows, limit }) {
  const note = found.length ? {} : { note: 'Sin coincidencias; llama a tools_load sin argumentos para ver los módulos' };
  const missing = [...new Set(names)].filter((name) => !specs.some((spec) => spec.name === name)).slice(0, limit);
  if (!missing.length) return note;
  const { shared } = require('./agent-shared');
  const native = (shared.nativeTools || require('./agent-native-tools')).nativeToolSpecs();
  const connected = connectedProviderIds();
  return {
    ...note,
    unavailable: missing.map((name) => {
      const spec = shared.toolSpecs.get(name) || native.find((tool) => tool.name === name);
      if (spec && allows && !allows(name)) return { name, code: 'connector_blocked' };
      if (spec?.providers?.length && spec.providers.every((id) => !connected.has(id))) {
        return { name, code: 'connection_required', providers: spec.providers };
      }
      return { name, code: 'connector_operation_unavailable' };
    }),
  };
}

module.exports = {
  CONNECTION_REQUEST,
  connectedForAgent,
  connectedProviderIds,
  withoutDisconnected,
  requestSpec,
  forAgent,
  catalogAvailability,
  request,
};
