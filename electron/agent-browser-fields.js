'use strict';

const { browserError } = require('./agent-browser-url');
const {
  SECRET_FIELD_JS,
  SECRET_FIELD_ERROR,
  DEEP_JS,
  isolated,
  refGuard,
  assertSameDocument,
} = require('./agent-browser-page');

const FOCUS_JS = `
  const focused = () => {
    let el = document.activeElement;
    while (el) {
      if (el.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
      else if (el.localName === 'iframe' || el.localName === 'frame') el = el.contentDocument?.activeElement;
      else return el;
    }
    return null;
  };
`;

function keyWriteGuard(input, key, mask) {
  if (key.length !== 1 || (mask & 7 && !(key.toLowerCase() === 'v' && mask & 6))) return undefined;
  return () => assertWritableFocus(input.contents);
}

async function assertWritableFocus(contents) {
  const blocked = await isolated(
    contents,
    `(() => {
    ${FOCUS_JS}
    const el = focused();
    return !el || (${SECRET_FIELD_JS})(el);
  })()`,
  );
  if (blocked) throw browserError(SECRET_FIELD_ERROR, 'SECRET_FIELD');
}

async function inspectFields(contents, ids, mode, texts = []) {
  const kinds = await isolated(
    contents,
    `(() => {
    ${refGuard(contents)}
    ${DEEP_JS}
    ${FOCUS_JS}
    const secret = ${SECRET_FIELD_JS};
    const mode = ${JSON.stringify(mode)};
    const expected = ${JSON.stringify(texts)};
    const active = focused();
    const scopes = roots(document);
    return ${JSON.stringify(ids)}.map((id, index) => {
      const found = byRef(id, scopes);
      if (!found) return 'missing';
      const el = found.el;
      if (secret(el)) return 'secret';
      if (found.changed) return 'missing';
      if (el.matches(':disabled') || el.readOnly || el.closest('[inert],[aria-disabled=true],[aria-readonly=true]')) return 'readonly';
      const text = el.localName === 'textarea' || el.isContentEditable
        || (el.localName === 'input' && ['text', 'search', 'email', 'tel', 'url', 'number', ''].includes(el.type));
      if (!text) return 'other';
      if (mode === 'verify') {
        const value = el.isContentEditable ? el.innerText : el.value;
        return value === expected[index] ? 'text' : 'different';
      }
      if (mode === 'preflight') return 'text';
      if (!active || secret(active)) return 'secret';
      if (active !== el) return 'unfocused';
      if (mode === 'clear') {
        if ('select' in el) el.select();
        else {
          const range = el.ownerDocument.createRange();
          range.selectNodeContents(el);
          const selection = el.ownerDocument.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        }
      }
      return 'text';
    });
  })()`,
  );
  assertSameDocument(kinds);
  if (!Array.isArray(kinds) || kinds.length !== ids.length) throw new Error('No se pudo comprobar el campo de texto');
  const problem = kinds.findIndex((kind) => kind !== 'text' && !(mode === 'verify' && kind === 'different'));
  if (problem >= 0) {
    const ref = ids[problem];
    if (kinds[problem] === 'secret') throw browserError(SECRET_FIELD_ERROR, 'SECRET_FIELD');
    if (kinds[problem] === 'unfocused')
      throw browserError('El foco cambió de campo. Vuelve a leer la página', 'FOCUS_CHANGED');
    if (kinds[problem] === 'missing') throw new Error(`El campo ${ref} cambió; vuelve a leer la página con web_read`);
    if (kinds[problem] === 'readonly') throw new Error(`El campo ${ref} está deshabilitado o es de solo lectura`);
    throw new Error(`La referencia ${ref} no es un campo de texto; usa web_select o web_check`);
  }
  return kinds;
}

module.exports = { inspectFields, keyWriteGuard };
