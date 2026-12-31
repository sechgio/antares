'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { observeTool, finishOutcome } = require('../electron/agent-turn-outcome');

test('el cierre conserva lo completado y explica los bloqueos una sola vez', () => {
  const mail = 'Acceso completo bloqueó el envío del correo porque requiere confirmación individual.';
  const slack = 'Acceso completo bloqueó la publicación en Slack porque requiere confirmación individual.';
  const turn = {
    permissionBlocks: new Map([
      ['a', mail],
      ['b', slack],
      ['c', mail],
    ]),
  };
  const answer = { stopReason: 'stop', content: [{ type: 'text', text: 'Informe generado.' }] };
  finishOutcome(turn, answer);
  finishOutcome(turn, answer);
  assert.equal(answer.outcome, 'requiere_accion');
  assert.deepEqual(
    answer.content.map((item) => item.text),
    ['Informe generado.', '\n\n' + mail + '\n' + slack],
  );
});

test('una cuenta desconectada deja la explicación y el siguiente paso en la respuesta final', () => {
  const turn = {};
  const answer = { stopReason: 'stop', content: [{ type: 'text', text: 'Listo.' }] };
  observeTool(turn, { name: 'gmail_search' }, {}, { code: 'connection_required', provider: 'google' }, true);
  finishOutcome(turn, answer);
  assert.equal(answer.outcome, 'requiere_accion');
  assert.equal(answer.content[0].text, answer.summary);
  assert.match(answer.summary, /Conecta la cuenta en Complementos/);
});

test('el resultado conserva la explicación del correo pendiente hasta enviarlo', () => {
  const turn = {};
  const answer = () => ({ stopReason: 'stop', content: [{ type: 'text', text: 'Listo.' }] });
  const draft = { draft_id: 'gmail:abc', sha256: 'hash' };
  observeTool(turn, { name: 'mail_draft' }, {}, { mail_draft: draft }, false);
  const pending = answer();
  finishOutcome(turn, pending);
  assert.equal(pending.outcome, 'requiere_accion');
  assert.match(pending.summary, /No se envió el correo/);
  assert.match(pending.content.at(-1).text, /revisa el borrador/i);
  observeTool(turn, { name: 'mail_send' }, {}, { submitted: true, draft_id: draft.draft_id }, false);
  const sent = answer();
  finishOutcome(turn, sent);
  assert.doesNotMatch(sent.summary, /No se envió/);
});

test('un borrador releído completa solo el pedido de borrador, no uno de envío', () => {
  const outcome = (requestText, sha256 = 'hash') => {
    const turn = { requestText };
    const answer = { stopReason: 'stop', content: [{ type: 'text', text: 'Guardé el borrador.' }] };
    observeTool(turn, { name: 'mail_draft' }, {}, { mail_draft: { draft_id: 'outlook:abc', sha256 } }, false);
    finishOutcome(turn, answer);
    return answer.outcome;
  };
  assert.equal(outcome('Guarda un borrador. No lo envíes.'), 'exito');
  assert.equal(outcome('Prepara un borrador'), 'exito');
  assert.equal(outcome('Draft an email without sending it'), 'exito');
  assert.equal(outcome('Prepara un borrador', null), 'requiere_accion');
  assert.equal(outcome('Envía el borrador'), 'requiere_accion');
  assert.equal(outcome('Guarda el borrador y mándalo'), 'requiere_accion');
  assert.equal(outcome('Draft and send a reply'), 'requiere_accion');
});

test('un envío incierto pide verificar el destino y no recomienda reenviar', () => {
  const turn = {};
  observeTool(turn, { name: 'mail_send' }, { draft_id: 'abc' }, { uncertain: true }, false);
  const answer = { stopReason: 'stop', content: [{ type: 'text', text: 'Hecho' }] };
  finishOutcome(turn, answer);
  finishOutcome(turn, answer);
  assert.equal(answer.outcome, 'requiere_accion');
  assert.equal(answer.content.length, 1);
  assert.match(answer.content[0].text, /Comprueba Enviados/);
});
