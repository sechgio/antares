import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const probe = `
import json, os, sys
from pathlib import Path
from unittest.mock import patch
from backend.core.agent import skills

NEUTRAL_CWD = os.getcwd()
BASELINE_ENV = {key: os.environ.get(key) for key in ('SKILLS_HOME', 'ORBS_SHARED_HOME', 'SKILLS_EXTERNAL_HOMES', 'AGENTS_HOME')}

def send_response(result, request_id, error=None):
    payload = {'id': request_id, 'result': result} if error is None else {'id': request_id, 'error': error}
    sys.stdout.write(json.dumps(payload) + '\\n')
    sys.stdout.flush()

def execute(options):
    root = Path(options['root'])
    os.chdir(root)
    workspace, library = root / 'workspace', root / 'library'
    workspace.mkdir(exist_ok=True)
    library.mkdir(exist_ok=True)
    if options.get('action') == 'create':
        try:
            return skills.run('skill_create', options['params'], {}, workspace, library, agent_id=options.get('agent'))
        except ValueError as error:
            return {'error': str(error)}
    scans, opened = [], []
    original_iterdir, original_open = Path.iterdir, Path.open
    def track_iterdir(folder):
        scans.append(str(folder))
        return original_iterdir(folder)
    def track_open(file, *args, **kwargs):
        opened.append(str(file))
        return original_open(file, *args, **kwargs)
    with patch.object(Path, 'iterdir', track_iterdir), patch.object(Path, 'open', track_open):
        catalog = skills.run('skills_list', {}, {}, workspace, library, agent_id=options.get('agent'))
    catalog_scans = list(scans)
    contents = {}
    read_scans = []
    for item in catalog['skills']:
        skills.approve_path(Path(item['location']), library)
    for item in catalog['skills']:
        start = len(scans)
        with patch.object(Path, 'iterdir', track_iterdir):
            contents[item['name']] = skills.run('skills_read', {'skill_id': item['id']}, {}, workspace, library,
                                               agent_id=options.get('agent'))['content']
        read_scans.append(scans[start:])
    return {'catalog': catalog, 'contents': contents, 'scans': catalog_scans, 'read_scans': read_scans,
            'opened': opened, 'python': sys.executable}

for line in sys.stdin:
    request = json.loads(line)
    try:
        for key, value in BASELINE_ENV.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        os.environ.update(request.get('env') or {})
        try:
            send_response(execute(request['options']), request['id'])
        finally:
            os.chdir(NEUTRAL_CWD)
    except Exception as error:
        send_response(None, request['id'], error=str(error))
`;

let root;
let child;
let stderr = '';
let sequence = 0;
const pending = new Map();

beforeAll(() => {
  child = spawn('uv', ['run', '--project', repo, '--locked', '--extra', 'dev', 'python', '-u', '-c', probe], {
    cwd: repo,
    env: {
      ...process.env,
      PYTHONPATH: repo,
      PYTHONUTF8: '1',
      SKILLS_HOME: '',
      ORBS_SHARED_HOME: '',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-2000);
  });
  const failPending = (error) => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    pending.clear();
  };
  child.on('error', failPending);
  child.on('close', () => failPending(new Error(`El probe de skills terminó: ${stderr}`)));
  createInterface({ input: child.stdout }).on('line', (line) => {
    const response = JSON.parse(line);
    const waiter = pending.get(response.id);
    if (!waiter) return;
    pending.delete(response.id);
    clearTimeout(waiter.timer);
    if (response.error) waiter.reject(new Error(response.error));
    else waiter.resolve(response.result);
  });
});

afterAll(async () => {
  if (!child) return;
  const exited = new Promise((resolve) => child.once('close', resolve));
  child.stdin.end();
  child.kill();
  await exited;
});

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(repo, '_temp-antares-skills-')));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function install(relative, body = 'Instrucciones', header = true) {
  const folder = path.join(root, relative);
  mkdirSync(folder, { recursive: true });
  const name = path.basename(folder);
  const content = header ? `---\nname: ${name}\ndescription: Revisión ${name}\n---\n${body}` : body;
  const target = path.join(folder, 'SKILL.md');
  writeFileSync(target, content);
  return target;
}

function runProbe(options, env = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timeout del probe de skills; ${stderr}`));
    }, 30000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(`${JSON.stringify({
      id,
      options: { root, ...options },
      env: { SKILLS_EXTERNAL_HOMES: path.join(root, 'external-skills'), ...env },
    })}\n`);
  });
}

function load(agent = 'reader', env = {}) {
  return runProbe({ agent }, env);
}

function create(params) {
  return runProbe({ action: 'create', params });
}

it('prioriza la propia y nunca abre la compartida reemplazada', async () => {
  const shared = install('skills/_shared/review', 'Compartida');
  const own = install('skills/reader/review', 'Propia');
  const result = await load();
  expect(result.catalog.skills.map((skill) => skill.location)).toEqual([own]);
  expect(result.contents.review).toContain('Propia');
  expect(result.opened).not.toContain(shared);
});

it('registra un único aviso con las dos rutas cuando hay colisión', async () => {
  const shared = install('skills/_shared/review');
  const own = install('skills/reader/review');
  const { catalog } = await load();
  expect(catalog.warnings).toHaveLength(1);
  expect(catalog.warnings[0]).toContain(shared);
  expect(catalog.warnings[0]).toContain(own);
  expect(catalog.warnings[0]).toContain('sustituye');
});

it('hace visible una skill solo compartida para cualquier agente y sin perfil', async () => {
  const target = install('skills/_shared/review');
  for (const agent of ['reader', 'writer', null]) {
    const { catalog } = await load(agent);
    expect(catalog.skills.map((skill) => skill.location)).toEqual([target]);
    expect(catalog.warnings).toEqual([]);
  }
});

it('carga una skill solo propia y la oculta a otros agentes', async () => {
  const target = install('skills/reader/review');
  expect((await load()).catalog.skills.map((skill) => skill.location)).toEqual([target]);
  expect((await load('writer')).catalog.skills).toEqual([]);
});

it('aísla skills del mismo nombre con contenido distinto entre agentes sin avisar', async () => {
  install('skills/reader/review', 'Lectura');
  install('skills/writer/review', 'Escritura');
  const reader = await load();
  const writer = await load('writer');
  expect(reader.contents.review).toContain('Lectura');
  expect(writer.contents.review).toContain('Escritura');
  expect(reader.catalog.warnings).toEqual([]);
  expect(writer.catalog.warnings).toEqual([]);
});

it('descarta SKILL.md sin frontmatter y sigue cargando las demás', async () => {
  install('skills/_shared/broken', 'Sin encabezado', false);
  install('skills/_shared/valid');
  const { catalog } = await load();
  expect(catalog.skills.map((skill) => skill.name)).toEqual(['valid']);
  expect(catalog.warnings).toEqual([expect.stringMatching(/broken:.*frontmatter.*name.*description/)]);
});

it('exige name y description sin interrumpir el catálogo', async () => {
  install('skills/_shared/no-name', '---\ndescription: Descripción\n---\nTexto', false);
  install('skills/reader/no-description', '---\nname: no-description\n---\nTexto', false);
  install('skills/_shared/valid');
  const { catalog } = await load();
  expect(catalog.skills.map((skill) => skill.name)).toEqual(['valid']);
  expect(catalog.warnings).toHaveLength(2);
});

it('respeta ambas variables y recorre cada nivel una sola vez por carga', async () => {
  install('configured/reader/own');
  install('alternative/shared');
  install('configured/_shared/ignored');
  const shared = path.join(root, 'alternative');
  const own = path.join(root, 'configured/reader');
  const result = await load('reader', { SKILLS_HOME: './configured', ORBS_SHARED_HOME: shared });
  expect(result.catalog.skills.map((skill) => skill.name)).toEqual(['own', 'shared']);
  expect(result.scans.filter((folder) => folder === own)).toHaveLength(1);
  expect(result.scans.filter((folder) => folder === shared)).toHaveLength(1);
  for (const scans of result.read_scans) {
    expect(scans.filter((folder) => folder === own)).toHaveLength(1);
    expect(scans.filter((folder) => folder === shared)).toHaveLength(1);
  }
});

it('lee instrucciones sin ejecutar scripts ni interpretar allowed-tools como permisos', async () => {
  const target = install(
    'skills/_shared/review',
    '---\nname: review\ndescription: Revisión\nallowed-tools: shell_run\n---\nEjecuta scripts/check.py',
    false,
  );
  mkdirSync(path.join(path.dirname(target), 'scripts'));
  writeFileSync(path.join(path.dirname(target), 'scripts/check.py'), "raise RuntimeError('No ejecutar')");
  const result = await load();
  expect(result.contents.review).toContain('allowed-tools: shell_run');
  expect(result.opened).toContain(target);
  expect(result.opened.some((file) => file.endsWith(path.join("scripts", "check.py")))).toBe(true);
});

it('usa el entorno Python del proyecto', async () => {
  const environment = path.resolve(repo, process.env.UV_PROJECT_ENVIRONMENT || '.venv');
  const result = await load();
  expect(path.normalize(result.python)).toBe(
    path.join(environment, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
  );
});

it('crea una skill en la biblioteca sin sobrescribir la existente', async () => {
  const created = await create({
    name: 'weekly-report',
    description: 'Prepara: informe semanal',
    content: '# Pasos\n\n1. Revisa los datos.',
  });
  expect(created.created).toBe(true);
  const target = path.join(root, 'library', 'weekly-report', 'SKILL.md');
  expect(path.normalize(created.path)).toBe(path.normalize(target));
  const original = readFileSync(target, 'utf8');
  expect(original).toContain('name: weekly-report');
  expect(original).toContain('1. Revisa los datos.');
  expect((await load()).catalog.skills.find((skill) => skill.name === 'weekly-report').description).toBe(
    'Prepara: informe semanal',
  );
  const repeated = await create({ name: 'weekly-report', description: 'Otra', content: 'Otra' });
  expect(repeated.error).toMatch(/existe/);
  expect(readFileSync(target, 'utf8')).toBe(original);
});

it('rechaza nombres que salen de la biblioteca al crear una skill', async () => {
  for (const name of ['../escape', 'a/b', 'a\\b', 'C:evil', '', 'UPPER']) {
    expect((await create({ name, description: 'Revisa', content: 'Revisa' })).error).toMatch(/nombre/);
  }
  expect(existsSync(path.join(root, 'escape'))).toBe(false);
  expect(existsSync(path.join(root, 'library', '..', 'escape'))).toBe(false);
});
