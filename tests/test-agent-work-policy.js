'use strict';

const assert = require('node:assert/strict');
const policy = require('../electron/agent-work-policy');

function actor(extra = {}) {
  return {
    sessionId: 'chat-a',
    home: 'profile-a',
    name: 'Ana',
    role: 'explorer',
    delegated: false,
    profileId: 'profile-a',
    ...extra,
  };
}

function item(doc) {
  const created = policy.applyItem(
    doc,
    { action: 'add', title: 'Informe', done_means: 'El PDF está en borradores' },
    actor(),
    1_700_000_000_000,
  );
  assert.equal(created.ok, true);
  return created.result.item;
}

function main() {
  const doc = policy.emptyDoc();
  const first = item(doc);
  assert.equal(first.version, 1);
  assert.equal(first.status, 'in_progress');
  assert.deepEqual(first.links, ['chat-a']);

  const stale = policy.applyItem(
    doc,
    { action: 'set', id: first.id, expected_version: 0, status: 'needs_you', ask: '¿Qué mes?' },
    actor(),
  );
  assert.equal(stale.ok, false);
  assert.match(stale.error, /versión 1/);

  const needs = policy.applyItem(
    doc,
    {
      action: 'set',
      id: first.id,
      expected_version: 1,
      status: 'needs_you',
      ask: '¿Qué mes?',
      options: ['Enero', 'Febrero'],
      recommended: 'Enero',
    },
    actor(),
  );
  assert.equal(needs.ok, true);
  assert.equal(needs.result.item.status, 'needs_you');
  assert.equal(needs.result.item.ask, '¿Qué mes?');
  assert.equal(policy.inbox(doc).needs_you[0].session_id, 'chat-a');

  const waiting = policy.applyItem(
    doc,
    { action: 'set', id: first.id, expected_version: 2, status: 'waiting' },
    actor(),
  );
  assert.match(waiting.error, /wait_event/);

  const noted = policy.applyItem(
    doc,
    {
      action: 'set',
      id: first.id,
      expected_version: 2,
      status: 'waiting',
      note: 'Espera el archivo que vigila wait_event',
    },
    actor(),
  );
  assert.equal(noted.result.item.status, 'waiting');

  const closed = policy.applyItem(
    doc,
    { action: 'done', id: first.id, expected_version: 3, note: 'Listo' },
    actor(),
    1_700_000_100_000,
  );
  assert.equal(closed.result.item.status, 'done');
  assert.match(closed.result.journal, /\| item #1 \| done \| Informe/);
  const again = policy.applyItem(doc, { action: 'comment', id: first.id, expected_version: 4, note: 'tarde' }, actor());
  assert.match(again.error, /ya está done/);
  assert.match(policy.applyItem(doc, { action: 'journal' }, actor()).result.journal[0], /Informe/);

  const handoffDoc = policy.emptyDoc();
  const open = item(handoffDoc);
  const target = { profileId: 'profile-b', name: 'Beto', sessionId: 'chat-b' };
  const question = policy.applyMail(
    handoffDoc,
    {
      action: 'send',
      type: 'question',
      to: 'Beto',
      subject: 'Duda',
      body: '¿Cierro enero?',
      item_id: open.id,
      expected_version: 1,
    },
    actor(),
    target,
  );
  assert.equal(question.result.end_turn, true);
  assert.equal(question.wake.kind, 'question');
  const duplicate = policy.applyMail(
    handoffDoc,
    {
      action: 'send',
      type: 'question',
      subject: 'Duda',
      body: '¿Cierro enero?',
      item_id: open.id,
      expected_version: 1,
    },
    actor(),
    target,
  );
  assert.equal(duplicate.result.duplicate, true);
  assert.equal(duplicate.result.mail_id, question.result.mail_id);

  const status = policy.applyMail(
    handoffDoc,
    {
      action: 'send',
      type: 'status',
      subject: 'Avance',
      body: 'Falta el anexo',
      item_id: open.id,
      expected_version: 2,
    },
    actor(),
    target,
  );
  assert.equal(status.wake, null);
  assert.match(status.result.message, /no despierta/);
  const noItem = policy.applyMail(
    handoffDoc,
    { action: 'send', type: 'status', subject: 'Avance', body: 'Nada' },
    actor(),
    target,
  );
  assert.match(noItem.error, /exige item_id/);

  const self = policy.applyMail(
    handoffDoc,
    { action: 'send', type: 'question', subject: 'Yo', body: 'Hola' },
    actor(),
    { profileId: 'profile-a', name: 'Ana', sessionId: 'chat-a' },
  );
  assert.match(self.error, /mismo chat/);

  const worker = policy.applyMail(
    handoffDoc,
    { action: 'send', type: 'handoff', subject: 'Toma', body: 'Sigue tú', item_id: open.id },
    actor({ role: 'worker' }),
    target,
  );
  assert.match(worker.error, /quien lo inició/);
  const delegated = policy.applyMail(
    handoffDoc,
    { action: 'send', type: 'handoff', subject: 'Toma', body: 'Sigue tú', item_id: open.id },
    actor({ delegated: true, sessionId: 'delegate-1' }),
    target,
  );
  assert.match(delegated.error, /quien lo inició/);
  const handoff = { action: 'send', type: 'handoff', subject: 'Toma', body: 'Sigue tú', item_id: open.id };
  const staleMail = policy.applyMail(handoffDoc, { ...handoff, expected_version: 2 }, actor(), target);
  assert.match(staleMail.error, /versión 3/);
  assert.equal(handoffDoc.items[open.id].owner_profile_id, 'profile-a');
  const handed = policy.applyMail(handoffDoc, { ...handoff, expected_version: 3 }, actor(), target);
  assert.equal(handed.ok, true);
  assert.equal(handoffDoc.items[open.id].owner_profile_id, 'profile-b');
  assert.equal(handoffDoc.items[open.id].home, 'profile-b');
  const retried = policy.applyMail(handoffDoc, { ...handoff, expected_version: 3 }, actor(), target);
  assert.equal(retried.result.mail_id, handed.result.mail_id);
  assert.equal(retried.wake.kind, 'handoff');
  assert.equal(handoffDoc.items[open.id].version, 4);
  const oldOwner = policy.applyItem(handoffDoc, { action: 'done', id: open.id, expected_version: 4 }, actor());
  assert.match(oldOwner.error, /dueño/);

  const reply = policy.applyMail(
    handoffDoc,
    { action: 'reply', mail_id: question.result.mail_id, body: 'Sí, ciérralo' },
    actor({ sessionId: 'chat-b', home: 'profile-b', name: 'Beto', profileId: 'profile-b' }),
    null,
  );
  assert.equal(reply.result.end_turn, true);
  assert.equal(reply.wake.sessionId, 'chat-a');
  assert.equal(handoffDoc.mail[question.result.mail_id].status, 'answered');
  const retriedReply = policy.applyMail(
    handoffDoc,
    { action: 'reply', mail_id: question.result.mail_id, body: 'Sí, ciérralo' },
    actor({ sessionId: 'chat-b', home: 'profile-b', name: 'Beto', profileId: 'profile-b' }),
    null,
  );
  assert.equal(retriedReply.wake.kind, 'answer');

  const suggestions = policy.emptyDoc();
  for (let index = 0; index < 5; index += 1) {
    const suggested = policy.applySuggestion(
      suggestions,
      { action: 'suggest', title: `Idea ${index}`, why: 'Ahorra un paso', ask: '¿Lo hago?' },
      actor(),
      Date.parse('2026-11-30T12:00:00'),
    );
    assert.equal(suggested.ok, true, suggested.error);
  }
  const sixth = policy.applySuggestion(
    suggestions,
    { action: 'suggest', title: 'De más', why: 'Otra', ask: '¿Sí?' },
    actor(),
    Date.parse('2026-11-30T18:00:00'),
  );
  assert.match(sixth.error, /5 propuestas/);
  assert.equal(policy.inbox(suggestions).suggestions.length, 5);
  const dismissed = policy.dismissSuggestion(suggestions, suggestions.suggestions[0].id);
  assert.equal(dismissed.ok, true);
  assert.equal(policy.inbox(suggestions).suggestions.length, 4);
  assert.deepEqual(policy.inbox(undefined), { needs_you: [], suggestions: [] }, 'un expediente sin crear da bandeja vacía');

  const report = policy.applyReport(null, { outcome: 'succeeded', summary: 'El total no cuadra' });
  assert.equal(report.report.outcome, 'succeeded');
  const same = policy.applyReport(report.report, { outcome: 'succeeded', summary: 'Otra vez' });
  assert.equal(same.result.duplicate, true);
  const conflict = policy.applyReport(report.report, { outcome: 'failed', summary: 'No pude' });
  assert.match(conflict.error, /succeeded/);
  assert.match(policy.guide().result.protocol, /no ceden el encargo/);
  console.log('policy ok');
}

main();
