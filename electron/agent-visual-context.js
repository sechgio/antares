'use strict';

const { turnInput } = require('./agent-turn-input');
const { messageText } = require('./agent-turn-state');

const VISUAL =
  /\b(?:openui(?:-edit)?|mermaid|svg|dashboards?|tableros?|gr[aá]fic[oa]s?|charts?|diagramas?|visualiz\w*|prototipos?|prototypes?|interactive (?:pages?|panels?)|panel(?:es)? interactiv[oa]s?|p[aá]ginas? interactivas?|formularios?|forms?|dibuja|plot)\b/i;
const FOLLOW_UP =
  /\b(?:ajusta|agrega|a[ñn]ade|cambia|corrige|edita|pon(?:lo|le)|mejora|modifica|quita|reemplaza|actualiza|add|adjust|change|edit|remove|replace|update)\b/i;
const INLINE_VISUAL = /^\s*```(?:openui(?:-edit)?|chart|mermaid|svg|html)\s*$/im;
const LIVING_UI = /\b(?:living[ _-]ui(?:_render)?|mini[ -]?apps?|tarjetas? interactivas?|sliders?|deslizador(?:es)?)\b/i;

function withVisualGuide(messages, guide) {
  let previousVisual = false;
  for (const [index, message] of messages.entries()) {
    if (message.role === 'assistant') {
      const answer = messageText(message.content);
      if (answer.trim()) previousVisual = INLINE_VISUAL.test(answer);
    }
    const text = turnInput(message);
    if (!text) continue;
    if (VISUAL.test(text) || LIVING_UI.test(text) || (previousVisual && FOLLOW_UP.test(text))) {
      const blocks = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content;
      const note = require('./agent-shared').shared.CONTEXT_MARKER + '\n' + guide;
      if (blocks.some((block) => block.text === note)) return messages;
      return messages.with(index, { ...message, content: [...blocks, { type: 'text', text: note }] });
    }
    previousVisual = false;
  }
  return messages;
}

module.exports = { withVisualGuide };
