'use strict';

const { turnInput } = require('./agent-turn-input');
const { messageText } = require('./agent-turn-state');

const VISUAL =
  /\b(?:openui(?:-edit)?|mermaid|svg|dashboards?|tableros?|gr[aá]fic[oa]s?|charts?|diagramas?|visualiz\w*|prototipos?|prototypes?|interactive (?:pages?|panels?)|panel(?:es)? interactiv[oa]s?|p[aá]ginas? interactivas?|formularios?|forms?|dibuja|plot)\b/i;
const FOLLOW_UP =
  /\b(?:ajusta|agrega|a[ñn]ade|cambia|corrige|edita|pon(?:lo|le)|mejora|modifica|quita|reemplaza|actualiza|add|adjust|change|edit|remove|replace|update)\b/i;
const INLINE_VISUAL = /^\s*```(?:openui(?:-edit)?|chart|mermaid|svg|html)\s*$/im;
const LIVING_UI = /\b(?:living[ _-]ui(?:_render)?|mini[ -]?apps?|tarjetas? interactivas?|sliders?|deslizador(?:es)?)\b/i;

function visualRequest(messages) {
  const active = messages.findLastIndex(turnInput);
  if (active < 0) return false;
  const text = turnInput(messages[active]);
  if (VISUAL.test(text) || LIVING_UI.test(text)) return true;
  if (!FOLLOW_UP.test(text)) return false;

  for (let i = active - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === 'assistant') {
      const answer = messageText(message.content);
      if (answer.trim()) return INLINE_VISUAL.test(answer);
    }
    if (turnInput(message)) return false;
  }
  return false;
}

module.exports = { visualRequest };
