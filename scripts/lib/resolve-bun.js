const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function resolveBun() {
  if (process.env.BUN_BIN) return process.env.BUN_BIN;
  const executable = process.platform === 'win32' ? 'bun.exe' : 'bun';
  const homeBun = path.join(os.homedir(), '.bun', 'bin', executable);
  return fs.existsSync(homeBun) ? homeBun : executable;
}

module.exports = { resolveBun };
