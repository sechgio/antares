'use strict';

const { assert } = require('./harness');
const browser = require('../../electron/agent-browser');

async function labelLookup(doc) {
  doc.body.innerHTML = '<button id="other">Otro</button><button id="target">Buscar</button>';
  const [other, target] = doc.body.children;
  target.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 20 });
  let checks = 0;
  Object.defineProperty(other, 'labels', {
    get() {
      checks += 1;
      return [];
    },
  });
  const find = async (text) => (await browser.run('web_find', { text, role: 'button', exact: true })).matches;
  assert(
    (await find('Buscar')).length === 1 && checks === 0,
    'sin etiquetas web_find evita consultar labels por candidato',
  );
  doc.body.insertAdjacentHTML('beforeend', '<label for="target">Acción</label><label for="target">principal</label>');
  assert(
    (await find('Acción principal')).length === 1,
    'la búsqueda respeta varias etiquetas añadidas tras la lectura',
  );
  assert(checks === 0, 'las etiquetas de otro control no obligan a recorrer labels en cada botón');
  doc.querySelector('label').htmlFor = 'other';
  assert(
    (await find('principal')).length === 1,
    'web_find relee las asociaciones de etiquetas tras cambiar el destino',
  );
  doc.querySelectorAll('label').forEach((el) => el.remove());
  assert((await find('Buscar')).length === 1, 'al quitar las etiquetas se vuelve a buscar por el texto del botón');
  const wrapper = doc.createElement('label');
  wrapper.append('Acción ', target);
  doc.body.append(wrapper);
  assert((await find('Acción Buscar')).length === 1, 'web_find también encuentra etiquetas implícitas');
  const plain = doc.createElement('button');
  plain.textContent = '  Mostrar   resumen  ';
  plain.getBoundingClientRect = target.getBoundingClientRect;
  doc.body.append(plain);
  assert((await find('Mostrar resumen')).length === 1, 'los botones de texto conservan la normalización');
  plain.setAttribute('aria-label', 'Detalles');
  assert(
    (await find('Mostrar resumen')).length === 0 && (await find('Detalles')).length === 1,
    'al cambiar la etiqueta accesible se deja de usar el texto anterior',
  );
}

async function dynamicPage(doc, contents, commands, failure) {
  await labelLookup(doc);
  doc.body.innerHTML =
    '<button>Guardar</button><input><input><select multiple>' +
    '<option selected>A</option><option>B</option><option disabled>C</option></select><iframe></iframe>';
  const [button, first, second, select, frame] = doc.body.children;
  const message = frame.contentDocument.body;
  Object.defineProperty(message, 'innerText', {
    get() {
      return this.textContent;
    },
  });
  message.textContent = 'Listo';
  const controls = [button, first, second, select];
  controls.forEach((el, i) => {
    el.scrollIntoView = () => {};
    el.getBoundingClientRect = () => ({ left: i * 50, top: 0, width: 50, height: 20 });
  });
  doc.elementFromPoint = (x) => controls[Math.floor(x / 50)];
  const read = () => browser.run('web_read', {});
  const ref = (el) => el.getAttribute('data-antares-ref');
  const presses = () => commands.filter(([, event]) => event?.type === 'mousePressed').length;
  const origin = (await read()).page_time_origin;
  assert(origin === doc.defaultView.performance.timeOrigin, 'web_read identifica el documento leído');
  const original = ref(button);
  const copy = button.cloneNode(true);
  copy.scrollIntoView = button.scrollIntoView;
  copy.getBoundingClientRect = button.getBoundingClientRect;
  copy.textContent = 'Eliminar';
  doc.body.prepend(copy);
  controls[0] = copy;
  const count = presses();
  const duplicate = await failure('web_click', { ref: original });
  assert(duplicate && presses() === count, 'una copia con la misma ref no recibe el clic');
  button.remove();
  const replaced = await failure('web_click', { ref: original });
  assert(replaced && presses() === count, 'una copia que reemplaza al nodo original no hereda su aprobación');
  await read();
  const fresh = ref(copy);
  assert(fresh !== original, 'web_read asigna al reemplazo una referencia distinta');
  copy.textContent = 'Enviar';
  const changed = await failure('web_click', { ref: fresh });
  assert(changed && presses() === count, 'cambiar el propósito del mismo botón invalida la referencia');
  await read();
  copy.disabled = true;
  const disabled = await failure('web_click', { ref: ref(copy) });
  assert(disabled && presses() === count, 'un botón que se deshabilita no recibe el clic');
  copy.disabled = false;
  await read();
  await browser.run('web_click', { ref: ref(copy) });
  assert(presses() === count + 1, 'el botón habilitado y releído vuelve a admitir el clic');
  const wrongKind = await failure('web_type', { ref: ref(copy), text: 'Uno' });
  assert(wrongKind && presses() === count + 1, 'web_type no pulsa un botón para intentar escribir');
  const normal = copy.getBoundingClientRect;
  let moving = false;
  copy.getBoundingClientRect = () => {
    moving = !moving;
    return { ...normal(), left: moving ? 0 : 5 };
  };
  const moved = await failure('web_click', { ref: ref(copy) });
  assert(
    moved?.code === 'TARGET_MOVED' && presses() === count + 1,
    'el clic se detiene si el botón cambia de posición',
  );
  copy.getBoundingClientRect = normal;

  const wait = (key) => browser.run('web_wait', { [key]: 'Listo', timeout_ms: 250 });
  assert((await wait('text')).met && !(await wait('gone')).met, 'la espera ve el texto en un marco accesible');
  message.textContent = '';
  assert(!(await wait('text')).met && (await wait('gone')).met, 'la espera detecta que el texto del marco desapareció');
  let events = 0;
  for (const name of ['change', 'input'])
    select.addEventListener(name, () => {
      events += 1;
    });
  const choose = (values) => ({ ref: ref(select), values });
  for (const values of [
    ['B', 'ausente'],
    ['B', 'C'],
    [...Array(50).fill('B'), 'ausente'],
  ]) {
    const problem = await failure('web_select', choose(values));
    assert(
      problem && select.value === 'A' && !events,
      'una selección incompleta o deshabilitada conserva A sin eventos',
    );
    select.options[0].selected = true;
    select.options[1].selected = false;
    select.options[2].selected = false;
    events = 0;
  }
  select.options[2].disabled = false;
  const picked = await browser.run('web_select', choose(['B', 'C']));
  assert(picked.selected.join() === 'B,C' && events === 2, 'la selección completa emite input y change una vez');
  await browser.run('web_select', choose(['A']));
  assert(select.value === 'A' && select.selectedOptions.length === 1, 'se restaura la selección original');
  select.addEventListener(
    'change',
    () => {
      select.value = 'A';
    },
    { once: true },
  );
  const reverted = await failure('web_select', choose(['B']));
  assert(reverted?.uncertain && select.value === 'A', 'una selección revertida por la página no se confirma');

  const send = contents.debugger.sendCommand;
  const inserted = [];
  let afterInsert = () => {
    second.type = 'password';
  };
  contents.debugger.sendCommand = async (method, event) => {
    if (event?.type === 'mouseReleased') doc.elementFromPoint(event.x).focus();
    if (method === 'Input.insertText') {
      inserted.push(doc.activeElement.type);
      doc.activeElement.value = event.text;
      afterInsert();
    }
    return send(method, event);
  };
  try {
    const fields = () => ({
      fields: [
        { ref: ref(first), text: 'Uno' },
        { ref: ref(second), text: 'Dos' },
      ],
    });
    const partial = await failure('web_fill', fields());
    assert(
      partial?.code === 'SECRET_FIELD' &&
        partial.uncertain &&
        partial.message.includes('1 de 2') &&
        inserted.join() === 'text',
      'web_fill detiene el lote cuando el segundo campo pasa a ser sensible',
    );
    assert(partial?.page_time_origin === origin, 'el error parcial conserva el documento de la escritura');
    second.type = 'text';
    await read();
    afterInsert = () => {
      first.type = 'password';
    };
    const hidden = await failure('web_fill', fields());
    assert(
      hidden?.code === 'SECRET_FIELD' && !hidden.message.includes('Uno'),
      'no se confirma ni devuelve un valor que se volvió sensible',
    );
    first.type = 'text';
    await read();
    const redirect = () => second.focus();
    first.addEventListener('focus', redirect, { once: true });
    second.focus();
    const previous = inserted.length;
    const redirected = await failure('web_type', { ref: ref(first), text: 'Uno' });
    assert(redirected && inserted.length === previous, 'un cambio de foco antes de insertar bloquea web_type');
    afterInsert = () => {};
    await read();
    const restored = await browser.run('web_fill', fields());
    assert(
      restored.confirmed.length === 2 && inserted.slice(-2).join() === 'text,text',
      'después de restaurar y releer los campos se confirma el lote',
    );
  } finally {
    contents.debugger.sendCommand = send;
  }
}

async function frameControls(dom, contents, commands, failure, sentInput) {
  const doc = dom.window.document;
  const frame = doc.querySelector('iframe');
  frame.getBoundingClientRect = () => ({ left: 40, top: 50 });
  const innerDoc = frame.contentDocument;
  innerDoc.body.innerHTML = '<button data-antares-ref="9">Enviar</button><div id="host"></div>';
  for (const win of [dom.window, frame.contentWindow]) {
    Object.defineProperty(win.HTMLElement.prototype, 'innerText', {
      get() {
        return this.textContent;
      },
    });
  }
  const button = innerDoc.querySelector('button');
  const host = innerDoc.querySelector('#host');
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '<button data-antares-ref="10">Guardar</button>';
  const shadowButton = shadow.querySelector('button');
  for (const el of [button, shadowButton]) {
    el.scrollIntoView = () => {};
    el.getBoundingClientRect = () => ({ left: 10, top: 20, width: 100, height: 30 });
  }
  let outerHit = doc.querySelector('#overlay');
  let innerHit = button;
  doc.elementFromPoint = () => outerHit;
  innerDoc.elementFromPoint = () => innerHit;
  shadow.elementFromPoint = () => shadowButton;
  contents.executeJavaScript = async (script) => dom.window.eval(script);
  contents.executeJavaScriptInIsolatedWorld = async (_world, scripts) => dom.window.eval(scripts[0].code);
  await browser.run('web_read', {});
  const buttonRef = button.getAttribute('data-antares-ref');
  const shadowRef = shadowButton.getAttribute('data-antares-ref');
  assert(buttonRef !== '9' && shadowRef !== '10', 'la lectura no acepta referencias proporcionadas por la página');
  let before = sentInput();
  const frameCovered = await failure('web_click', { ref: buttonRef });
  assert(
    frameCovered?.code === 'COVERED' && frameCovered.message.includes('Aceptar cookies') && sentInput() === before,
    'un aviso del documento superior bloquea el clic dentro de un marco',
  );
  outerHit = frame;
  await browser.run('web_click', { ref: buttonRef });
  const pressed = commands
    .filter(([method, params]) => method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed')
    .at(-1);
  assert(
    pressed[1].x === 100 && pressed[1].y === 85,
    'un marco descubierto recibe el clic en coordenadas de la página',
  );
  innerHit = host;
  const shadowClicked = await browser.run('web_click', { ref: shadowRef });
  assert(shadowClicked.clicked === shadowRef, 'un control descubierto de shadow DOM dentro de un marco admite el clic');
  before = sentInput();
  outerHit = doc.querySelector('#overlay');
  const shadowCovered = await failure('web_click', { ref: shadowRef });
  assert(
    shadowCovered?.code === 'COVERED' && sentInput() === before,
    'un aviso superior también bloquea un control de shadow DOM dentro de un marco',
  );
}

module.exports = { dynamicPage, frameControls };
