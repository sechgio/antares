'use strict';

const { alive } = require('./agent-browser-partitions');

const HOST_SIZE = { width: 1280, height: 860 };

function clampBounds(bounds, zoom, size) {
  const scale = Number(zoom) > 0 ? Number(zoom) : 1;
  const x = Math.max(0, Math.round(Number(bounds.x) * scale));
  const y = Math.max(0, Math.round(Number(bounds.y) * scale));
  const width = Math.max(0, Math.min(Math.round(Number(bounds.width) * scale), size.width - x));
  const height = Math.max(0, Math.min(Math.round(Number(bounds.height) * scale), size.height - y));
  return { x, y, width, height };
}

function validBounds(bounds) {
  return (
    !!bounds &&
    ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(Number(bounds[key]))) &&
    Number(bounds.width) > 0 &&
    Number(bounds.height) > 0
  );
}

function createViewport(tabs) {
  let host = null;
  let docked = null;
  let dockHidden = false;

  function hostWindow(electron) {
    if (alive(host)) return host;
    const created = new electron.BrowserWindow({
      ...HOST_SIZE,
      x: -32000,
      y: -32000,
      show: false,
      opacity: 0,
      frame: false,
      skipTaskbar: true,
      focusable: false,
      title: 'Navegador del agente · Antares',
      webPreferences: { backgroundThrottling: false },
    });
    host = created;
    created.on('closed', () => {
      for (const tab of tabs.values()) if (tab.parent === created) tab.parent = null;
      if (host === created) host = null;
    });
    created.setIgnoreMouseEvents(true);
    created.showInactive();
    return created;
  }

  function mount(activeTab) {
    const electron = require('electron');
    const main = require('./window-manager').getMainWindow();
    for (const tab of tabs.values()) {
      if (!tab.view || !alive(tab.view.webContents)) continue;
      if (tab.parent && !alive(tab.parent)) tab.parent = null;
      const target = docked && alive(main) && tab.id === activeTab ? main : hostWindow(electron);
      if (tab.parent && tab.parent !== target && alive(tab.parent)) tab.parent.contentView.removeChildView(tab.view);
      if (tab.parent !== target) {
        target.contentView.addChildView(tab.view);
        tab.parent = target;
      }
      if (target === main) {
        const [width, height] = main.getContentSize();
        tab.view.setBounds(clampBounds(docked, main.webContents.getZoomFactor(), { width, height }));
        tab.view.setVisible(!dockHidden);
      } else {
        tab.view.setBounds({ x: 0, y: 0, ...HOST_SIZE });
        tab.view.setVisible(true);
      }
    }
  }

  return {
    mount,
    get docked() {
      return Boolean(docked);
    },
    dock(activeTab, bounds, hidden) {
      docked = validBounds(bounds) ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : null;
      dockHidden = !!docked && hidden === true;
      mount(activeTab);
    },
    close() {
      if (alive(host)) host.destroy();
      host = null;
      docked = null;
      dockHidden = false;
    },
  };
}

module.exports = { clampBounds, createViewport };
