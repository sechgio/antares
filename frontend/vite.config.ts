import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { visualizer } from 'rollup-plugin-visualizer';
import path from 'node:path';
import budgets from '../shared/budgets.json';
import { STATIC_CSS_TESTS } from './vitest.static.config.ts';
import DurationSequencer from './vitest.sequencer.ts';

const parallelTests = process.env.GITHUB_ACTIONS === 'true';

const sharedCjsModulePaths = ['../shared/html-sanitizer.js', '../shared/chart-spec.js', '../shared/response-language.js', '../shared/memory-secrets.js'].map((file) =>
  path.resolve(import.meta.dirname, file),
);

const configuredSupabaseOrigin = (() => {
  const raw = process.env.VITE_SUPABASE_URL;
  if (!raw) return '';
  const url = URL.parse(raw);
  if (!url || url.protocol !== 'https:' || !url.hostname) {
    throw new Error('VITE_SUPABASE_URL debe ser una URL HTTPS válida.');
  }
  return url.origin;
})();
const supabaseConnectSrc = configuredSupabaseOrigin
  ? `${configuredSupabaseOrigin.replace(/^https:/, 'wss:')} ${configuredSupabaseOrigin}`
  : 'wss://*.supabase.co https://*.supabase.co';

const productionCsp =
  `default-src 'self'; frame-src 'self' antares-page: http://127.0.0.1:*; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https://assets.petdex.dev https://icons.duckduckgo.com; font-src 'self' https://fonts.gstatic.com; media-src https:; connect-src 'self' ${supabaseConnectSrc} https://fonts.googleapis.com https://fonts.gstatic.com https://petdex.dev https://assets.petdex.dev https://*.api.radio-browser.info https://*.audius.co https://stream.nightride.fm https://media01.gamingnow.net:8010 https://itunes.apple.com https://musicbrainz.org https://api.jamendo.com https://archive.org https://ice6.somafm.com; object-src 'none'; base-uri 'none'; form-action 'none'`;

const productionCspPlugin = (enabled: boolean) => ({
  name: 'production-csp-meta',
  apply: 'build' as const,
  transformIndexHtml(html: string) {
    if (!enabled || html.includes('http-equiv="Content-Security-Policy"')) return html;
    return html.replace(
      /<head>/i,
      `<head>\n    <meta http-equiv="Content-Security-Policy" content="${productionCsp}" />`,
    );
  },
});

const sharedCjsModulePlugin = {
  name: 'shared-cjs-module',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (!sharedCjsModulePaths.some((file) => path.normalize(id.split('?')[0]) === path.normalize(file))) return null;

    code = code.replace(
      /const (\{[^}]+\}) = require\('(parse5|@csstools\/css-tokenizer)'\);/g,
      "import $1 from '$2';",
    );
    const match = code.match(/module\.exports\s*=\s*\{([\s\S]*?)\}\s*;/);
    if (!match) {
      return `${code}\nexport { sanitizeHtmlForPdf, sanitizeHtmlForPreview, sanitizeHtmlForCanvasPreview, CSP_META, PREVIEW_CSP_META, CANVAS_PREVIEW_CSP_META, isSafeDataUrl, isAllowedGoogleFontUrl };\n`;
    }
    const raw = match[1];
    const keys = raw
      .split(',')
      .map((part) => part.split(':')[0].trim().split(/\s+/)[0].trim())
      .map((k) => k.replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);
    if (keys.length === 0) {
      return code.replace(
        /module\.exports\s*=\s*\{[\s\S]*?\}\s*;/,
        'export { sanitizeHtmlForPdf, sanitizeHtmlForPreview, sanitizeHtmlForCanvasPreview, CSP_META, PREVIEW_CSP_META, CANVAS_PREVIEW_CSP_META, isSafeDataUrl, isAllowedGoogleFontUrl };',
      );
    }
    return code.replace(/module\.exports\s*=\s*\{[\s\S]*?\}\s*;/, `export { ${keys.join(', ')} };`);
  },
};

export default defineConfig(({ mode }) => ({
  plugins: [
    {
      name: 'renderer-catalog',
      enforce: 'pre',
      transform(code, id) {
        if (!id.endsWith('/shared/ipc-method-catalog.json?renderer')) return null;
        const catalog: { timeouts: Record<string, number>; methods: Record<string, Record<string, unknown>> } = JSON.parse(code);
        const methods = Object.fromEntries(Object.entries(catalog.methods).map(
          ([name, { handler, timeout, idempotent }]) => [name, { handler, timeout, idempotent }],
        ));
        return JSON.stringify({ timeouts: catalog.timeouts, methods });
      },
    },
    productionCspPlugin(mode !== 'development'),
    {
      name: 'supabase-admin-config',
      apply: 'build',
      generateBundle() {
        const raw = loadEnv(mode, import.meta.dirname).VITE_SUPABASE_URL;
        if (!raw || !URL.canParse(raw.trim())) return;
        const url = new URL(raw.trim());
        if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return;
        this.emitFile({ type: 'asset', fileName: 'supabase-admin.json', source: JSON.stringify({ url: url.href }) });
      },
    },
    sharedCjsModulePlugin,
    react(),
    mode === 'analyze' && visualizer({ open: true, gzipSize: true, brotliSize: true }),
  ],
  resolve: {
    dedupe: ['parse5', '@csstools/css-tokenizer'],
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  base: mode === 'development' ? '/' : './',
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: mode === 'development',
    minify: 'terser',
    terserOptions: {
      compress: {
        drop_console: false,
        drop_debugger: true,
        pure_funcs: ['console.log', 'console.info', 'console.debug'],
        passes: 1,
      },
      mangle: {
        safari10: true,
      },
      format: {
        comments: false,
      },
    },
    rollupOptions: {
      output: {
        onlyExplicitManualChunks: false,
        manualChunks(id) {
          if (id.includes('\0vite/preload-helper')) return 'vite-preload';
          const n = id.replace(/\\/g, '/');
          if (n.includes('/node_modules/framer-motion/')) return 'vendor-framer';
          if (/\/node_modules\/react-dom\/(?:server|cjs\/react-dom-server)/.test(n)) return 'vendor-react-server';
          if (n.includes('/node_modules/react-dom/') || n.includes('/node_modules/scheduler/')) {
            return 'vendor-react';
          }
          if (n.includes('/node_modules/react/')) return 'vendor-react';
          if (n.includes('/node_modules/html-to-image/')) return 'vendor-html-to-image';
          if (n.includes('/node_modules/pdfjs-dist/')) return 'vendor-pdfjs';
          if (n.includes('/node_modules/web-vitals/')) return 'vendor-web-vitals';
          if (n.includes('/node_modules/@fullcalendar/')) return 'vendor-fullcalendar';
          if (n.includes('/node_modules/@supabase/')) return 'vendor-supabase';
          if (n.includes('/node_modules/@dnd-kit/')) return 'vendor-dnd';
          return undefined;
        },
        assetFileNames: (assetInfo) => {
          const info = assetInfo.name || '';
          if (/\.(png|jpe?g|gif|svg|webp|ico)$/i.test(info)) {
            return 'assets/images/[name]-[hash][extname]';
          }
          if (/\.css$/i.test(info)) {
            return 'assets/css/[name]-[hash][extname]';
          }
          return 'assets/[name]-[hash][extname]';
        },
        chunkFileNames: 'assets/js/[name]-[hash].js',
        entryFileNames: 'assets/js/[name]-[hash].js',
      },
    },
    chunkSizeWarningLimit: budgets.vite?.chunkSizeWarningKb ?? 500,
    reportCompressedSize: true,
    cssCodeSplit: true,
    assetsInlineLimit: 4096,
    modulePreload: {
      resolveDependencies(_filename, deps) {
        const forbidden = budgets.shellPreload?.forbiddenShell ?? [];
        return deps.filter((dep) => !forbidden.some((name) => dep.includes(name)));
      },
    },
  },
  esbuild: {
    drop: mode === 'production' ? ['debugger'] : [],
    legalComments: 'none',
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'lucide-react'],
    exclude: ['pdfjs-dist'],
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    isolate: false,
    pool: 'threads',
    fileParallelism: parallelTests,
    maxWorkers: parallelTests ? 2 : 1,
    testTimeout: 30_000,
    mockReset: true,
    sequence: {
      sequencer: DurationSequencer,
      shuffle: {
        files: true,
        tests: true,
      },
    },
    exclude: ['**/node_modules/**', '**/dist/**', ...STATIC_CSS_TESTS],
    coverage: {
      provider: 'v8',
      reportsDirectory: './coverage',
      reporter: ['text', 'lcov', 'html', 'json'],
      thresholds: {
        lines: 70,
        branches: 65,
        statements: 70,
        functions: 65,
      },
    },
  },
}));
