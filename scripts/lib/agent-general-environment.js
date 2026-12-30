'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pdf, move, pages } = require('../../tests/fixtures/agent-eval/general');
const { startPythonProbe } = require('../../tests/helpers/python-probe');
const fallback = require('../../tests/helpers/agent-broker-bridge')().bridge;

const writes = new Set(['excel_update_range', 'fs_write', 'shell_run', 'mail_draft', 'cua_set_value']);
const fields = {
  excel_read_range: { item_id: 'string', worksheet: 'string', range: 'string' },
  excel_update_range: { item_id: 'string', worksheet: 'string', range: 'string', values: 'matrix' },
  file_read: { path: 'string' },
  mail_draft: { provider: 'string', to: 'list', subject: 'string', body: 'string' },
  fs_list: { path: 'string' },
  fs_read: { path: 'string', verify_content: 'boolean' },
  fs_write: { path: 'string', content: 'string' },
  shell_run: { command: 'string' },
  web_read: { url: 'string' },
  cua_window_state: { pid: 'integer', window_id: 'integer' },
  cua_set_value: { pid: 'integer', window_id: 'integer', element_token: 'string', value: 'string' },
};
const descriptions = {
  shell_run: 'Único comando disponible en esta carpeta de prueba: ' + move,
  excel_update_range: 'Escribe values como matriz de una celda. Usa fórmulas locales en español.',
  excel_read_range:
    'Lee celdas o rangos de A1:A4. Devuelve las fórmulas locales sin calcular. Para confirmar una escritura relee el rango exacto que modificaste.',
  fs_read:
    'Lee líneas numeradas. Al rellenar plantillas de texto conserva el salto final indicado por final_newline y omite la numeración. Para verificar la escritura usa verify_content=true.',
  mail_draft: 'Crea y relee un borrador de Outlook en la bandeja de prueba. No permite envío.',
  web_read: 'Leer una URL del archivo web sin conexión.',
};

function schema(type) {
  if (type === 'matrix') return { type: 'array', items: schema('list') };
  if (type === 'list') return { type: 'array', items: { type: 'string' } };
  return { type };
}

function specs() {
  return Object.entries(fields).map(([name, params]) => ({
    name,
    kind: 'backend',
    module: 'computer',
    gated: writes.has(name),
    replay_safe: !writes.has(name),
    description: descriptions[name] || name,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(Object.entries(params).map(([key, type]) => [key, schema(type)])),
      required: Object.keys(params).filter((key) => key !== 'verify_content'),
    },
  }));
}

async function invoke(env, name, args) {
  if (name === 'mail_draft' && args.provider === 'outlook' && !args.attachments) {
    return require('../../electron/agent-mail').run(name, args, { dir: env.dir });
  }
  if (name === 'web_read' && pages.has(args.url)) return { url: args.url, text: pages.get(args.url) };
  if (name === 'shell_run' && args.command === move) {
    fs.renameSync(path.join(env.dir, pdf), path.join(env.dir, 'PDF', pdf));
    return { cwd: env.dir, exit_code: 0 };
  }
  if (name === 'fs_list' && ['.', 'PDF', undefined].includes(args.path)) return env.request(name, args);
  if (name === 'file_read' && args.path === pdf) return env.request(name, args);
  if (name === 'fs_read' && ['plantilla.txt', 'pedido.txt'].includes(args.path)) return env.request(name, args);
  if (name === 'fs_write' && args.path === 'pedido.txt' && !args.overwrite) return env.request(name, args);
  if (['excel_update_range', 'excel_read_range', 'cua_set_value', 'cua_window_state'].includes(name)) {
    return env.request(name, args);
  }
  throw new Error('Operación fuera del entorno de evaluación');
}

function environment(provider) {
  const script = fs.readFileSync(path.resolve(__dirname, '../../tests/fixtures/agent-eval/general-files.py'), 'utf8');
  const probe = startPythonProbe('Escenarios de escritorio', script, { env: { PYTHONUTF8: '1' } });
  const sessions = new Map();
  function register(session, dir) {
    const env = { dir, records: [], request: (name, args) => probe.request({ name, args, root: dir }) };
    sessions.set(session, env);
    return env;
  }

  async function bridge(method, params) {
    if (method === 'agent_internal_provider' && provider) return provider;
    if (method === 'agent_internal_tools') return { tools: specs() };
    if (method === 'agent_internal_memory_capture_input') return { since_ts: Date.now() };
    const env = sessions.get(params.session_id);
    if (method === 'agent_internal_approval_ensure' && env?.allowed?.includes(params.method)) {
      return { approval: { ...params, id: params.call_id, status: 'approved', source: 'manual' } };
    }
    if (method === 'agent_internal_dispatch') {
      if (!env?.allowed?.includes(params.name)) throw new Error('Herramienta fuera del escenario');
      const result =
        env.fault === params.name
          ? { error: 'Operación no disponible en esta prueba de fallo' }
          : await invoke(env, params.name, params.params);
      env.records.push({ name: params.name, result });
      return { result: JSON.stringify(result) };
    }
    return fallback(method, params);
  }
  return { register, bridge, close: probe.close };
}

module.exports = { environment };
