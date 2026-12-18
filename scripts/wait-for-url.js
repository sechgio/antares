const { setTimeout: delay } = require('node:timers/promises');

const POLL_MS = 250;

async function waitForUrl(url) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(3_000) });
      if (response.ok) return;
    } catch (error) {
      if (!(error instanceof TypeError) && error.name !== 'TimeoutError') throw error;
    }
    await delay(POLL_MS);
  }
  throw new Error('El servidor no respondió correctamente en 90 segundos.');
}

if (require.main === module) {
  const url = process.argv[2];
  if (!url) {
    console.error('Uso: node scripts/wait-for-url.js <url>');
    process.exit(1);
  }
  waitForUrl(url);
}

module.exports = { waitForUrl };
