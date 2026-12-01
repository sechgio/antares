'use strict';

const {
  ensure,
  actorOf,
  findItem,
  ownsItem,
  versionError,
  comment,
  bump,
  clip,
  fail,
  OPEN,
  MAX_TEXT,
  MAX_SUBJECT,
  MAX_MAIL,
  MAIL_TYPES,
} = require('./agent-work-policy');

function sameMail(mail, draft) {
  return (
    mail.from_session === draft.from_session &&
    mail.to_session === draft.to_session &&
    mail.type === draft.type &&
    mail.subject === draft.subject &&
    mail.body === draft.body &&
    mail.item_id === draft.item_id &&
    mail.item_version === draft.item_version &&
    (mail.type !== 'question' || mail.status === 'pending')
  );
}

function replyToMail(doc, args, who, at) {
  const mail = doc.mail[String(args.mail_id || '')];
  if (!mail || mail.to_session !== who.sessionId || mail.type !== 'question') {
    return fail('Responde con agent_mail action=reply solo la question pendiente que te llegó en este chat.');
  }
  const answer = clip(args.body || args.answer, 'la respuesta', MAX_TEXT, true);
  if (!answer.ok) return answer;
  if (mail.status === 'answered' && mail.answer !== answer.value) return fail('La pregunta ya tiene otra respuesta.');
  if (mail.status === 'pending') {
    mail.status = 'answered';
    mail.answer = answer.value;
    mail.answered_at = at;
  }
  return {
    ok: true,
    result: {
      mail_id: mail.id,
      end_turn: true,
      message: 'Respuesta registrada. Termina el turno: el otro agente la recibe como un mensaje nuevo.',
    },
    wake: mail.answer_delivered ? null : { sessionId: mail.from_session, mail, kind: 'answer' },
  };
}

function existingMail(prior) {
  const endTurn = prior.type === 'question';
  return {
    ok: true,
    result: {
      mail_id: prior.id,
      duplicate: true,
      end_turn: endTurn,
      message: endTurn
        ? 'Esa question ya está enviada. Termina el turno. La respuesta llegará como un mensaje nuevo. No la sondees.'
        : 'Ese mensaje ya estaba registrado.',
    },
    wake:
      prior.type !== 'status' && !prior.delivered
        ? { sessionId: prior.to_session, mail: prior, kind: prior.type }
        : null,
  };
}

function itemForMail(doc, draft, who) {
  if (!draft.item_id)
    return draft.type === 'question'
      ? { ok: true, item: null }
      : fail(`${draft.type} exige item_id de un expediente abierto.`);
  const found = findItem(doc, draft.item_id, who);
  if (!found.ok) return found;
  const { item } = found;
  if (draft.type === 'handoff' && !ownsItem(item, who)) return fail('Solo el agente dueño puede ceder el expediente.');
  if (!OPEN.has(item.status)) return fail(`El expediente #${item.number} ya está ${item.status}.`);
  const stale = versionError(item, draft.item_version);
  return stale ? fail(stale) : found;
}

function applyMail(doc, args, actor, target, at = Date.now()) {
  ensure(doc);
  const who = actorOf(actor);
  const action = args && args.action;
  if (action === 'read') {
    const rows = Object.values(doc.mail)
      .filter(
        (mail) => mail.from_home === who.home || mail.to_profile === who.profileId || mail.to_session === who.sessionId,
      )
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, 20);
    return { ok: true, result: { mail: rows } };
  }
  if (action === 'reply') return replyToMail(doc, args, who, at);
  if (action !== 'send') return fail('agent_mail admite send, reply o read.');
  const type = String(args.type || '');
  if (!MAIL_TYPES.has(type)) return fail('type admite question, handoff o status.');
  if ((who.delegated || who.role === 'worker') && type === 'handoff') {
    return fail('Ceder el encargo es decisión de quien lo inició. Usa agent_mail type=status o type=question.');
  }
  if (!target || !target.sessionId) return fail('Indica el agente de destino.');
  if (target.sessionId === who.sessionId) {
    return fail('No puedes escribirte en el mismo chat. Abre otro chat de ese agente o elige un compañero.');
  }
  const subject = clip(args.subject, 'el asunto', MAX_SUBJECT, true);
  if (!subject.ok) return subject;
  const body = clip(args.body, 'el mensaje', MAX_TEXT, true);
  if (!body.ok) return body;
  const draft = {
    from_session: who.sessionId,
    to_session: target.sessionId,
    type,
    subject: subject.value,
    body: body.value,
    item_id: String(args.item_id || ''),
    item_version: args.item_id ? args.expected_version : undefined,
  };
  const prior = Object.values(doc.mail).find((mail) => sameMail(mail, draft));
  if (prior) return existingMail(prior);
  const found = itemForMail(doc, draft, who);
  if (!found.ok) return found;
  const { item } = found;
  if (Object.keys(doc.mail).length >= MAX_MAIL)
    return fail(`El correo entre agentes admite hasta ${MAX_MAIL} mensajes.`);
  doc.seq += 1;
  const mail = {
    id: `m${doc.seq}`,
    type,
    from_session: who.sessionId,
    from_name: who.name,
    from_home: who.home,
    to_profile: target.profileId,
    to_name: target.name,
    to_session: target.sessionId,
    subject: subject.value,
    body: body.value,
    item_id: item ? item.id : '',
    ...(item ? { item_version: item.version } : {}),
    status: type === 'question' ? 'pending' : 'recorded',
    answer: '',
    delivered: false,
    created_at: at,
  };
  doc.mail[mail.id] = mail;
  if (item) {
    comment(item, who.name, `${type}: ${subject.value}`, at);
    if (type === 'handoff') {
      item.owner_profile_id = target.profileId;
      item.owner_name = target.name;
      item.home = target.profileId || item.home;
      if (!item.links.includes(target.sessionId)) item.links.push(target.sessionId);
    }
    bump(item, at);
  }
  const endTurn = type === 'question';
  return {
    ok: true,
    result: {
      mail_id: mail.id,
      type,
      to_session: mail.to_session,
      end_turn: endTurn,
      woke: type !== 'status',
      message: endTurn
        ? 'Termina el turno. La respuesta llegará como un mensaje nuevo. No la sondees.'
        : type === 'status'
          ? 'Quedó anotado en el expediente. status no despierta al otro agente.'
          : 'El expediente cambió de dueño. El otro agente recibe el aviso.',
    },
    doc,
    wake: type === 'status' ? null : { sessionId: mail.to_session, mail, kind: type },
  };
}

module.exports = { applyMail };
