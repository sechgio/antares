'use strict';

const MONTHS = 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre'.split(' ');
const MONTH = new RegExp('\\ben (' + MONTHS.join('|') + ')(?: (?:de )?(\\d{4}))?\\b', 'i');

function temporalQuery(input) {
  const now = new Date(Date.now());
  const day = (offset) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getTime();
  const week = (now.getDay() + 6) % 7;
  const month = input.match(MONTH);
  const yesterday = /\bayer\b/i;
  const previous = /\b(?:la )?semana pasada\b/i;
  const latest = /(?<!\p{L})(?:la )?[úu]ltima vez\b/iu;
  let start = 1;
  let end = Infinity;
  let text = input;
  if (yesterday.test(input)) {
    start = day(-1);
    end = day(0);
    text = text.replace(yesterday, '');
  } else if (previous.test(input)) {
    start = day(-week - 7);
    end = day(-week);
    text = text.replace(previous, '');
  } else if (month) {
    const m = MONTHS.indexOf(month[1].toLowerCase());
    const year = Number(month[2]) || now.getFullYear() - Number(m > now.getMonth());
    start = new Date(year, m, 1).getTime();
    end = new Date(year, m + 1, 1).getTime();
    text = text.replace(MONTH, '');
  } else if (!latest.test(input)) return null;
  text = text
    .replace(latest, '')
    .replace(/[¿?¡!]/g, '')
    .replace(/\b(?:qu[eé]|fue|hicimos|pas[oó]|la|el|de)(?!\p{L})/giu, ' ')
    .trim();
  return { text, start, end, latest: latest.test(input), includes: (ts) => ts >= start && ts < end };
}

const WORK_CODE = /\b(?:(?:OT|NIS)[ #:_-]*\d[\w-]*|[A-Z]{2,10}[-_]\d[\w-]*|\d{5,})\b/i;
const RESUME =
  /\b(?:retom(?:a|emos)|reanuda|contin(?:[uú]a|uemos)|sig(?:ue|amos)|vuelve|volvamos|regresa|avanza|reabre|qued[oó]|dejamos|pendiente|anterior)(?!\p{L})/iu;
const TASK = /\b(?:proyecto|trabajo|encargo|informe|obra|expediente|pedido|tarea)\s+(?:de\s+)?/i;

function priorWork(input) {
  const code = input.match(WORK_CODE)?.[0];
  const reviewing = /\b(?:revisa|consulta|estado|busca)\b/i.test(input);
  if (!RESUME.test(input) && !(reviewing && (code || TASK.test(input)))) return '';
  if (code) return code;
  const rest = input.replace(RESUME, '').trim();
  const quoted = rest.match(/["“«]([^"”»]{2,100})["”»]/u);
  if (quoted) return quoted[1];
  const subject = rest.split(TASK)[1];
  const name = (subject ?? rest).match(
    /(?<!\p{L})\p{Lu}[\p{L}\p{N}_-]+(?:\s+(?:(?:de|del|la)\s+)?\p{Lu}[\p{L}\p{N}_-]+)*/gu,
  );
  const proper = name?.find((part) => !/^(?:El|La|En|Con|Por|Qué|Cómo|Puedes)$/.test(part));
  if (proper) return proper;
  const title = subject?.split(/[,;.!?]|\s+(?:y|para|que|con)\s+/i)[0].trim();
  return title && !/^(?:anterior|pendiente|de ayer|mensual|semanal)$/i.test(title) ? title : '';
}

module.exports = { temporalQuery, priorWork, WORK_CODE };
