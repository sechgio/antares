'use strict';

const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const Module = require('node:module');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');
const { fileApprovalCard } = require('../electron/agent-file-approval-card');

test('la tarjeta de archivos decide solo desde su vista y vincula la solicitud vigente', async (t) => {
  const owner = new EventEmitter();
  const decisions = [];
  let shownView;
  let now = 1000;
  let focused = true;
  const notices = new EventEmitter();
  const approval = {
    id: 'a1',
    session_id: 'chat1',
    status: 'pending',
    fingerprint: 'specific-write',
    temporary_scope: 'C:\\Proyecto',
    undo_possible: true,
    risk: 'medium', risk_reason: 'Reemplaza contenido',
    channel: 'files',
    method: 'fs_write',
    params: { path: 'nota.txt', content: '<script>texto</script>' },
    resources: [{ path: 'C:\\Proyecto\\nota.txt' }],
  };
  Object.assign(owner, {
    isDestroyed: () => false,
    isFocused: () => true,
    getContentBounds: () => ({ width: 900, height: 700 }),
    contentView: {
      addChildView(view) {
        shownView = view;
      },
      removeChildView() {},
    },
    webContents: {
      async executeJavaScriptInIsolatedWorld(_world, [{ code }]) {
        const rect = { x: 80, y: 60, left: 80, top: 60, right: 680, bottom: 296, width: 600, height: 236 };
        const slot = { getBoundingClientRect: () => rect, contains: (node) => node === slot };
        const document = {
          hidden: false,
          documentElement: { dataset: {} },
          getElementById: () => slot,
          elementFromPoint(x, y) {
            const xInset = Math.min(x - rect.left, rect.right - x);
            const yInset = Math.min(y - rect.top, rect.bottom - y);
            return xInset >= 0 && yInset >= 0 && xInset + yInset >= 8 ? slot : null;
          },
        };
        return runInNewContext(code, { document });
      },
      getZoomFactor: () => 1,
      send(_channel, _method, body) {
        notices.emit('done', body);
      },
    },
  });
  class IsolatedView {
    constructor(options) {
      this.options = options;
      this.webContents = Object.assign(new EventEmitter(), {
        async loadURL(url) {
          this.page = decodeURIComponent(url.slice(url.indexOf(',') + 1));
        },
        async executeJavaScriptInIsolatedWorld(_world, [{ code }]) {
          return runInNewContext(code, { document: { getElementById: () => ({ value: ' Mejor resume ' }) } });
        },
        setWindowOpenHandler() {},
        isFocused: () => focused,
        isDestroyed: () => false,
        close() {},
      });
    }
    setVisible(value) {
      this.visible = value;
    }
    getVisible() {
      return this.visible;
    }
    setBackgroundColor() {}
    setBounds() {}
  }
  const close = { action: 'close', view_id: 'a'.repeat(36), approval_id: 'a1', session_id: 'chat1' };
  const open = { ...close, action: 'open' };
  const original = Module._load;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(Module, '_load', function (name, parent, isMain) {
    if (name === 'electron') return { WebContentsView: IsolatedView };
    if (name === './window-manager') return { getMainWindow: () => owner };
    if (name === './ipc-router') return { _callBackend: async () => ({ approval: { ...approval } }) };
    if (name === './agent-runtime') {
      return {
        open: async () => {},
        handlers: {
          agent_approve: async (params) => decisions.push(params),
          agent_deny: async (params) => decisions.push({ ...params, denied: true }),
        },
      };
    }
    return original.call(this, name, parent, isMain);
  });
  const choice = (action) => {
    const preventDefault = t.mock.fn();
    shownView.webContents.emit('will-navigate', {
      url: `https://antares-file-approval.invalid/${action}`,
      preventDefault,
    });
    assert.equal(preventDefault.mock.callCount(), 1);
  };
  try {
    assert.deepEqual(await fileApprovalCard({ ...open, session_id: 'otro-chat' }), { opened: false });
    assert.equal(shownView, undefined);
    assert.deepEqual(await fileApprovalCard(open), { opened: true });
    assert.equal(shownView.options.webPreferences.javascript, false);
    assert.equal(shownView.options.webPreferences.sandbox, true);
    assert.equal(shownView.getVisible(), true, 'el borde redondeado no oculta la tarjeta');
    assert.match(shownView.webContents.page, /&lt;script&gt;texto&lt;\/script&gt;/);
    assert.match(shownView.webContents.page, /Proyecto/);
    assert.match(shownView.webContents.page, /Riesgo medio · Reemplaza contenido/);
    assert.match(shownView.webContents.page, /Permitir durante 15 minutos/);
    assert.match(shownView.webContents.page, /deshacer/);
    choice('once');
    now += 500;
    focused = false;
    choice('files');
    focused = true;
    choice('desconocido');
    assert.deepEqual(decisions, []);

    const applied = once(notices, 'done');
    choice('files');
    choice('once');
    assert.deepEqual(await applied, [{ view_id: open.view_id }]);
    assert.deepEqual(decisions, [{ approval_id: 'a1', channel: 'files', rule: 'allow' }]);

    assert.deepEqual(await fileApprovalCard(open), { opened: true });
    now += 500;
    approval.fingerprint = 'different-write';
    const failed = once(notices, 'done');
    choice('once');
    assert.match((await failed)[0].error, /No se pudo aplicar/);
    assert.equal(decisions.length, 1);
    await fileApprovalCard(open);
    now += 500;
    const allowed = once(notices, 'done');
    choice('temporary');
    await allowed;
    assert.deepEqual(decisions.at(-1), { approval_id: 'a1', temporary: true });

    approval.manual_only = true;
    await fileApprovalCard(open);
    assert.doesNotMatch(shownView.webContents.page, /Permitir durante 15 minutos/);
    now += 500;
    const denied = once(notices, 'done');
    choice('deny');
    await denied;
    assert.deepEqual(decisions.at(-1), { approval_id: 'a1', denied: true, reason: 'Mejor resume' });
  } finally {
    await fileApprovalCard(close);
  }
});
