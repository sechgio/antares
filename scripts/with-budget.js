#!/usr/bin/env node

const { spawn } = require('node:child_process');

const [budgetArg, sep, ...cmd] = process.argv.slice(2);
const budget = Number(budgetArg);
if (!Number.isFinite(budget) || budget <= 0 || sep !== '--' || cmd.length === 0) {
  console.error('usage: node scripts/with-budget.js <seconds> -- <command> [args...]');
  process.exit(2);
}

const started = Date.now();
const child = spawn(cmd[0], cmd.slice(1), {
  stdio: 'inherit',
  shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(cmd[0]),
});
const warning = setTimeout(() => {
  console.error(`[budget] still running after ${budgetArg}s: ${cmd.join(' ')}`);
}, budget * 1000);
child.once('error', (error) => {
  console.error(`[budget] failed to start: ${error.message}`);
  process.exitCode = 1;
});
child.once('close', (code) => {
  clearTimeout(warning);
  const elapsed = (Date.now() - started) / 1000;
  console.log(`\n[budget] ${cmd.join(' ')} took ${elapsed.toFixed(1)}s (budget ${budgetArg}s)`);
  if (process.exitCode) return;
  if (code !== 0) {
    process.exitCode = code ?? 1;
  } else if (elapsed > budget) {
    console.error(`[budget] exceeded: ${elapsed.toFixed(1)}s > ${budgetArg}s — investigate before raising the limit`);
    process.exitCode = 1;
  }
});
