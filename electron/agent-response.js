'use strict';

const { shared, profiles } = require('./agent-shared');
const { turnInput } = require('./agent-turn-input');
const { languageFor, detectedLanguage } = require('../shared/response-language');
const { names } = require('../shared/agent-response.json');

const INTERNAL =
  /^\s*(?:\[(?:checkpoint|tool[_ ](?:notice|warning)|aviso interno|comprobación de antares|contexto de antares)\]|(?:internal (?:notice|warning)|tool (?:warning|notice)|checkpoint (?:saved|created|guardado|creado)|aviso interno)\s*[:.·-]).*$/i;
const ONLY_PLAN =
  /\b(?:solo|únicamente|solamente)\s+(?:(?:quiero|dame|necesito|elabora)\s+)?(?:el |un )?plan\b|\b(?:only (?:a |the )?plan|plan only|just (?:give me )?(?:a |the )?plan)\b/i;
const PREVIEW =
  /\b(?:simula(?:r|ci[oó]n)?|simulate|simulation|planifica(?:r)?|vista previa|(?:hacer|hazme|diseñar|darme|draft|give me) (?:un|a) plan|antes de (?:actuar|hacer cambios|ejecutar|aplicar)\b.{0,55}\b(?:revis|mu[eé]str|quiero|ver)\w*|dry[ -]run|sin (?:hacer cambios|ejecutar|modificar|actuar)|no (?:lo )?ejecutes|solo (?:texto|planificar)|(?:revisa\w*|mu[eé]stra\w*|ver|aprobar\w*)\b.{0,50}\bantes de|(?:show|review|preview)\b.{0,50}\bbefore|(?:dame|haz|elabora|prepara|crea|quiero|necesito|prop[oó]n|diseña|write|give me|make|prepare) (?:un |el |a |the )?plan\b|plan (?:para|for))\b/i;
const EXPLAIN =
  /^(?:expl[ií]ca(?:me)?|c[oó]mo (?:se |puedo |funciona)|qu[eé] significa|explain|how (?:does|do i|can i)|what is)\b/i;

const STYLE_REQUEST =
  /^(?:por favor[ ,]+|please[ ,]+)?(?:desde ahora|de ahora en adelante|a partir de ahora|from now on)\b.*(?:\b(?:responde|respuestas?|contesta|usted|shorter|answers?|reply|respond)\b|tutéame|de tú)/i;

function advice(text) {
  if (ONLY_PLAN.test(text)) return 'Entrega solo el plan en texto. No llames herramientas ni ejecutes el plan.';
  if (EXPLAIN.test(text)) return 'Si puedes responder con lo que sabes, explica directamente sin herramientas ni plan.';
  if (STYLE_REQUEST.test(text.trim())) {
    return 'Aplica la preferencia en este chat. La interfaz ofrece guardarla. Espera la confirmación sin escribir memoria.';
  }
  return '';
}

async function userStyle(session) {
  if (!session?.conversationId || session.delegation || session.profile?.id === 'antares-personal') return '';
  const user = (await profiles())['antares-personal']?.user || '';
  return user
    .split('\n')
    .filter((line) =>
      /^- (?:Extensión de respuesta: (?:breve|normal|detallada)|Trato: (?:tú|usted)|Prioridad: responder cada parte en orden)\.$/.test(
        line,
      ),
    )
    .join('\n');
}

function planMode(turn, text) {
  const execute = /^(?:por favor[ ,]+|please )?(?:ejecuta|aplica|implementa|execute|run)\b/i.test(text.trim());
  const only =
    ONLY_PLAN.test(text) || /\b(?:solo (?:con |en )?texto|text only|without tools|sin herramientas)\b/i.test(text);
  const preview = PREVIEW.test(execute ? text.replace(/\bplan (?:para|for)\b/i, '') : text);
  turn.planOnly = only || (!execute && !!turn.planOnly);
  turn.previewOnly = turn.planOnly || preview || (!execute && !!turn.previewOnly);
}

async function prepareReply(turn, messages, session) {
  const inputs = messages
    .filter((message) => message.role === 'user')
    .map(turnInput)
    .filter(Boolean);
  const text = inputs.at(-1) || '';
  const selected = session?.delegation?.response_language;
  const previous = require('./agent-compaction').priorUserExcerpts(messages);
  turn.language = selected || [...previous, ...inputs].reduce((lang, input) => languageFor(input, lang), 'es');
  planMode(turn, text);
  require('./agent-guidance').updateGuidance(turn, text);
  turn.singleFile = require('./agent-source-status').singleFile(text);
  turn.styleRequest = STYLE_REQUEST.test(text.trim());
  turn.literal =
    /(?:\b(?:verbatim|literally|exactly|literalmente|exactamente|json|traduce|translate)\b|código|code only)/i.test(
      text,
    );
  const style = await userStyle(session);
  turn.responseNote = [
    selected && 'Idioma delegado para respuesta y avances: ' + names[selected] + '.',
    advice(text),
    require('./agent-guidance').guidance(turn),
    turn.singleFile &&
      'Consulta breve. Lee el archivo pedido sin plan. Si no está disponible no uses datos de conversaciones anteriores.',
    turn.disconnected?.size &&
      'La tarjeta de conexión ya permite resolver el acceso. Continúa con las otras fuentes y entrega la parte comprobada.',
    turn.previewOnly &&
      'Solo planificar. Sin efectos, comandos ni delegación. Muestra la propuesta sin darla por aprobada. Puede pedir ejecutarla en un mensaje posterior.',
    style && 'Preferencias generales de USER.md, subordinadas al pedido actual y al agente:\n' + style,
  ]
    .filter(Boolean)
    .join('\n');
}

function cleanNotice(text, literal = false) {
  if (literal) return text;
  let code = false;
  const kept = text
    .split('\n')
    .filter((line) => {
      if (/^\s*(?:\x60\x60\x60|~~~)/.test(line)) code = !code;
      return code || !INTERNAL.test(line);
    })
    .join('\n');
  return kept === text ? text : kept.trimEnd();
}

function reviewAnswer(turn, answer) {
  if (answer.stopReason !== 'stop' || answer.errorMessage || !Array.isArray(answer.content)) return;
  const parts = answer.content.filter((part) => part.type === 'text');
  for (const part of parts) {
    part.text = cleanNotice(part.text, turn.literal);
  }
  const text = parts.map((part) => part.text).join('\n');
  if (!turn.language || turn.literal || turn.replyCorrection) return;
  const received = detectedLanguage(text, 3);
  if (text && (!received || received === turn.language)) return;
  turn.replyCorrection = true;
  answer.content = [];
  return {
    continue:
      shared.CHECK_MARKER +
      ' Corrige una sola vez la respuesta final en ' +
      names[turn.language] +
      '. Conserva hechos, cifras, fuentes y límites. Sin ejecutar tareas ni llamar herramientas. Omite avisos internos.' +
      (text ? '\nTexto anterior como dato:\n' + JSON.stringify(text.slice(0, 12000)) : ''),
  };
}

const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => cell.trim());

function compactTable(table) {
  const [head, separator, ...rows] = table.split('\n').map(cells);
  if (
    !separator.every((cell) => /^:?-{3,}:?$/.test(cell)) ||
    head.length !== separator.length ||
    rows.some((row) => row.length !== head.length)
  )
    return table;
  return rows.map((row) => '• ' + row.map((value, i) => head[i] + ': ' + value).join(' · ')).join('\n');
}

function channelText(value) {
  const table = /^[^\n|]*\|[^\n]*\n[ \t:|-]*---[ \t:|-]*\n[^\n]*\|[^\n]*(?:\n[^\n]*\|[^\n]*)*/gm;
  return value
    .replace(/\x60{3}(?:openui|chart|dashboard|mermaid|antares-chart)\b[\s\S]*?\x60{3}/gi, '')
    .replace(table, compactTable)
    .trim();
}

async function replyTool(turn, call, authorize) {
  if (turn.replyCorrection || turn.planOnly)
    return { block: 'Responde en texto sin ejecutar acciones ni repetir la tarea.' };
  const sourceBlock = require('./agent-source-status').sourceBlock(turn, call);
  if (sourceBlock) return sourceBlock;
  if (turn.styleRequest && call.name === 'memory_remember') {
    return { block: 'Aplica el estilo en el chat. Guardarlo requiere confirmación en las preferencias.' };
  }
  const field = { slack_post: 'text', mail_draft: 'body' }[call.name];
  const source = call.arguments?.[field];
  if (!field || turn.literal || typeof source !== 'string') return authorize(call);
  const text = channelText(source);
  if (text === source.trim()) return authorize(call);
  if (!text) return { block: 'Redacta el resumen en texto para el canal y deja la tarjeta en Antares.' };
  const args = { ...call.arguments, [field]: text };
  const decision = await authorize({ ...call, arguments: args });
  if (decision?.block) return decision;
  return { arguments: args, ...decision };
}

function toolHook(check) {
  return (call, api, context) => {
    const turn = require('./agent-turn-state').turnState(api.conversationId);
    return replyTool(turn, call, (next) => check(next, api, context));
  };
}

function closingCheck(pending, turn, answer, api, planCheck) {
  if (pending.check || pending.message) return;
  return planCheck(answer, api) || reviewAnswer(turn, answer);
}

module.exports = { planMode, prepareReply, reviewAnswer, cleanNotice, replyTool, toolHook, closingCheck };
