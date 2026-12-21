'use strict';
const { chromium } = require('playwright-core');
const { writeFileSync, mkdirSync } = require('node:fs');
const base = new URL(process.env.MOBILE_URL || 'http://127.0.0.1:5173').origin;
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname))
  throw new Error('Usa un servidor de desarrollo local.');
const out = process.env.MOBILE_OUT || require('node:path').join(require('node:os').tmpdir(), 'antares-mobile-smoke');
const routes = {
  general: [['espacios', 'Espacios']],
  produccion: [
    ['convert', 'Conversión'],
    ['formatos', 'Formatos PDF'],
    ['sellador', 'Sellador'],
    ['padron', 'Generar Padrones'],
    ['volantes', 'Generar Volantes'],
  ],
  reportes: [
    ['reportesCampo', 'Reportes de Campo'],
    ['technicalReports', 'Informes técnicos'],
    ['informesV2', 'Informes v2'],
    ['previewPanel', 'Generador Reportes'],
    ['canvas', 'Canvas'],
    ['panelAvisoCorte', 'Aviso de Corte'],
    ['evidenciaVolanteo', 'Evidencia Volanteo'],
    ['fichasTecnicas', 'Fichas Técnicas'],
  ],
  herramientas: [
    ['imageOptimizer', 'Optimizador'],
    ['ubicaciones', 'Ubicaciones'],
    ['autoimg', 'AutoIMG'],
  ],
  agent: [['agent', 'Agent']],
  design: [['design', 'Design']],
  complementos: [['complementos', 'Complementos']],
};
const expected = {
  espacios: /Iniciar sesión|Mis tareas|Proyecto de prueba/,
  convert: /Arrastra imágenes o videos|Seleccionar archivos/,
  formatos: /sin vista previa|Generar PDF/i,
  sellador: /Cargar PDF/,
  padron: /Plantilla actual/,
  volantes: /registro seleccionado|por hoja/,
  reportesCampo: /DATOS GENERALES|Panel Foto/,
  technicalReports: /INFORMES TÉCNICOS/,
  informesV2: /INFORMES V2/,
  previewPanel: /Logos y Cabecera/,
  canvas: /Diseñar|Capas/,
  panelAvisoCorte: /CUADRANTE/,
  evidenciaVolanteo: /ACTIVOS DEL DOCUMENTO|Exportar documento|Documento PDF/,
  fichasTecnicas: /FICHAS TÉCNICAS/,
  imageOptimizer: /Optimizar web/,
  ubicaciones: /Generador de Ubicaciones/,
  autoimg: /AutoIMG/,
  agent: /Bots|¿En qué|Nuevo chat|Nueva conversación|Nuevo bot/,
  design: /Qué diseñamos hoy/,
  complementos: /Servidores MCP/,
};
function bridge({ signedIn, dark }) {
  localStorage.setItem('hc_theme_mode', dark ? 'dark' : 'light');
  localStorage.setItem('plugin.radio-live.enabled', 'false');
  const arrays = Object.fromEntries(
    [
      'sessions',
      'profiles',
      'rooms',
      'tasks',
      'queues',
      'providers',
      'messages',
      'suggestions',
      'needs_you',
      'reports',
      'items',
      'templates',
      'columns',
      'records',
      'documents',
      'canvases',
      'formats',
      'fields',
      'presets',
      'patterns',
      'artifacts',
      'connections',
      'servers',
      'plugins',
      'models',
      'versions',
      'projects',
      'requests',
      'drafts',
      'entries',
      'files',
      'jobs',
      'matches',
      'appointments',
      'data',
      'bdRows',
      'logRows',
      'pending_approvals',
      'tools',
      'installed',
      'skills',
      'enabled_tools',
      'available_tools',
      'options',
      'dataSources',
      'audits',
      'actions',
      'tabs',
      'inbox',
      'results',
      'events',
      'warnings',
      'logs',
    ].map((x) => [x, []]),
  );
  const data = {
    ...arrays,
    success: true,
    ok: true,
    total: 0,
    count: 0,
    settings: {},
    status: 'ready',
    running: false,
    rules: {},
    defaults: {},
    state: 'ready',
    path: null,
    version: '0.11.12',
    schema_version: 1,
    before: null,
    enabled: false,
    configured: false,
    rows: [],
    history: [],
    resource: null,
    prefs: {},
    config: {},
    categories: [],
  };
  const payload = { sub: 'fixture-user', exp: 4102444800, aud: 'authenticated', role: 'authenticated' };
  const token = btoa('{"alg":"HS256","typ":"JWT"}') + '.' + btoa(JSON.stringify(payload)).replace(/=+$/, '') + '.test';
  const user = {
    id: 'fixture-user',
    aud: 'authenticated',
    email: 'movil@example.test',
    app_metadata: {},
    user_metadata: {},
    created_at: '2026-01-01T00:00:00Z',
  };
  const blob = signedIn
    ? {
        'sb-mobile-fixture-auth-token': JSON.stringify({
          access_token: token,
          refresh_token: 'fixture',
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: payload.exp,
          user,
        }),
      }
    : {};
  const profile = {
    id: 'movil',
    name: 'Bot móvil',
    description: 'Política de prueba',
    instructions: 'Solo datos sintéticos',
    starter: '',
    tools: null,
    created_at: 1,
    updated_at: 1,
  };
  const session = {
    id: 'mobile-chat',
    title: 'Conversación de prueba',
    provider: 'local',
    model: 'prueba',
    profile: { id: profile.id, name: profile.name },
    created_at: 1,
    updated_at: 1,
    last_error: null,
  };
  const overrides = {
    theme_get: { mode: dark ? 'dark' : 'light' },
    supabase_session_get: { blob },
    autoimg_bs_config: {},
    agent_sessions_list: { sessions: [session] },
    agent_profiles_list: { profiles: [profile] },
    agent_messages_page: {
      messages: [
        { role: 'user', content: 'Consulta de prueba', id: 1 },
        { role: 'assistant', content: 'Respuesta de prueba', id: 2 },
      ],
      running: false,
      pending_approvals: [],
      before: null,
    },
    agent_messages_list: { messages: [], running: false, pending_approvals: [] },
    ai_providers_list: { providers: [], defaults: {} },
  };
  const calls = new Set();
  window.__mobileMethods = calls;
  window.electronAPI = {
    invoke: async (method) => {
      calls.add(method);
      return structuredClone(overrides[method] || data);
    },
    backendStatus: async () => ({ ready: true, state: 'ready', lastError: null, stderrTail: '' }),
    onNotify: () => () => {},
    onAutoUpdateStatus: () => () => {},
    minimizeWindow: async () => {},
    maximizeWindow: async () => {},
    closeWindow: async () => {},
    autoUpdateCheck: async () => ({ success: true }),
    setWindowBackground: async () => {},
    reportRendererEvent: () => {},
    reportRendererError: () => {},
  };
}
async function stats(root) {
  return root.evaluate((main) => {
    const box = main.getBoundingClientRect();
    function hasScroller(el) {
      for (let p = el.parentElement; p && p !== main; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.overflowX === 'auto' || s.overflowX === 'scroll') return true;
      }
      return false;
    }
    const offenders = [];
    for (const el of main.querySelectorAll('button, input, select, textarea, [role=button], [role=tab]')) {
      if (el.closest('[aria-hidden=true], [inert], .hidden') || getComputedStyle(el).visibility !== 'visible') continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.top < box.top - 2 || r.bottom > box.bottom + 2 || hasScroller(el)) continue;
      if (r.right > box.right + 3 || r.left < box.left - 3)
        offenders.push({
          x: Math.round(r.left - box.left),
          w: Math.round(r.width),
          name: (
            el.getAttribute('aria-label') ||
            el.title ||
            el.textContent ||
            el.placeholder ||
            el.getAttribute('data-testid') ||
            el.tagName
          )
            .trim()
            .slice(0, 75),
        });
    }
    return {
      width: Math.round(box.width),
      height: Math.round(box.height),
      overflow: main.scrollWidth - main.clientWidth,
      heading: Array.from(main.querySelectorAll('h1,h2,h3'))
        .filter((e) => e.getBoundingClientRect().height)
        .map((x) => x.textContent?.trim())
        .slice(0, 8),
      clipped: offenders.slice(0, 30),
      body: (main.textContent ?? '').trim().slice(0, 265),
    };
  });
}
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const fixture = await browser.newPage();
  await fixture.setContent(
    '<main style="width:320px"><button>Visible</button><button style="margin-left:330px">Recortado</button></main>',
  );
  const { clipped } = await stats(fixture.locator('main'));
  await fixture.close();
  if (clipped.length !== 1 || clipped[0].name !== 'Recortado') throw new Error('Falló el control de recortes.');
  mkdirSync(out, { recursive: true });
  const results = [];
  const widths = (process.env.MOBILE_WIDTHS || '320,390,430,1280').split(',').map(Number);
  const nameFilter = process.env.MOBILE_ROUTES?.split(',');
  for (const w of widths) {
    const mobile = w < 640;
    const context = await browser.newContext({
      viewport: { width: w, height: mobile ? (w === 568 ? 320 : Math.round(w * 1.98)) : 800 },
      hasTouch: mobile,
      isMobile: mobile,
      colorScheme: process.env.MOBILE_DARK ? 'dark' : 'light',
      reducedMotion: 'reduce',
    });
    await context.route('**/*', (r) => {
      const u = new URL(r.request().url());
      if (u.origin === base) return r.continue();
      if (u.hostname !== 'mobile-fixture.test') return r.abort();
      const time = '2026-12-11T00:00:00Z',
        dates = { created_at: time, updated_at: time };
      const fixture = {
        user_profiles: { display_name: 'Vista móvil', is_admin: true, is_disabled: false },
        espacios: [{ id: 'space-1', name: 'Operaciones de prueba', color: null, created_by: 'fixture-user', ...dates }],
        proyectos: [
          {
            id: 'project-1',
            espacio_id: 'space-1',
            name: 'Proyecto de prueba',
            color: null,
            is_favorite: false,
            ...dates,
          },
        ],
        tareas: [
          {
            id: 'task-1',
            proyecto_id: 'project-1',
            title: 'Revisar tablero',
            description: null,
            status: 'todo',
            priority: 'normal',
            assignee_id: null,
            start_date: '2026-12-11',
            due_date: '2026-12-12',
            sort_order: 0,
            created_by: null,
            ...dates,
          },
        ],
        board_columns: [
          {
            id: 'column-1',
            proyecto_id: 'project-1',
            key: 'todo',
            name: 'Por hacer',
            color: '#097186',
            sort_order: 0,
            is_done: false,
            is_system: true,
            ...dates,
          },
        ],
      };
      const headers = {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET, HEAD, OPTIONS',
      };
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers, body: '' });
      if (u.pathname === '/rest/v1/rpc/team_list_members') return r.fulfill({ status: 200, headers, json: [] });
      if (r.request().method() !== 'GET' && r.request().method() !== 'HEAD') return r.abort();
      return r.fulfill({ status: 200, headers, json: fixture[u.pathname.split('/').at(-1)] ?? [] });
    });
    await context.addInitScript(bridge, {
      signedIn: Boolean(process.env.MOBILE_SIGNED_IN),
      dark: Boolean(process.env.MOBILE_DARK),
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' && m.text().startsWith('ErrorBoundary')) errors.push(m.text().slice(0, 400));
    });
    await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByTestId('sidebar-group-reportes').waitFor({ timeout: 20000 });
    const theme = process.env.MOBILE_DARK ? 'dark' : 'light';
    await page.locator('html[data-theme="' + theme + '"]').waitFor({ state: 'attached' });
    const press = (locator) => (mobile ? locator.tap() : locator.click());
    for (const [group, views] of Object.entries(routes)) {
      for (const [id, label] of views) {
        if (nameFilter && !nameFilter.includes(id)) continue;
        const e0 = errors.length;
        try {
          const rail = page.getByTestId('sidebar-group-' + group);
          if (['agent', 'design', 'complementos'].includes(id)) await press(rail);
          else {
            const tab = page.getByRole('button', { name: label, exact: true });
            if (!(await tab.isVisible())) await press(rail);
            await press(tab);
            const sidebar = page.getByTestId('app-sidebar');
            if ((await sidebar.getAttribute('data-expanded')) === 'true') {
              const toggle = page.getByTestId('sidebar-toggle');
              if (await toggle.isVisible()) await press(toggle);
            }
          }
          const main = page.locator('main').first();
          await main.waitFor();
          if (id === 'agent')
            await main.getByRole('main', { name: 'Conversación del agente' }).waitFor({ timeout: 15000 });
          else await main.getByText(expected[id]).filter({ visible: true }).first().waitFor({ timeout: 15000 });
          for (let s = 0; s < 35; s++) {
            if ((await page.locator('main .loading-reveal:visible').count()) === 0) break;
            await page.waitForTimeout(90);
          }
          await page.waitForTimeout(220);
          if (id === 'espacios' && process.env.MOBILE_SIGNED_IN) {
            await main.getByRole('button', { name: 'Lista', exact: true }).waitFor();
            for (const view of ['Lista', 'Tablero', 'Tabla', 'Calendario', 'Gantt']) {
              await press(main.getByRole('button', { name: view, exact: true }));
              results.push({ w, id: 'espacios-' + view, ...(await stats(main)), errors: errors.slice(e0) });
              if (process.env.MOBILE_SHOTS !== '0')
                await page.screenshot({ path: out + '/' + w + '-espacios-' + view + '.png' });
            }
            await press(main.getByRole('button', { name: 'Lista', exact: true }));
          }
          const info = await stats(main);
          results.push({ w, id, ...info, errors: errors.slice(e0) });
          if (process.env.MOBILE_SHOTS !== '0')
            await page.screenshot({ path: out + '/' + w + '-' + id + '.png', timeout: 4500 });
        } catch (e) {
          results.push({ w, id, error: e.message.slice(0, 380), errors: errors.slice(e0) });
        }
        console.log(
          w,
          id,
          results.at(-1).error ||
            results.at(-1).errors?.[0] ||
            [results.at(-1).width, results.at(-1).clipped.length].join(' / '),
        );
      }
    }
    if (!nameFilter || nameFilter.includes('settings')) {
      const settingsStart = errors.length;
      try {
        await press(page.getByRole('button', { name: 'Abrir menú de cuenta' }));
        await press(page.getByRole('menuitem', { name: /Configuración|Ajustes/ }));
        const modal = page.getByRole('dialog', { name: 'Configuración', exact: true });
        await modal.waitFor();
        const sections = await modal
          .getByRole('navigation', { name: 'Secciones', exact: true })
          .getByRole('button')
          .all();
        for (const trigger of sections) {
          const section = ((await trigger.textContent()) ?? '').trim();
          await press(trigger);
          await page.waitForTimeout(170);
          results.push({ w, id: 'settings-' + section, ...(await stats(modal)), errors: errors.slice(settingsStart) });
          if (process.env.MOBILE_SHOTS !== '0')
            await page.screenshot({ path: out + '/' + w + '-settings-' + section + '.png' });
        }
        if (process.env.MOBILE_SHOTS !== '0') await page.screenshot({ path: out + '/' + w + '-settings.png' });
      } catch (e) {
        results.push({ w, id: 'settings', error: e.message.slice(0, 350) });
      }
    }
    await context.close();
  }
  writeFileSync(out + '/results.json', JSON.stringify(results, null, 2));
  await browser.close();
  const failures = results.filter(
    (r) => r.error || r.errors?.length || (r.width && r.width < 200) || r.clipped?.length,
  );
  if (failures.length) {
    console.error(failures.map((r) => [r.w, r.id, r.error || r.errors?.[0] || r.clipped]));
    process.exitCode = 1;
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
