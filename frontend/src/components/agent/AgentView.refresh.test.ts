// @vitest-environment node
import react from '@vitejs/plugin-react';
import { createServer } from 'vite';
import { expect, it } from 'vitest';

it('remounts AgentView on Fast Refresh so edits to imported hooks can change their order', async () => {
  const server = await createServer({
    configFile: false,
    cacheDir: 'node_modules/.vite-agent-refresh-test',
    plugins: [react()],
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false },
  });
  try {
    const result = await server.transformRequest('/src/components/agent/AgentView.tsx');
    const signature = result?.code.match(/_s\d*\(AgentView,\s*"[^"]+",\s*(true|false),/);
    expect(signature?.[1]).toBe('true');
  } finally {
    await server.close();
  }
});
