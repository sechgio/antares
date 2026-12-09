'use strict';

const path = require('node:path');
const { createHash } = require('node:crypto');
const preview = require('./agent-preview');
const {
  browserError,
  assertAgentTarget,
  isPublicResolution,
  localTarget,
  normalizeUrl,
} = require('./agent-browser-url');
const {
  PARTITION,
  agentPartition,
  startDownload,
  alive,
  profileKeyFor,
  profileCleanup,
} = require('./agent-browser-partitions');
const {
  SECRET_FIELD_JS,
  delay,
  load,
  snapshot,
  findElements,
  refId,
  pageText,
  observeAfter,
  settle,
} = require('./agent-browser-page');
const {
  pageReported,
  screenshot,
  diagnosticMark,
  consoleResult,
  networkResult,
} = require('./agent-browser-diagnostics');
const {
  AGENT_TAB,
  tabs,
  userControlError,
  userBusyError,
  busyRemaining,
  controlIsHeld,
  acquireAgent,
  agentSurface,
  bindAgentSurface,
  tabContents,
  state,
  setUserControl,
  waitForHandover,
  agentTab,
  current,
  approvalContext,
  assertInteraction,
  reloadPreview,
  hasExternalEngine,
  agentEngine,
  showAgentSurface,
} = require('./agent-browser-tabs');
const {
  SECRET_FIELD_ERROR,
  locate,
  send,
  clickAt,
  dragTo,
  pressCombo,
  selectAllScript,
  waitFor,
  scrollPage,
  selectOptions,
  setChecked,
  fillFields,
  uploadFile,
} = require('./agent-browser-actions');

const USER_WAIT_MAX_MS = 10_000;
const READ_TOOLS = new Set([
  'web_read',
  'web_find',
  'web_screenshot',
  'web_text',
  'web_console',
  'web_network',
  'web_wait',
]);
const NAVIGATION_TOOLS = new Set(['web_open', 'web_back', 'web_forward', 'web_reload']);

async function waitForHumanIdle(name, tab, signal) {
  if (controlIsHeld(tab)) throw userControlError();
  if (READ_TOOLS.has(name)) return;
  if (!NAVIGATION_TOOLS.has(name)) {
    const remaining = busyRemaining(tab);
    if (remaining > 0) throw userBusyError(remaining);
    return;
  }
  const deadline = Date.now() + USER_WAIT_MAX_MS;
  let remaining = busyRemaining(tab);
  while (remaining > 0) {
    if (controlIsHeld(tab)) throw userControlError();
    if (Date.now() + remaining > deadline) throw userBusyError(remaining);
    await delay(Math.min(remaining, 200), signal);
    remaining = busyRemaining(tab);
  }
  if (controlIsHeld(tab)) throw userControlError();
}

async function previewFile(file, resolvePath) {
  if (!resolvePath) throw new Error('La vista previa de archivos locales requiere una conversación');
  const status = await resolvePath(file);
  if (!status || !status.exists || status.type !== 'file') {
    throw new Error(`No existe el archivo ${file}; créalo con fs_write antes de abrirlo en vista previa`);
  }
  const folder = await resolvePath(path.dirname(status.path));
  if (!folder || folder.type !== 'folder')
    throw new Error('La carpeta del archivo no está autorizada; adjúntala en el mensaje');
  return status.path;
}

function handoverDestination(contents) {
  const url = contents.getURL();
  const policy = require('./agent-browser-policy');
  const host = policy.hostOf(url);
  if (!host || policy.isBlocked(host)) {
    throw browserError('La política del navegador no autoriza este destino', 'HANDOVER_BLOCKED');
  }
  return createHash('sha256').update(url).digest('hex');
}

async function resumeHandover(tab, contents, signal) {
  const destination = handoverDestination(contents);
  const assertDestination = () => {
    if (tabContents(tab) !== contents || !alive(contents) || handoverDestination(contents) !== destination) {
      throw browserError(
        'El destino cambió durante el paso manual. El paso quedó sin verificar. Comprueba el destino y solicita una nueva aprobación para cualquier acción pendiente.',
        'PAGE_CHANGED',
      );
    }
  };
  return waitForHandover(tab, contents, signal, async () => {
    assertDestination();
    await settle(contents, signal);
    const page = await snapshot(contents, 0, undefined, true);
    signal.throwIfAborted();
    assertDestination();
    return {
      handed_over: true,
      resumed: true,
      page,
      instruction: 'Comprueba si el usuario ya completó el paso en esta página. Si quedó sin confirmar, infórmalo antes de repetir cualquier acción.',
    };
  });
}

function handover(tab, sessionId, profileKey, signal) {
  if (sessionId && signal) {
    if (tab?.handover) throw userControlError();
    if (tab?.sessionId !== sessionId) {
      throw browserError('Abre primero el sitio autorizado en la pestaña de esta conversación', 'HANDOVER_LOST');
    }
    return resumeHandover(tab, current(tab.id, sessionId, profileKey), signal);
  }
  if (profileKey) current(AGENT_TAB, sessionId, profileKey);
  if (tab && sessionId) tab.sessionId ||= sessionId;
  setUserControl(true, tab?.id || AGENT_TAB);
  return { handed_over: true, ...state() };
}

async function openWeb(params, { file, resolvePath, sessionId, profileKey, browserMode, browserLabel, signal }) {
  const engine = agentEngine();
  const target = file !== null ? await previewFile(file, resolvePath) : normalizeUrl(params.url);
  if (file === null && !(await isPublicResolution(target))) {
    throw new Error('El navegador de Agent no accede a direcciones locales ni de la red privada');
  }
  const cleanup = profileCleanup.get(profileKey);
  if (cleanup) await cleanup;
  await waitForHumanIdle('web_open', agentSurface(sessionId), signal);
  signal?.throwIfAborted();
  if (engine !== agentEngine()) {
    throw browserError('El navegador del agente cambió mientras se abría; vuelve a intentarlo', 'ENGINE_CHANGED',
      { recoverable: true });
  }
  if (engine) acquireAgent(sessionId, false);
  const partition = !engine && sessionId ? agentPartition(sessionId, params.mode, browserMode, profileKey) : null;
  const tab = bindAgentSurface(sessionId, profileKey, browserLabel, partition);
  return loadSurface(tab, target, file !== null, signal);
}

async function loadSurface(tab, target, local, signal) {
  await agentTab(tab.id);
  const contents = tabContents(tab);
  const scope = tab.sessionId ?? null;
  const source = local ? (await preview.open(target, { scope, onReload: () => reloadPreview(scope) })).url : target;
  signal?.throwIfAborted();
  if (!alive(contents) || tabContents(tab) !== contents)
    throw browserError('La página se cerró antes de abrir el sitio', 'PAGE_CHANGED');
  if (controlIsHeld(tab)) throw userControlError();
  showAgentSurface(tab);
  await load(contents, source, signal);
  return snapshot(contents);
}

async function run(
  name,
  params = {},
  { dir, drafts, approvedContext, sessionId, resolvePath, profileId, browserMode, browserLabel, signal } = {},
) {
  signal?.throwIfAborted();
  const file = name === 'web_open' ? localTarget(params.url) : null;
  if (name === 'web_open' && file === null) {
    assertAgentTarget(params.url);
    const policy = require('./agent-browser-policy');
    if (policy.isBlocked(policy.hostOf(normalizeUrl(params.url)))) {
      throw new Error('Dominio bloqueado por la política del navegador del agente');
    }
  }
  if (name === 'web_open' && file !== null && hasExternalEngine()) {
    throw browserError(
      'La vista previa de archivos locales se muestra en el navegador integrado: elige «Integrado» en el menú del navegador del agente y vuelve a pedirla',
      'PREVIEW_EXTERNAL',
      { recoverable: true },
    );
  }
  const design = require('./agent-design-tools');
  if (name === 'web_open' && file !== null && sessionId && (await design.projectOf(sessionId))) {
    throw browserError(design.WEB_OPEN_REFUSAL, 'DESIGN_CANVAS', { recoverable: true });
  }
  const profileKey = profileKeyFor(profileId);
  if (name === 'web_open') return openWeb(params, { file, resolvePath, sessionId, profileKey, browserMode, browserLabel, signal });
  if (hasExternalEngine()) acquireAgent(sessionId, name !== 'web_download');
  const tab = agentSurface(sessionId);
  if (name === 'web_handover') return handover(tab, sessionId, profileKey, signal);
  await waitForHumanIdle(name, tab, signal);
  signal?.throwIfAborted();
  if (name === 'web_download') {
    return startDownload(
      params.url,
      drafts,
      sessionId && (!hasExternalEngine() || profileKey)
        ? agentPartition(sessionId, undefined, browserMode, profileKey)
        : PARTITION,
      sessionId,
      signal,
      profileKey,
      tabs,
    );
  }
  const contents = current(tab?.id, sessionId, profileKey);
  if (tab && sessionId) tab.sessionId ||= sessionId;
  if (name === 'web_read') return snapshot(contents, params.offset);
  if (name === 'web_screenshot') return screenshot(contents, dir, params.full_page === true);
  if (name === 'web_back') {
    if (!contents.navigationHistory.canGoBack()) throw new Error('No hay una página anterior');
    return observeAfter(contents, signal, () => contents.navigationHistory.goBack());
  }
  if (name === 'web_forward') {
    if (!contents.navigationHistory.canGoForward()) throw new Error('No hay una página siguiente');
    return observeAfter(contents, signal, () => contents.navigationHistory.goForward());
  }
  if (name === 'web_reload') {
    return observeAfter(contents, signal, () => contents.reload());
  }
  if (name === 'web_text') return pageText(contents, params.offset);
  if (name === 'web_console') return consoleResult(contents);
  if (name === 'web_network') return networkResult(contents);
  if (name === 'web_wait') return waitFor(contents, params, signal);
  if (name === 'web_scroll') return scrollPage(contents, params, signal);
  if (name === 'web_find') return findElements(contents, params);
  const mark = diagnosticMark(contents);
  const input = { tab, contents, expected: approvedContext || (await approvalContext(contents)), sent: false, signal };
  await assertInteraction(input);
  if (name === 'web_hover') {
    const point = await locate(contents, params.ref);
    await send(input, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(point.x),
      y: Math.round(point.y),
    });
    return { hovered: String(params.ref), page: await observeAfter(contents, signal) };
  }
  if (name === 'web_click') {
    await clickAt(input, await locate(contents, params.ref), params.double === true ? 2 : 1);
    return {
      clicked: String(params.ref),
      ...(params.double === true ? { double: true } : {}),
      page: await observeAfter(contents, signal),
      ...pageReported(mark),
    };
  }
  if (name === 'web_drag')
    return { ...(await dragTo(input, params)), page: await observeAfter(contents, signal), ...pageReported(mark) };
  if (name === 'web_select') return { ...(await selectOptions(input, params)), ...pageReported(mark) };
  if (name === 'web_check') return { ...(await setChecked(input, params)), ...pageReported(mark) };
  if (name === 'web_fill') return { ...(await fillFields(input, params)), ...pageReported(mark) };
  if (name === 'web_type') {
    const text = String(params.text ?? '');
    if (text.length > 5000) throw new Error('El texto excede 5000 caracteres');
    const target = await locate(contents, params.ref);
    if (target.secret) throw browserError(SECRET_FIELD_ERROR, 'SECRET_FIELD');
    await clickAt(input, target);
    if (params.clear === true) {
      await assertInteraction(input);
      await contents.executeJavaScript(selectAllScript(refId(params.ref)), true);
    }
    await send(input, 'Input.insertText', { text });
    if (params.submit === true) await pressCombo(input, 'enter');
    return { typed: text.length, page: await observeAfter(contents, signal), ...pageReported(mark) };
  }
  if (name === 'web_key') {
    const keys = String(params.keys || '').trim();
    if (!keys) throw new Error('Indica las teclas');
    const writes = keys.split(/\s+/).some((combo) => {
      const parts = combo.split('+').filter(Boolean);
      const last = parts[parts.length - 1] || '';
      return (
        (last.length === 1 || last.toLowerCase() === 'space') &&
        !parts.slice(0, -1).some((part) => ['ctrl', 'control', 'alt', 'meta', 'cmd'].includes(part.toLowerCase()))
      );
    });
    if (
      writes &&
      (await contents.executeJavaScript(
        `(() => { const el = document.activeElement; return !!el && (${SECRET_FIELD_JS})(el); })()`,
        true,
      ))
    ) {
      throw browserError(SECRET_FIELD_ERROR, 'SECRET_FIELD');
    }
    for (const combo of keys.split(/\s+/)) {
      await pressCombo(input, combo);
      await delay(80);
    }
    return { pressed: keys, page: await observeAfter(contents, signal), ...pageReported(mark) };
  }
  if (name === 'web_upload')
    return { ...(await uploadFile(input, params.ref, String(params.path || '').trim())), ...pageReported(mark) };
  throw new Error(`Herramienta nativa no disponible: ${name}`);
}

module.exports = {
  run,
};
