'use strict';

const {
  redactUrlSecrets,
  isPrivateHostname,
  isAllowedWebUrl,
  isPublicResolution,
  normalizeUrl,
  siteUserAgent,
} = require('./agent-browser-url');
const { PARTITION, EPHEMERAL_PREFIX, MAX_EPHEMERAL_SESSIONS, downloadContext } = require('./agent-browser-partitions');
const {
  USER_CONTROL_ERROR,
  USER_BUSY_ERROR,
  AGENT_TAB,
  USER_TAB,
  release,
  closeConversationSurface,
  handoverPending,
  state,
  clampBounds,
  dock,
  setUserControl,
  allowAgent,
  resetUserActivity,
  activateTab,
  engines,
  setEngine,
  sessionOpenContext,
  newTab,
  closeTab,
  navigate,
  openHtml,
  openPage,
  openDocument,
  approvalContext,
  clearProfileStorage,
  capture,
  inspect,
  close,
} = require('./agent-browser-tabs');
const { TOOLS } = require('./agent-browser-tool-specs');
const { run } = require('./agent-browser-tools');

async function browserAction(params, browser = module.exports) {
  const action = String(params?.action || 'state');
  if (action === 'state') return browser.state();
  if (action === 'bounds') return browser.dock(params.bounds || null, params.hidden === true);
  if (action === 'tab') return browser.activateTab(params.tab);
  if (action === 'new') return browser.newTab();
  if (action === 'close') return browser.closeTab(params.tab);
  if (action === 'control') return browser.setUserControl(params.user === true, params.tab);
  if (action === 'allow') return browser.allowAgent(params.tab);
  if (action === 'capture') return browser.capture(params.tab);
  if (action === 'inspect') return browser.inspect(params.x, params.y, params.tab);
  if (action === 'engines') return browser.engines();
  if (action === 'engine') return browser.setEngine(params.engine);
  if (['open', 'back', 'forward', 'reload'].includes(action)) return browser.navigate(action, params.url, params.tab);
  throw require('./agent-shared').validation(`Acción del navegador no válida: ${action}`);
}

module.exports = {
  browserAction,
  engines,
  setEngine,
  sessionOpenContext,
  TOOLS,
  PARTITION,
  EPHEMERAL_PREFIX,
  MAX_EPHEMERAL_SESSIONS,
  USER_CONTROL_ERROR,
  USER_BUSY_ERROR,
  AGENT_TAB,
  USER_TAB,
  run,
  close,
  release,
  closeConversationSurface,
  handoverPending,
  normalizeUrl,
  redactUrlSecrets,
  isPrivateHostname,
  isAllowedWebUrl,
  isPublicResolution,
  state,
  dock,
  capture,
  inspect,
  navigate,
  openHtml,
  openPage,
  openDocument,
  setUserControl,
  allowAgent,
  resetUserActivity,
  activateTab,
  newTab,
  closeTab,
  clampBounds,
  siteUserAgent,
  approvalContext,
  clearProfileStorage,
  downloadContext,
};
