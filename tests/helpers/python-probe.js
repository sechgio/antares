const { spawn } = require('node:child_process');
const path = require('node:path');
const { createInterface } = require('node:readline');

const repo = path.resolve(__dirname, '../..');

function startPythonProbe(name, script, { args = [], env = {} } = {}) {
  const child = spawn(
    'uv',
    ['run', '--project', repo, '--locked', '--extra', 'dev', 'python', '-u', '-c', script, ...args],
    {
      cwd: repo,
      env: { ...process.env, ...env },
      windowsHide: true,
    },
  );
  const pending = new Map();
  const lines = createInterface({ input: child.stdout });
  let sequence = 0;
  let stderr = '';
  let failure;
  let closing;

  function fail(error) {
    failure ??= error;
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(failure);
    }
    pending.clear();
  }

  const exited = new Promise((resolve) => {
    child.once('close', (code, signal) => {
      fail(new Error(name + ' terminó (' + (signal ?? code) + ')' + (stderr ? '\n' + stderr : '')));
      lines.close();
      resolve();
    });
  });
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-2000);
  });
  child.on('error', fail);
  child.stdin.on('error', fail);
  lines.on('line', (line) => {
    try {
      const response = JSON.parse(line);
      const waiter = pending.get(response.id);
      if (!waiter) return;
      pending.delete(response.id);
      clearTimeout(waiter.timer);
      if (response.error !== undefined) waiter.reject(new Error(response.error));
      else waiter.resolve(response.result);
    } catch (error) {
      fail(new Error(name + ' devolvió una respuesta inválida', { cause: error }));
    }
  });

  function request(payload) {
    if (failure) return Promise.reject(failure);
    if (closing) return Promise.reject(new Error(name + ' se está cerrando'));
    const id = ++sequence;
    const line = JSON.stringify({ ...payload, id }) + '\n';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Timeout de ' + name + ' (' + (payload.method ?? id) + ')\n' + stderr));
      }, 30_000);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(line);
    });
  }

  function close() {
    if (closing) return closing;
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 3000);
    closing = exited.finally(() => clearTimeout(timer));
    return closing;
  }

  return { request, close };
}

module.exports = { startPythonProbe };
