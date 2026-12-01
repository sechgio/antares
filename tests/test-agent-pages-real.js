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
  const child = require('node:child_process').spawn(require('electron'), [__filename], {
    env, windowsHide: true, stdio: 'inherit',
  });
  const timeout = setTimeout(() => child.kill(), 60000);
  child.on('error', (error) => { console.error(error); process.exitCode = 1; });
  child.on('exit', (code) => {
    clearTimeout(timeout);
    assert(dir.startsWith(path.join(os.tmpdir(), 'antares-pages-real-')));
    fs.rmSync(dir, { recursive: true, force: true });
    process.exitCode = code ?? 1;
  });
} else {
  require('../electron/agent-preview').registerPageScheme();
  const { app, BrowserWindow, webContents } = require('electron');
  app.setPath('userData', process.env.ANTARES_PAGES_TEST_DIR);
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
      browser.close();
      await verifyDesignNavigation(main);
    } finally {
      browser.close();
      require('../electron/agent-preview').close();
      main.destroy();
    }
  }).then(() => app.exit(0), (error) => { console.error(error); app.exit(1); });
}
