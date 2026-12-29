'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.versions.electron) {
  if (process.env.ANTARES_PAGES_REAL !== '1') {
    console.log('Prueba real de páginas omitida; activa ANTARES_PAGES_REAL=1 para ejecutar Electron.');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-pages-real-'));
  const env = { ...process.env, ANTARES_PAGES_TEST_DIR: dir, LOCALAPPDATA: dir };
  delete env.ELECTRON_RUN_AS_NODE;
  require('./helpers/living-ui-real').prepare(dir);
  const launch = () => {
    const child = require('node:child_process').spawn(require('electron'), [__filename], {
      env, windowsHide: true, stdio: 'inherit',
    });
    const timeout = setTimeout(() => child.kill(), 60000);
    child.on('error', (error) => { console.error(error); process.exitCode = 1; });
    child.on('exit', (code) => {
      clearTimeout(timeout);
      if (code === 0 && !env.ANTARES_PAGES_RESTART) {
        env.ANTARES_PAGES_RESTART = '1';
        return launch();
      }
      assert(dir.startsWith(path.join(os.tmpdir(), 'antares-pages-real-')));
      fs.rmSync(dir, { recursive: true, force: true });
      process.exitCode = code ?? 1;
    });
  };
  launch();
} else {
  require('../electron/agent-preview').registerPageScheme();
  const { app, BrowserWindow, webContents } = require('electron');
  app.setPath('userData', process.env.ANTARES_PAGES_TEST_DIR);
  app.on('window-all-closed', () => {});
  const verifyPageControls = async (window) => {
    const preview = require('../electron/agent-preview');
    const metrics = (group, item, count = 4) => {
      const card = `<article class="${item}"><span>Saldo al cierre</span><strong class="kpi-v">S/ 8,409.44</strong></article>`;
      return `<div class="${group}">${card.repeat(count)}</div>`;
    };
    const page = {
      version: 1, title: 'Panel de reservorios', rows: [], columns: [], data: {}, script: '',
      html: '<h1>Panel de reservorios</h1><p>Filtra los resultados por sector.</p>'
        + '<div class="page-filters"><label>Buscar <input placeholder="Nombre del reservorio"></label>'
        + '<label>Sector <select><option>Todos los sectores</option><option>Bayóvar</option></select></label></div>'
        + '<section class="page-section"><h2>Resultados</h2><p>Datos de prueba.</p>'
        + '<div class="page-bars"><button class="page-bar" aria-pressed="true">Sector norte</button>'
        + '<button class="page-bar" aria-pressed="false">Sector sur</button></div></section>'
        + '<style>.saved .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(205px,1fr));gap:12px}</style>'
        + `<section class="saved">${metrics('kpis', 'kpi')}</section>`
        + metrics('page-metrics', 'page-metric') + metrics('page-metrics', 'page-metric', 3),
    };
    const url = await preview.embedPage(page, 'dark');
    const dashboard = fs.readFileSync(path.join(__dirname, '../frontend/src/components/agent/openui-dashboard.css'), 'utf8');
    const host = `<!doctype html><style>${dashboard}</style><body style="margin:0;background:#080808"><iframe sandbox="allow-scripts" src="${url}" `
      + 'style="display:block;width:100%;height:360px;border:0"></iframe>'
      + '<section class="agent-openui"><div class="agent-openui__body">'
      + metrics('agent-openui__metrics', 'agent-openui__metric') + metrics('agent-openui__cards', 'agent-openui__card')
      + '</div></section></body>';
    await window.loadURL(`data:text/html,${encodeURIComponent(host)}`);
    const contents = window.webContents;
    const frame = contents.mainFrame.frames.find((item) => item.url === url);
    assert(frame, 'la página debe cargar en el iframe aislado');
    const run = (code) => frame.executeJavaScript(code);
    const setTheme = (scheme, background, vars) => contents.executeJavaScript(`(() => {
      document.documentElement.style.colorScheme = ${JSON.stringify(scheme)};
      document.body.style.background = ${JSON.stringify(background)};
      const iframe = document.querySelector('iframe');
      iframe.style.colorScheme = ${JSON.stringify(scheme)};
      iframe.contentWindow.postMessage(${JSON.stringify({
        type: 'antares-page-theme', colorScheme: scheme, vars,
      })}, '*');
    })()`);
    const read = () => run(`(() => {
      const select = document.querySelector('select');
      const option = select.options[1];
      const optionStyle = getComputedStyle(option);
      const labelStyle = getComputedStyle(select.parentElement);
      const placeholder = getComputedStyle(document.querySelector('input'), '::placeholder');
      const inputStyle = getComputedStyle(document.querySelector('input'));
      const picker = getComputedStyle(select, '::picker(select)').backgroundColor;
      const canvas = document.createElement('canvas').getContext('2d');
      const luminance = (color) => {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
        const [r, g, b] = Array.from(canvas.getImageData(0, 0, 1, 1).data).slice(0, 3).map((channel) => {
          const value = channel / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const contrast = (text, background) => {
        const [darker, lighter] = [luminance(text), luminance(background)].sort((a, b) => a - b);
        return (lighter + 0.05) / (darker + 0.05);
      };
      return { scheme: getComputedStyle(document.documentElement).colorScheme,
        labelSize: parseFloat(labelStyle.fontSize),
        placeholderOpacity: placeholder.opacity,
        appearance: getComputedStyle(select).appearance,
        inactiveBarOpacity: getComputedStyle(document.querySelector('.page-bar[aria-pressed="false"]')).opacity,
        picker,
        optionContrast: contrast(optionStyle.color, optionStyle.backgroundColor),
        placeholderContrast: contrast(placeholder.color, inputStyle.backgroundColor),
      };
    })()`);
    contents.debugger.attach('1.3');
    try {
      const press = async (key, code, windowsVirtualKeyCode) => {
        for (const type of ['keyDown', 'keyUp']) {
          await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode });
        }
      };
      const isOpen = () => run('document.querySelector("select").matches(":open")');
      const open = async () => {
        const point = await run(`(() => {
          const box = document.querySelector('select').getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        })()`);
        for (const type of ['mousePressed', 'mouseReleased']) {
          await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
        }
        assert.equal(await isOpen(), true);
      };
      const themes = {
        dark: ['#080808', { '--page-text': '#fafafa', '--page-field': '#202020', '--page-muted': '#777' }],
        light: ['#fff', { '--page-text': '#181818', '--page-field': '#eee', '--page-muted': '#555' }],
      };
      for (const [scheme, [background, vars]] of Object.entries(themes)) {
        await setTheme(scheme, background, vars);
        const deadline = Date.now() + 3000;
        const themed = () => run(`document.documentElement.style.getPropertyValue('--page-field') === '${vars['--page-field']}'`);
        while (!(await themed()) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
        assert(await themed(), 'el iframe recibe el tema del chat');
        await run('Promise.all(document.querySelector("input").getAnimations().map(animation => animation.finished)).then(() => true)');
        const style = await read();
        assert.equal(style.scheme, scheme);
        assert.equal(style.appearance, 'base-select', 'el menú se pinta dentro del documento');
        assert.notEqual(style.picker, 'rgba(0, 0, 0, 0)', 'el menú tiene un fondo opaco');
        assert.ok(style.optionContrast >= 4.5, 'contraste de las opciones: ' + JSON.stringify(style));
        assert.ok(style.labelSize >= 13, 'las etiquetas se leen junto a los controles');
        assert.equal(style.placeholderOpacity, '1');
        assert.ok(style.placeholderContrast >= 4.5, 'contraste de la ayuda: ' + JSON.stringify(style));
        assert.equal(style.inactiveBarOpacity, '1', 'las etiquetas de barras sin seleccionar conservan su contraste');

        await run('document.querySelector("select").selectedIndex = 0;');
        await open();
        await press('ArrowDown', 'ArrowDown', 40);
        await press('Escape', 'Escape', 27);
        assert.equal(await isOpen(), false);
        assert.equal(await run('document.querySelector("select").selectedIndex'), 0);
        await open();
        await press('ArrowDown', 'ArrowDown', 40);
        await press('Enter', 'Enter', 13);
        assert.equal(await isOpen(), false);
        assert.equal(await run('document.querySelector("select").value'), 'Bayóvar');
      }
      const countColumns = selector => `Array.from(document.querySelectorAll('${selector}'), grid =>
        new Set(Array.from(grid.children, card => card.offsetLeft)).size)`;
      for (const [width, columns] of [[832, 4], [540, 2], [360, 2], [300, 1], [832, 4]]) {
        await contents.executeJavaScript(`document.body.style.width = "${width}px"`);
        const deadline = Date.now() + 3000;
        while (await run('innerWidth') !== width && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(await run('innerWidth'), width);
        assert(await run('document.documentElement.scrollWidth <= document.documentElement.clientWidth'));
        const counts = await run(countColumns('.kpis, .page-metrics'));
        assert.deepEqual(counts.slice(0, 2), [columns, columns], `columnas de indicadores a ${width}px`);
        if (width === 832) assert.equal(counts[2], 3);
        const panels = await contents.executeJavaScript(countColumns('.agent-openui__metrics, .agent-openui__cards'));
        assert.deepEqual(panels, [columns, columns], `columnas del panel a ${width}px`);
      }
    } finally {
      contents.debugger.detach();
    }
    console.log('Electron real: contraste, selección y Escape en el iframe claro y oscuro, sin desborde a 360 px.');
  };
  const verifyHtmlFile = async (browser, main) => {
    const file = path.join(process.env.ANTARES_PAGES_TEST_DIR, 'Caja & gastos.html');
    fs.writeFileSync(file, '<button onclick="this.textContent=42">Calcular</button>');
    const first = await browser.openHtml(file, 's1');
    const contents = webContents.getAllWebContents().find(item => item.getURL() === first.url);
    const frame = contents.mainFrame.frames.find(item => item.url.endsWith('/content.html'));
    assert.equal(await frame.executeJavaScript('typeof require + ":" + typeof window.electronAPI'), 'undefined:undefined');
    assert.equal(await frame.executeJavaScript('try { parent.document.body; false } catch { true }'), true);
    assert.equal(await frame.executeJavaScript('fetch("https://example.com/leak").then(() => false, () => true)'), true);
    await frame.executeJavaScript('document.querySelector("button").click()');
    const updates = [];
    const send = main.webContents.send;
    main.webContents.send = function (channel, method, payload, ...args) {
      if (method === 'agent.browser') updates.push(payload);
      return send.call(this, channel, method, payload, ...args);
    };
    const other = await browser.openHtml(file, 's2').finally(() => { main.webContents.send = send; });
    assert.notEqual(other.active_tab, first.active_tab);
    const switches = updates.filter(update => update.active_tab === other.active_tab);
    assert.ok(switches.length > 0);
    assert.ok(switches.every(update => update.open && update.url === other.url && !update.loading));
    assert.ok(updates.every(update => update.tabs.every(tab => tab.id !== other.active_tab || tab.url === other.url)));
    assert.equal((await browser.openHtml(file, 's1')).active_tab, first.active_tab);
    assert.equal(await frame.executeJavaScript('document.body.innerText'), '42');
    browser.closeTab(first.active_tab);
    assert.equal(require('../electron/agent-preview').pageResponse(first.url).status, 404);
    const reopened = await browser.openHtml(file, 's1');
    assert.notEqual(reopened.url, first.url);
    fs.writeFileSync(file, '<h1>Revisión nueva</h1>');
    assert.notEqual((await browser.openHtml(file, 's1')).url, reopened.url);
    fs.unlinkSync(file);
    await assert.rejects(browser.openHtml(file, 's1'));
    console.log('Electron real: HTML aislado, pestañas por conversación, cierre, reapertura y revisión verificados.');
  };
  const verifyDesignNavigation = async (window) => {
    const source = fs.readFileSync(path.join(__dirname, '../backend/core/agent/design_canvas.py'), 'utf8');
    const script = source.match(/_SCRIPT = r"""([\s\S]*?)"""/)?.[1];
    assert(script, 'El fixture necesita el script del lienzo de Design');
    const preview = require('../electron/agent-preview');
    const boards = ['a', 'b'].map((id, index) => ({ id, w: 390, h: 844, x: index * 470, y: 0,
      html: `<button data-goto="${index === 0 ? 'b' : 'a'}">${id}</button>` }));
    await window.loadURL(await preview.embedPage({
      version: 1, title: 'Prototipo', html: '<div id="design-canvas"></div>', script, rows: [], columns: [],
      data: { design_canvas: { title: 'Prototipo', boards, notes: [] } },
    }, 'dark'));
    const contents = window.webContents;
    const run = (code) => contents.executeJavaScript(code);
    const deadline = Date.now() + 5000;
    while (!await run('!!document.querySelector(".dc-host")') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await run('const jump = document.querySelector(".dc-bar select"); jump.value = "a"; jump.dispatchEvent(new Event("change"));');
    contents.debugger.attach('1.3');
    for (const [index, target] of ['b', 'a'].entries()) {
      const point = await run(`(() => {
        const button = document.querySelectorAll('.dc-host')[${index}].shadowRoot.querySelector('button');
        const box = button.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      })()`);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
      }
      assert.equal(await run('document.querySelector(".dc-bar select").value'), target);
    }
    console.log('Electron real: los enlaces de Design navegan con clic en ambos sentidos.');
  };
  app.whenReady().then(async () => {
    require('../electron/agent-preview').installPageProtocol();
    const restart = process.env.ANTARES_PAGES_RESTART === '1';
    await require('./helpers/living-ui-real').verify(process.env.ANTARES_PAGES_TEST_DIR, restart);
    if (restart) return;
    const main = new BrowserWindow({ width: 1100, height: 850, show: false });
    const { stubModule } = require('./helpers/harness');
    stubModule('electron/window-manager', { getMainWindow: () => main });
    const browser = require('../electron/agent-browser');
    browser.dock({ x: 0, y: 0, width: 1100, height: 850 });
    try {
      const result = await browser.openPage({ version: 1, title: 'Panel de trabajos',
        html: '<h1>Trabajos de octubre</h1><p>Filtros y métricas sobre 235 órdenes de trabajo.</p>'
          + '<label>Metrado mínimo <input id="minimum" type="number"></label> '
          + '<button id="reset">Restablecer filtros</button><h2>Resumen</h2><p id="summary"></p>'
          + '<style>.saved-chart{height:270px;min-height:270px}</style>'
          + '<div class="page-chart-grid"><div id="chart" class="page-chart saved-chart"></div>'
          + '<div id="pie" class="page-chart saved-chart"></div></div>'
          + '<ul id="legend" class="page-legend"><li>Las Lomas (ML)</li><li>Sol Naciente (ML)</li></ul>'
          + '<section class="page-section"><h2>Matriz cuadrilla × cargo</h2><div class="page-table">'
          + '<table style="min-width:640px"><thead><tr><th>OT</th><th>Metrado (ml)</th></tr></thead>'
          + '<tbody id="rows"></tbody></table></div></section>',
        script: `const rows = AntaresPage.rows;
const input = document.querySelector('#minimum');
function render() {
  const filtered = rows.filter(row => row.metrado >= Number(input.value));
  const totals = [
    filtered.filter(row => row.metrado === 80).length,
    filtered.filter(row => row.metrado === 50).length,
  ];
  const labels = ['Las Lomas', 'Sol Naciente'];
  AntaresPage.chart(document.querySelector('#chart'), {
    type: 'line', title: 'OT por cuadrilla', labels,
    series: [{ name: 'OT', data: totals }, { name: 'Revisión', data: totals.map(total => total / 2) }],
  });
  AntaresPage.chart(document.querySelector('#pie'), {
    type: 'pie', title: 'Distribución', labels, series: [{ name: 'OT', data: totals }],
  });
  document.querySelector('#summary').textContent = filtered.length + ' OT · ' + filtered.reduce((sum, row) => sum + row.metrado, 0) + ' ml';
  document.querySelector('#rows').innerHTML = filtered.slice(0, 15).map(row => '<tr><td>' + row.ot + '</td><td>' + row.metrado + '</td></tr>').join('');
}
input.addEventListener('input', render);
document.querySelector('#reset').addEventListener('click', () => { input.value = ''; render(); });
render(); window.ready = true;`,
        data: { text: '</script><img src=x onerror=bad()>' },
        rows: Array.from({ length: 235 }, (_, index) => ({ ot: index + 1, metrado: index < 11 ? 80 : 50 })),
        columns: ['ot', 'metrado'],
      }, 'dark');
      const contents = webContents.getAllWebContents().find((item) => item.getURL() === result.url);
      assert(contents);
      const waitForPage = async () => {
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          const frame = contents.mainFrame.frames.find((item) => item.url.endsWith('/content.html'));
          if (frame && await frame.executeJavaScript('window.ready === true').catch(() => false)) return frame;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error('El módulo de la página no arrancó');
      };
      let frame = await waitForPage();
      assert.equal(await frame.executeJavaScript('getComputedStyle(document.documentElement).colorScheme'), 'dark');
      assert.equal(await frame.executeJavaScript('document.querySelector("#summary").textContent'), '235 OT · 12080 ml');
      const readChartMetrics = () => frame.executeJavaScript(`(() => {
        const box = document.querySelector('#chart');
        const svg = box.querySelector('svg');
        const rect = svg.getBoundingClientRect();
        const pie = document.querySelector('#pie svg').getBoundingClientRect();
        const legend = document.querySelector('#legend').getBoundingClientRect();
        const table = document.querySelector('.page-table');
        return {
          width: Number(svg.getAttribute('width')),
          cssWidth: rect.width,
          container: box.clientWidth,
          height: Number(svg.getAttribute('height')),
          bottom: rect.bottom,
          pieBottom: pie.bottom,
          pieTop: pie.top,
          chartTop: rect.top,
          legendTop: legend.top,
          legendBottom: legend.bottom,
          tableTop: table.getBoundingClientRect().top,
          tableScroll: table.scrollWidth > table.clientWidth,
          pageScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      })()`);
      const chartDeadline = Date.now() + 3000;
      let chart;
      while (Date.now() < chartDeadline) {
        chart = await readChartMetrics();
        if (Math.abs(chart.width - chart.container) <= 1 && Math.abs(chart.cssWidth - chart.width) <= 1) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert(Math.abs(chart.width - chart.container) <= 1, 'el gráfico usa el ancho del contenedor: ' + JSON.stringify(chart));
      assert(Math.abs(chart.cssWidth - chart.width) <= 1, 'el gráfico conserva su escala: ' + JSON.stringify(chart));
      assert.equal(chart.height, 500);
      const verifyChartFlow = (layout) => {
        assert.ok(layout.legendTop >= Math.max(layout.bottom, layout.pieBottom), 'la leyenda empieza después de los gráficos: ' + JSON.stringify(layout));
        assert.ok(layout.tableTop >= layout.legendBottom, 'la tabla empieza después de la leyenda');
        assert.equal(layout.pageScroll, false, 'la página no se desplaza en horizontal');
      };
      verifyChartFlow(chart);
      assert.equal(chart.pieTop, chart.chartTop, 'los gráficos comparten fila cuando hay espacio');
      await frame.executeJavaScript('document.querySelector("#minimum").value = "80"; document.querySelector("#minimum").dispatchEvent(new Event("input"));');
      assert.equal(await frame.executeJavaScript('document.querySelector("#summary").textContent'), '11 OT · 880 ml');
      assert.equal(await frame.executeJavaScript('document.querySelectorAll("tbody tr").length'), 11);
      verifyChartFlow(await readChartMetrics());
      assert.equal(await frame.executeJavaScript('AntaresPage.data.text'), '</script><img src=x onerror=bad()>');
      assert.equal(await frame.executeJavaScript('typeof require + ":" + typeof window.electronAPI'), 'undefined:undefined');
      assert.equal(await frame.executeJavaScript('try { parent.document.body; false } catch { true }'), true);
      assert.equal(await frame.executeJavaScript('fetch("https://example.com/leak").then(() => false, () => true)'), true);
      await frame.executeJavaScript('document.querySelector("#reset").click();');
      assert.equal(await frame.executeJavaScript('document.querySelector("#summary").textContent'), '235 OT · 12080 ml');
      verifyChartFlow(await readChartMetrics());
      await frame.executeJavaScript('document.body.style.maxWidth = "420px"');
      const resizeDeadline = Date.now() + 3000;
      while (Date.now() < resizeDeadline) {
        chart = await readChartMetrics();
        if (chart.container < 420 && Math.abs(chart.width - chart.container) <= 1) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      verifyChartFlow(chart);
      assert.ok(chart.container < 420 && Math.abs(chart.width - chart.container) <= 1, 'el gráfico se ajusta al estrechar la ventana: ' + JSON.stringify(chart));
      assert.ok(chart.pieTop >= chart.bottom, 'los gráficos se apilan cuando falta espacio');
      assert.equal(chart.tableScroll, true, 'solo la tabla conserva desplazamiento horizontal');
      const reloaded = new Promise((resolve) => contents.once('did-finish-load', resolve));
      await browser.navigate('reload', undefined, result.active_tab);
      await reloaded;
      frame = await waitForPage();
      assert.equal(await frame.executeJavaScript('document.querySelector("#summary").textContent'), '235 OT · 12080 ml');
      chart = await readChartMetrics();
      verifyChartFlow(chart);
      assert.equal(chart.pieTop, chart.chartTop, 'la vista ancha vuelve a poner los gráficos en la misma fila');
      let navigationFailure = null;
      contents.on('did-fail-load', (_event, _code, description, url) => {
        if (url.includes('antares-page-security-check')) navigationFailure = description;
      });
      await frame.executeJavaScript('location.href = "https://example.com/antares-page-security-check";').catch(() => {});
      const navigationDeadline = Date.now() + 3000;
      while (!navigationFailure && Date.now() < navigationDeadline) await new Promise((resolve) => setTimeout(resolve, 50));
      assert(['ERR_BLOCKED_BY_CSP', 'ERR_BLOCKED_BY_CLIENT'].includes(navigationFailure), 'la navegación externa debe bloquearse');
      console.log('Electron real: gráficos, leyenda y tabla sin solaparse, filtros, restablecimiento, recarga y aislamiento aprobados.');
      await verifyHtmlFile(browser, main);
      browser.close();
      await verifyPageControls(main);
      await verifyDesignNavigation(main);
    } finally {
      browser.close();
      require('../electron/agent-preview').close();
      main.destroy();
    }
  }).then(() => app.exit(0), (error) => { console.error(error); app.exit(1); });
}
