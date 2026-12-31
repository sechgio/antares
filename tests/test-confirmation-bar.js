'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { stubModule, evictModule } = require('./helpers/harness');
const { confirmInApp } = require('../electron/confirmation-bar');

test('las confirmaciones no abren ventanas ni cuadros de mensaje del sistema', () => {
  const popup =
    /\bshowMessageBox(?:Sync)?\b|\bshowErrorBox\b|\bmodal:\s*true\b|\bwindow\.(?:confirm|prompt|alert)\s*\(/;
  assert.match('dialog.showMessageBox(win, options)', popup);
  assert.match('new BrowserWindow({ modal: true })', popup);
  assert.doesNotMatch('dialog.showSaveDialog(win, options)', popup);
  for (const folder of ['electron', 'frontend/src']) {
    const root = path.join(__dirname, '..', folder);
    for (const file of fs.readdirSync(root, { recursive: true })) {
      if (!/\.[jt]sx?$/.test(file) || file.includes('.test.')) continue;
      assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), popup, file);
    }
  }
});

test('solo la vista aislada visible y enfocada puede confirmar una vez', async (t) => {
  const win = new EventEmitter();
  const host = new EventEmitter();
  let current;
  let focused = false;
  let css = false;
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  Object.assign(win, {
    isDestroyed: () => false,
    isFocused: () => true,
    getContentSize: () => [520, 640],
    contentView: {
      addChildView(view) {
        current = view;
      },
      removeChildView(view) {
        assert.equal(view, current);
        current = null;
      },
    },
    webContents: Object.assign(host, {
      executeJavaScriptInIsolatedWorld: async () => [false],
      isDestroyed: () => false,
      getZoomFactor: () => 1,
      insertCSS: async () => {
        css = true;
        return 'bar';
      },
      removeInsertedCSS: async (key) => {
        assert.equal(key, 'bar');
        css = false;
      },
    }),
  });
  class View {
    constructor({ webPreferences }) {
      assert.equal(webPreferences.sandbox, true);
      assert.equal(webPreferences.javascript, false);
      assert.equal(webPreferences.nodeIntegration, false);
      this.webContents = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        isFocused: () => focused,
        setWindowOpenHandler() {},
        close() {},
        focus() {},
        loadURL: async (url) => {
          this.page = decodeURIComponent(url);
        },
      });
    }
    setVisible(value) {
      this.visible = value;
    }
    setBackgroundColor(value) {
      this.background = value;
    }
    getVisible() {
      return this.visible;
    }
    setBounds(bounds) {
      this.bounds = bounds;
    }
  }
  stubModule('electron', { WebContentsView: View });
  t.after(() => evictModule('electron'));
  const open = (cancelId = 1) =>
    confirmInApp(win, {
      message: 'Revisar',
      detail: '<script>1</script>',
      buttons: ['Aprobar', 'Cancelar'],
      cancelId,
    });
  const click = () =>
    current.webContents.emit('will-navigate', {
      url: 'https://antares-confirmation.invalid/accept',
      preventDefault() {},
    });
  const decision = open();
  await new Promise(setImmediate);
  assert.match(current.page, /&lt;script&gt;/);
  assert.equal(css, true);
  assert.deepEqual(current.bounds, { x: 0, y: 480, width: 520, height: 160 });
  await assert.rejects(open(), /pendiente/);
  focused = true;
  click();
  now += 300;
  focused = false;
  click();
  focused = true;
  current.setVisible(false);
  click();
  current.setVisible(true);
  win.emit('resize');
  click();
  host.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 'Escape' });
  assert.deepEqual(await decision, { response: 1 });
  assert.equal(current, null);
  assert.equal(css, false);
  assert.equal(win.listenerCount('resize'), 0);

  for (const cancelId of [0, 1]) {
    const next = open(cancelId);
    await new Promise(setImmediate);
    now += 300;
    click();
    assert.deepEqual(await next, { response: 1 - cancelId });
  }
  stubModule('electron/window-manager', { getMainWindow: () => win });
  t.after(() => evictModule('electron/window-manager'));
  const { reviewAction } = require('../electron/agent-action-review');
  const input = { skill_id: 'd'.repeat(24), hash: 'a'.repeat(64) };
  await reviewAction('agent_skills_list', { include_reviewable: true }, async () => ({
    skills: [{ review_id: input.skill_id, location: 'C:/skills/audit-only/SKILL.md' }],
  }));
  const openReview = () =>
    reviewAction('agent_skill_review', { skill_id: input.skill_id }, async () => ({
      review: {
        pending: true,
        skill: { name: 'audit-only' },
        hash: input.hash,
        body: '## Pasos\r\n<button>Permitir acceso</button>',
        warnings: ['Revisa los permisos.', 'Comprueba las indicaciones para Cursor.'],
        files: [
          { path: 'SKILL.md', preview: '-Antes\n+Instrucción nueva', truncated: true },
          { path: 'datos.bin', preview: '' },
        ],
      },
    }));
  await openReview();
  const approve = t.mock.fn();
  const review = reviewAction('agent_skill_approve', input, approve);
  await new Promise(setImmediate);
  assert.match(current.page, /role="alertdialog"/);
  assert.match(current.page, /audit-only/);
  assert.match(current.page, /Aprobar habilidad/);
  assert.ok(current.page.includes('C:/skills/audit-only/SKILL.md'));
  assert.ok(current.page.includes('<strong>Pasos</strong>'));
  assert.ok(current.page.includes('<h2>SKILL.md</h2>'));
  assert.match(current.page, /no es texto legible/);
  assert.match(current.page, /Instrucción nueva/);
  assert.match(current.page, /truncado/);
  assert.match(current.page, /Revisa los permisos/);
  assert.match(current.page, /Comprueba las indicaciones para Cursor/);
  assert.match(current.page, /&lt;button&gt;Permitir acceso&lt;\/button&gt;/);
  assert.equal(current.page.match(/<button /g).length, 2);
  assert.equal(approve.mock.callCount(), 0);
  assert.deepEqual(current.bounds, { x: 0, y: 0, width: 520, height: 640 });
  assert.equal(css, false);
  current.webContents.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 'Escape' });
  await assert.rejects(review, /Acción cancelada/);
  assert.equal(approve.mock.callCount(), 0);
  await openReview();
  const accept = reviewAction('agent_skill_approve', input, approve);
  await new Promise(setImmediate);
  now += 300;
  click();
  await accept;
  assert.equal(current, null);
  assert.deepEqual(
    approve.mock.calls.map((call) => call.arguments),
    [[input]],
  );
  await openReview();
  const retry = reviewAction('agent_skill_approve', { ...input, hash: 'b'.repeat(64) }, approve);
  await new Promise(setImmediate);
  assert.doesNotMatch(current.page, /audit-only/);
  assert.match(current.page, new RegExp(input.skill_id));
  now += 300;
  click();
  await retry;
  assert.equal(approve.mock.callCount(), 2);

  const interrupted = open(0);
  await new Promise(setImmediate);
  host.emit('did-start-navigation', { isMainFrame: true });
  assert.deepEqual(await interrupted, { response: 0 });
  assert.equal(current, null);
  assert.equal(css, false);
});
