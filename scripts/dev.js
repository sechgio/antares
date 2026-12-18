#!/usr/bin/env node

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const FRONTEND = path.join(ROOT, 'frontend');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron');
const installEnv = { ...process.env };
delete installEnv.ELECTRON_SKIP_BINARY_DOWNLOAD;

function resolveBunBinary() {
  const homeBun = path.join(os.homedir(), '.bun', 'bin', process.platform === 'win32' ? 'bun.exe' : 'bun');
  if (fs.existsSync(homeBun)) return homeBun;
  return 'bun';
}

function bun(args, cwd, env = process.env) {
  const cli = process.env.BUN_EXECPATH;
  const bin = cli ? process.execPath : resolveBunBinary();
  const options = { cwd, env, stdio: 'inherit', windowsHide: true };
  // @external(Windows) Las instalaciones globales de npm pueden exponer solo bun.cmd, que requiere cmd.exe.
  if (process.platform === 'win32' && bin === 'bun') return spawnSync([bin, ...args].join(' '), { ...options, shell: true });
  return spawnSync(bin, cli ? [cli, ...args] : args, options);
}

function missingDependencies(dir, commands) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const missing = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((name) =>
    !fs.existsSync(path.join(dir, 'node_modules', name, 'package.json')));
  for (const name of commands) {
    const moduleDir = path.join(dir, 'node_modules', name);
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(moduleDir, 'package.json'), 'utf8'));
      const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[name];
      const shim = path.join(dir, 'node_modules', '.bin', name);
      const hasShim = process.platform === 'win32'
        ? fs.existsSync(`${shim}.cmd`) || (fs.existsSync(`${shim}.exe`) && fs.existsSync(`${shim}.bunx`))
        : fs.existsSync(shim);
      if (!bin || !fs.existsSync(path.join(moduleDir, bin)) || !hasShim) missing.push(name);
    } catch {
      missing.push(name);
    }
  }
  return [...new Set(missing)];
}

function checkElectronUnlocked() {
  if (process.platform !== 'win32') return;
  const executable = path.join(ELECTRON, 'dist', 'electron.exe');
  if (!fs.existsSync(executable)) return;
  try {
    fs.closeSync(fs.openSync(executable, 'r+'));
  } catch (error) {
    throw new Error(`Cierra Antares desde la bandeja del sistema y vuelve a ejecutar bun run dev. Electron está bloqueado o sin permiso de escritura (${error.code}).`);
  }
}

function prepareDependencies(dir, commands) {
  const missing = missingDependencies(dir, commands);
  if (!missing.length) return;
  checkElectronUnlocked();
  console.log(`[dev] Faltan dependencias en ${dir === ROOT ? 'la raíz' : 'frontend'}: ${missing.join(', ')}. Reparando con bun install --frozen-lockfile...`);
  const result = bun(['install', '--frozen-lockfile'], dir, installEnv);
  if (result.error || result.status !== 0) {
    throw new Error(`bun install falló en ${dir} (${result.error?.message || result.status}). Cierra Antares si aparece EPERM o EBUSY y vuelve a ejecutar bun run dev; revisa arriba el error de bun.`);
  }
  const remaining = missingDependencies(dir, commands);
  if (remaining.length) throw new Error(`La instalación sigue incompleta en ${dir}: ${remaining.join(', ')}. Revisa la salida de bun install.`);
}

function electronBinaryName() {
  try {
    return fs.readFileSync(path.join(ELECTRON, 'path.txt'), 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function electronBinaryExists() {
  const binary = electronBinaryName();
  return Boolean(binary) && fs.existsSync(path.join(ELECTRON, 'dist', binary));
}

try {
  prepareDependencies(ROOT, ['electron']);
  prepareDependencies(FRONTEND, ['vite']);
  if (!electronBinaryExists()) {
    checkElectronUnlocked();
    console.log('[dev] Falta el binario de Electron. Descargando...');
    const result = spawnSync(process.execPath, [path.join(ELECTRON, 'install.js')], {
      cwd: ROOT, env: installEnv, stdio: 'inherit', windowsHide: true,
    });
    if (result.error || result.status !== 0 || !electronBinaryExists()) {
      throw new Error(`No se pudo instalar el binario de Electron (${result.error?.message || result.status}). Revisa la conexión y el error de descarga anterior.`);
    }
  }
  const result = bun(['run', 'dev:app'], ROOT);
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error(`[dev] ${error.message}`);
  process.exitCode = 1;
}
