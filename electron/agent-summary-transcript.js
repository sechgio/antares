'use strict';

const COMPACTION_WRAPPER_RE =
  /^The conversation history before this point was compacted into the following summary:\s*<summary>\s*([\s\S]*?)\s*<\/summary>\s*$/;

function unwrapCompactionSummary(text) {
  return String(text || '').match(COMPACTION_WRAPPER_RE)?.[1].trim() || null;
}

function clipMiddle(text, max, marker) {
  if (text.length <= max) return text;
  const half = Math.floor((max - marker.length) / 2);
  return half > 0 ? `${text.slice(0, half)}${marker}${text.slice(-half)}` : text.slice(0, max);
}

function fitSummaryTranscript(parts, priorities, budget, estimate) {
  const transcript = parts.join('\n\n');
  if (estimate(transcript) <= budget) return transcript;

  const notice = '[Se omitió o recortó parte del historial para ajustarlo a la ventana del resumidor.]';
  let remaining = budget - estimate(`${notice}\n\n`);
  const kept = new Map();
  for (const index of priorities) {
    if (index < 0) continue;
    const limit = Math.floor(remaining / 2);
    const part = parts[index];
    // @external(pi-ai) estimateTextTokens calcula un token por cada cuatro caracteres.
    const bounded =
      estimate(`${part}\n\n`) <= limit ? part : clipMiddle(part, Math.max(0, (limit - 1) * 4), '\n[… recortado …]\n');
    remaining -= estimate(`${bounded}\n\n`);
    kept.set(index, bounded);
  }
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    if (kept.has(index)) continue;
    const tokens = estimate(`${parts[index]}\n\n`);
    if (tokens > remaining) continue;
    remaining -= tokens;
    kept.set(index, parts[index]);
  }
  return [notice, ...parts.flatMap((_, index) => (kept.has(index) ? [kept.get(index)] : []))].join('\n\n');
}

module.exports = { clipMiddle, fitSummaryTranscript, unwrapCompactionSummary };
