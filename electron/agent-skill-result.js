'use strict';

function normalized(value) {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function declaration(content) {
  const sections = content
    .replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '')
    .split(/^##\s+(?:Resultado|Output)[ \t]*\r?$/gim);
  if (sections.length < 2) return;
  const first = sections
    .at(-1)
    .trim()
    .split(/\r?\n/, 1)[0]
    .replace(/^(?:formato|format)\s*:\s*/i, '');
  const match =
    /^(?:(?:devuelve|entrega|genera)\s+)?(?:una?\s+)?(secciones|sections|tabla|table|lista|list|json)\b(.*)$/i.exec(
      first,
    );
  if (!match) return;
  const type = match[1].toLowerCase();
  const fields = /^\s*(?:markdown\s*)?(?:(?:con\s+)?(?:las\s+)?(?:columnas|claves|campos)\b\s*:?\s*|:\s*)(.+)$/i.exec(
    match[2],
  );
  const labels = (fields?.[1] || '')
    .replace(/\.$/, '')
    .split(/[|,]|\s+y\s+/)
    .map(normalized)
    .filter(Boolean);
  const count = /^\s+de\s+(\d+)\b/i.exec(match[2]);
  if (type.startsWith('s') && !labels.length) return;
  return { type, labels, count: count && Number(count[1]) };
}

function observeSkill(turn, page) {
  if (page?.file_path !== 'SKILL.md' || typeof page.content !== 'string') return;
  turn.skillPages ??= new Map();
  const pages = turn.skillPages;
  const prior = page.offset ? pages.get(page.id) : { offset: 0, text: '' };
  if (!prior || prior.offset !== (page.offset || 0)) return;
  const text = prior.text + page.content;
  if (page.next_offset != null) {
    pages.set(page.id, { text, offset: page.next_offset });
    return;
  }
  pages.delete(page.id);
  const criteria = text
    .replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '')
    .split(/^##[ \t]+C[oó]mo verificar el resultado[ \t]*\r?$/gim)[1]
    ?.split(/^##?\s/m)[0]
    .trim();
  if (criteria) (turn.skillCriteria ??= new Map()).set(page.id, criteria);
  else turn.skillCriteria?.delete(page.id);
  const format = declaration(text);
  if (format) (turn.skillFormats ??= new Map()).set(page.id, format);
  else turn.skillFormats?.delete(page.id);
}

function tableMatches(text, labels) {
  const cells = (row) =>
    row
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map(normalized);
  const lines = text.split(/\r?\n/);
  return lines.some((line, i) => {
    if (!line.includes('|') || !lines[i + 2]) return false;
    const headers = cells(line);
    const rule = cells(lines[i + 1]);
    const row = cells(lines[i + 2]);
    return (
      (!labels.length || (headers.length === labels.length && headers.every((h, j) => h === labels[j]))) &&
      rule.length === headers.length &&
      rule.every((s) => /^:?-+:?$/.test(s)) &&
      row.length === headers.length &&
      row.some(Boolean)
    );
  });
}

function conforms({ type, labels, count }, text) {
  if (type === 'json') {
    try {
      const value = JSON.parse(text.trim());
      return (
        value !== null &&
        typeof value === 'object' &&
        labels.every((label) => Object.keys(value).some((key) => normalized(key) === label))
      );
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      console.warn('La respuesta no cumple el formato JSON solicitado por la habilidad.');
      return false;
    }
  }
  const prose = text.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '');
  if (type.startsWith('t')) return tableMatches(prose, labels);
  if (type.startsWith('l')) {
    const size = prose.match(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\S/gm)?.length ?? 0;
    return count ? size === count : size > 0;
  }
  const blocks = prose.split(/^#{1,6}[ \t]+(.+?)\r?$/gm);
  let next = 0;
  for (let i = 1; i < blocks.length; i += 2) {
    if (normalized(blocks[i]) === labels[next] && blocks[i + 1].trim()) next++;
  }
  return next === labels.length;
}

function mismatch(turn, text) {
  for (const format of turn.skillFormats?.values() || []) {
    if (!conforms(format, text)) return 'La respuesta no cumple el formato de entrega indicado en la habilidad.';
  }
}

function checkSkill(turn, text, exhausted, marker) {
  if (
    exhausted ||
    turn.skillCheckSent ||
    !mismatch(turn, text) ||
    turn.remaining?.length ||
    turn.failed?.length ||
    turn.errors?.size ||
    turn.missingFile ||
    turn.connectionRequested
  )
    return {};
  turn.skillCheckSent = true;
  return {
    check: {
      continue:
        marker +
        ' Corrige solo el formato de la respuesta según Resultado en la habilidad leída. ' +
        'Usa encabezados Markdown para las secciones. Conserva la evidencia, sin repetir acciones ni inventar datos.',
    },
  };
}

function assessCriterion(line, text, files) {
  const criterion = line
    .replace(/^\s*(?:(?:[-*+]\s+|\d+[.)]\s+)(?:\[[ x]\]\s+)?)?(?:(?:verifica|comprueba|confirma)(?: que)?\s+)?/i, '')
    .replace(/^(?:(?:la )?respuesta|el resultado) (?:es |sea |tiene |debe ser )?/i, '')
    .trim();
  const format = declaration('## Resultado\n' + criterion);
  const simple =
    /^(?:(?:devuelve|entrega|genera)\s+)?(?:una?\s+)?(?:lista?|table|tabla|json|secciones|sections)(?: de \d+(?: elementos)?)?\.?$/i;
  if (format && (format.labels.length || simple.test(criterion)))
    return conforms(format, text) ? 'cumple' : 'no cumple';
  const required =
    /^(?:debe )?(?:inclu(?:ye|ir|ya)|cont(?:iene|ener|enga)|must include)\s+["«“]([^"»”]+)["»”]\.?$/i.exec(criterion);
  if (required) return text.includes(required[1]) ? 'cumple' : 'no cumple';
  if (!files.length || !/\b(?:archivos?|files?|pdf|csv|xlsx|docx|txt|excel|json)\b/i.test(criterion))
    return 'no comprobable';
  const failures = [];
  const manual = require('./agent-artifact-criteria').check([criterion], files, text, failures);
  if (manual || /\b(?:columnas?|filas?)\b/i.test(criterion)) return 'no comprobable';
  return failures.length ? 'no cumple' : 'cumple';
}

function assess(turn, answer, text) {
  if (turn.reflection === null) return;
  const sources = [...(turn.skillCriteria || [])];
  if (!sources.length && turn.doneMeans) sources.push([null, turn.doneMeans]);
  if (!sources.length) return;
  const files = [...(turn.fileChecks?.values() || [])]
    .filter((file) => file.verified)
    .map((file) => ({ ext: require('node:path').extname(file.path).slice(1).toLowerCase() }));
  answer.assessments = sources.map(([skill, criteria]) => {
    const checks = criteria
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) =>
        answer.stopReason === 'stop' && text.trim() ? assessCriterion(line, text, files) : 'no comprobable',
      );
    const verdict = checks.includes('no cumple')
      ? 'no cumple'
      : checks.includes('no comprobable')
        ? 'no comprobable'
        : 'cumple';
    return { skill, verdict, checks };
  });
}

module.exports = { observeSkill, checkSkill, mismatch, assess };
