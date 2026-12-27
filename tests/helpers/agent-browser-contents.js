'use strict';

const { EventEmitter } = require('node:events');

function fakeContents(url = '') {
  const contents = Object.assign(new EventEmitter(), {
    url,
    title: '',
    destroyed: false,
    loads: [],
    isDestroyed() {
      return contents.destroyed;
    },
    getURL() {
      return contents.url;
    },
    getTitle() {
      return contents.title;
    },
    isLoading() {
      return false;
    },
    getZoomFactor() {
      return 1;
    },
    setZoomFactor() {},
    navigationHistory: { canGoBack: () => false, canGoForward: () => false, goBack() {}, goForward() {} },
    setWindowOpenHandler() {},
    loadURL: async (next) => {
      contents.loads.push(next);
      contents.url = next;
      contents.title = next;
    },
    reload() {},
    executeJavaScript: async () => ({
      url: contents.url,
      title: contents.title,
      text: 'Hola',
      elements: [],
      time_origin: 1,
    }),
    executeJavaScriptInIsolatedWorld: async (world) =>
      world === 1003 ? contents.executeJavaScript() : { url: contents.url, time_origin: 1 },
    debugger: Object.assign(new EventEmitter(), {
      isAttached: () => false,
      attach: () => {},
      sendCommand: async () => ({}),
    }),
    close() {
      if (!contents.destroyed) {
        contents.destroyed = true;
        contents.emit('destroyed');
      }
    },
  });
  return contents;
}

module.exports = { fakeContents };
