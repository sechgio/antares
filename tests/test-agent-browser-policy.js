'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assert, finish, redirectUserData } = require('./helpers/harness');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-browser-policy-'));
const userData = redirectUserData(root);
const policy = require('../electron/agent-browser-policy');

assert(policy.hostOf('https://Mail.Ejemplo.com/ruta?x=1') === 'mail.ejemplo.com', 'hostOf extrae el host en minúsculas sin puerto ni ruta');
assert(policy.hostOf('no es una url') === '', 'hostOf devuelve vacío para direcciones inválidas');
assert(policy.isBlocked(policy.hostOf('https://paypal.com.'))
  && policy.isBlocked(policy.hostOf('https://www.paypal.com.')),
  'el punto final de un dominio sensible no permite eludir su bloqueo');

assert(policy.isBlocked('www.bcp.pe') && policy.isBlocked('empresas.bcp.pe'), 'la semilla bloquea la banca y sus subdominios');
assert(!policy.isBlocked('bcp.com.pe') && !policy.isBlocked('ejemplo.pe'), 'un dominio distinto o parecido no queda bloqueado');
assert(policy.isBlocked('sunat.gob.pe') && policy.isBlocked('operaciones.sunat.gob.pe'), 'la semilla bloquea portales de identidad e impuestos');

assert(!policy.isAlwaysAllowed('app.ejemplo.com'), 'de inicio nada está siempre permitido');
policy.addAlwaysAllowed('app.ejemplo.com');
assert(policy.isAlwaysAllowed('app.ejemplo.com') && policy.isAlwaysAllowed('v2.app.ejemplo.com'),
  'permitir siempre cubre el dominio y sus subdominios');
assert(!policy.isAlwaysAllowed('app.otro.com') && !policy.isAlwaysAllowed('faker.app.ejemplo.com.evil.com'),
  'permitir siempre no se filtra a dominios vecinos');
policy.addAlwaysAllowed('app.ejemplo.com');
policy.addAlwaysAllowed('');
const stored = JSON.parse(fs.readFileSync(path.join(userData.path, 'ai-agent', 'browser-policy.json'), 'utf8'));
assert(JSON.stringify(stored.always_allowed) === JSON.stringify(['app.ejemplo.com']),
  'permitir siempre persiste sin duplicados ni entradas vacías');
assert(policy.isBlocked('app.ejemplo.com') === false, 'permitir siempre no bloquea nada por sí mismo');

const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-browser-policy-user-'));
const userData2 = redirectUserData(root2);
fs.mkdirSync(path.join(userData2.path, 'ai-agent'), { recursive: true });
fs.writeFileSync(path.join(userData2.path, 'ai-agent', 'browser-policy.json'),
  JSON.stringify({ blocked: ['mi-banco.pe'], always_allowed: ['panel.miejemplo.pe'] }));
delete require.cache[require.resolve('../electron/agent-browser-policy')];
const userPolicy = require('../electron/agent-browser-policy');
assert(userPolicy.isBlocked('portal.mi-banco.pe'), 'la lista blocked del usuario amplía la semilla');
assert(userPolicy.isAlwaysAllowed('panel.miejemplo.pe'), 'la lista siempre-permitidos del usuario se carga del fichero');
assert(!userPolicy.isAlwaysAllowed('app.ejemplo.com'), 'un perfil nuevo no hereda los permisos del anterior');

const root3 = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-browser-policy-conflict-'));
const userData3 = redirectUserData(root3);
fs.mkdirSync(path.join(userData3.path, 'ai-agent'), { recursive: true });
fs.writeFileSync(path.join(userData3.path, 'ai-agent', 'browser-policy.json'),
  JSON.stringify({ blocked: ['bazar.miejemplo.pe'], always_allowed: ['miejemplo.pe', 'bazar.miejemplo.pe', 'bcp.pe'] }));
delete require.cache[require.resolve('../electron/agent-browser-policy')];
const conflictoPolicy = require('../electron/agent-browser-policy');
assert(!conflictoPolicy.isAlwaysAllowed('bcp.pe') && !conflictoPolicy.isAlwaysAllowed('www.bcp.pe'),
  'la semilla de banca gana a una entrada antigua de siempre-permitidos');
assert(!conflictoPolicy.isAlwaysAllowed('bazar.miejemplo.pe'),
  'un dominio bloqueado por el usuario gana a su entrada de siempre-permitidos');
assert(conflictoPolicy.isAlwaysAllowed('miejemplo.pe') && conflictoPolicy.isAlwaysAllowed('tienda.miejemplo.pe'),
  'el resto de subdominios del dominio permitido siguen auto-aprobándose');
const policyPath = path.join(userData3.path, 'ai-agent', 'browser-policy.json');
for (const content of ['{', '[]', '{"blocked":"example.com"}', '{"always_allowed":[null]}']) {
  fs.writeFileSync(policyPath, content);
  delete require.cache[require.resolve('../electron/agent-browser-policy')];
  const invalid = require('../electron/agent-browser-policy');
  require('node:assert/strict').throws(() => invalid.addAlwaysAllowed('example.com'), /política/);
  assert(fs.readFileSync(policyPath, 'utf8') === content, 'no sustituye permisos ilegibles');
  fs.writeFileSync(policyPath, '{"blocked":["example.com"]}');
  assert(invalid.isBlocked('example.com'), 'vuelve a consultar la política después de repararla');
}
fs.rmSync(root3, { recursive: true, force: true });

fs.rmSync(root, { recursive: true, force: true });
fs.rmSync(root2, { recursive: true, force: true });
finish();
