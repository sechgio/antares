'use strict';

// Complementos con MCP remoto: descubrimiento OAuth, registro dinámico y lo que ve el agente.

const { assert, finish } = require('./helpers/harness');
const auth = require('../electron/connections-mcp-auth');
const cloud = require('../electron/cloud-connector-common');
const connections = require('../electron/agent-connections');
const { listProviders } = require('../electron/connections-providers');

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

(async () => {
  try {
    // --- Descubrimiento: 401 con resource_metadata → recurso protegido → servidor de autorización ---
    const seen = [];
    auth._setFetchForTests(async (url, options = {}) => {
      seen.push([options.method || 'GET', url]);
      if (url === 'https://mcp.example.com/mcp') {
        return new Response('', {
          status: 401,
          headers: {
            'www-authenticate':
              'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"',
          },
        });
      }
      if (url === 'https://mcp.example.com/.well-known/oauth-protected-resource/mcp') {
        return json({
          resource: 'https://mcp.example.com/mcp',
          authorization_servers: ['https://auth.example.com'],
          scopes_supported: ['read', 'write'],
        });
      }
      if (url === 'https://auth.example.com/.well-known/oauth-authorization-server') {
        return json({
          authorization_endpoint: 'https://auth.example.com/authorize',
          token_endpoint: 'https://auth.example.com/token',
          registration_endpoint: 'https://auth.example.com/register',
          code_challenge_methods_supported: ['S256'],
        });
      }
      if (url === 'https://auth.example.com/register') {
        const body = JSON.parse(options.body);
        assert(body.token_endpoint_auth_method === 'none', 'se registra como cliente público');
        assert(body.redirect_uris[0] === 'http://127.0.0.1:42837/callback', 'registra la redirección loopback exacta');
        return json({ client_id: 'dyn-123' }, 201);
      }
      return new Response('', { status: 404 });
    });
    const found = await auth.discover('https://mcp.example.com/mcp');
    assert(found.token_endpoint === 'https://auth.example.com/token', 'descubre el endpoint de token');
    assert(found.resource === 'https://mcp.example.com/mcp', 'usa el recurso que publica el servidor');
    assert(found.scopes.join(' ') === 'read write', 'pide los scopes publicados');
    const client = await auth.register(found, 'http://127.0.0.1:42837/callback', 'Ejemplo');
    assert(
      client.client_id === 'dyn-123' && client.redirect_uri === 'http://127.0.0.1:42837/callback',
      'guarda el cliente registrado',
    );

    // --- Un servidor que anuncia endpoints sin https se rechaza ---
    auth._setFetchForTests(async (url) => {
      if (url.includes('oauth-protected-resource')) return json({ authorization_servers: ['http://auth.example.com'] });
      return new Response('', { status: 401 });
    });
    let rejected = '';
    try {
      await auth.discover('https://mcp.example.com/mcp');
    } catch (err) {
      rejected = String(err.message);
    }
    assert(/sin https/.test(rejected), 'rechaza un servidor de autorización sin https');

    // --- Sin registro dinámico se explica que hace falta el Client ID ---
    let manual = '';
    try {
      await auth.register({ ...found, registration_endpoint: '' }, 'http://127.0.0.1:1/callback', 'Asana');
    } catch (err) {
      manual = String(err.message);
    }
    assert(/Client ID/.test(manual) && /Complementos/.test(manual), 'pide el Client ID en Complementos');
    auth._setFetchForTests(null);

    // --- Catálogo: cada complemento declara de dónde salen sus herramientas ---
    const byId = new Map(listProviders().map((spec) => [spec.id, spec]));
    assert(
      byId.get('notion').agent_tools === 'mcp' && byId.get('notion').mcp.registration === 'dynamic',
      'Notion usa MCP con registro dinámico',
    );
    assert(byId.get('asana').mcp.registration === 'manual', 'Asana pide un cliente registrado por el usuario');
    assert(byId.get('google').agent_tools === 'native', 'Google sigue con herramientas nativas');
    assert(byId.get('zoom').agent_tools === 'none', 'Zoom todavía no da herramientas al agente');

    // --- El agente solo ve herramientas de apps conectadas y puede pedir las demás ---
    const tokens = { google: { access_token: 'x' }, notion: { access_token: 'legacy-rest-token' } };
    cloud._setDeps({ session: { loadTokens: (id) => tokens[id] || null }, fetch: async () => json({}) });
    const connected = connections.connectedProviderIds();
    assert(connected.has('google'), 'una app nativa con token cuenta como conectada');
    assert(!connected.has('notion'), 'un token anterior a MCP no activa las herramientas MCP');
    const specs = connections.withoutDisconnected(
      [
        { name: 'gdrive_search', kind: 'native', providers: ['google'] },
        { name: 'github_issue', kind: 'native', providers: ['github'] },
        { name: 'web_open', kind: 'native' },
      ],
      connected,
    );
    assert(
      specs.map((spec) => spec.name).join() === 'gdrive_search,web_open',
      'oculta las herramientas de apps sin conectar',
    );
    const request = connections.requestSpec(connected);
    const offered = request.inputSchema.properties.provider.enum;
    assert(offered.includes('notion') && offered.includes('github'), 'ofrece conectar las apps que faltan');
    assert(
      !offered.includes('google') && !offered.includes('zoom'),
      'no ofrece las conectadas ni las que no dan herramientas',
    );
    cloud._setDeps(null);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
  finish();
})();
