'use strict';

const crypto = require('crypto');
const {
  startCallbackServer,
  generateCodeVerifier,
  generateCodeChallenge,
} = require('./autoimg-oauth-flow');
const { browserOAuthCallbackHandlers, wireOAuthCallbackServer } = require('./cloud-connector-common');

function createPendingFlow() {
  let callbackFlow = null;
  const slots = { redirectUri: null, codeVerifier: null, state: null };

  function cancel() {
    callbackFlow?.stop?.();
    callbackFlow = null;
    slots.redirectUri = null;
    slots.codeVerifier = null;
    slots.state = null;
  }

  function start() {
    const flow = { stop: null };
    callbackFlow = flow;
    return {
      isCurrent: () => callbackFlow === flow,
      setStop: (stop) => {
        flow.stop = stop;
      },
    };
  }

  return { slots, cancel, start };
}

function wireBrowserCallbackServer({
  port,
  expectedState,
  callbackPath,
  label,
  connect,
  onComplete,
  onError,
  cancel,
  isCurrent,
  setStop,
}) {
  wireOAuthCallbackServer(
    startCallbackServer(port, {
      expectedState,
      ...(callbackPath ? { callbackPath } : {}),
      ...browserOAuthCallbackHandlers({ label, connect, onComplete, onError, cancel }),
    }),
    { isCurrent, setStop, onError, cancel },
  );
}

function httpsAuthorizationUrl(value) {
  const url = URL.parse(value);
  if (url?.protocol !== 'https:') throw new Error('La URL de autorización OAuth debe usar HTTPS');
  return url.href;
}

async function beginBrowserOAuthFlow(pending, { resolveTarget, buildAuthUrl, connect, label, onComplete, onError }) {
  pending.cancel();

  const target = await resolveTarget();
  const codeVerifier = generateCodeVerifier();
  const codeChallenge = generateCodeChallenge(codeVerifier);
  const oauthState = crypto.randomBytes(24).toString('base64url');
  const url = httpsAuthorizationUrl(buildAuthUrl(target.redirectUri, codeChallenge, oauthState));
  pending.slots.redirectUri = target.redirectUri;
  pending.slots.codeVerifier = codeVerifier;
  pending.slots.state = oauthState;

  const guard = pending.start();
  wireBrowserCallbackServer({
    port: target.port,
    expectedState: oauthState,
    callbackPath: target.callbackPath,
    label,
    connect: (code) => connect(code, target),
    onComplete,
    onError,
    cancel: pending.cancel,
    isCurrent: guard.isCurrent,
    setStop: guard.setStop,
  });

  return { url, redirect_uri: target.redirectUri };
}

function authorizationUrl(endpoint, { clientId, redirectUri, state, scopes = [], extra = {}, challenge, resource }) {
  const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', state });
  if (scopes.length) params.set('scope', scopes.join(' '));
  for (const [k, v] of Object.entries(extra)) params.set(k, String(v));
  if (challenge) {
    params.set('code_challenge', challenge);
    params.set('code_challenge_method', 'S256');
  }
  if (resource) params.set('resource', resource);
  return httpsAuthorizationUrl(`${endpoint}?${params.toString()}`);
}

module.exports = {
  authorizationUrl,
  createPendingFlow,
  beginBrowserOAuthFlow,
  wireBrowserCallbackServer,
};
