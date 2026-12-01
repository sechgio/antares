const { setTimeout: delay } = require('node:timers/promises');

const POLL_MS = 250;

async function waitForUrl(url) {
  for (;;) {
    try {
      const response = await fetch(url, { method: 'HEAD' });
      if (response.ok) return;
    } catch {}
    await delay(POLL_MS);
  }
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
