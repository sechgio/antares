'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const prompts = require('../electron/agent-prompts');
const { languageFor } = require('../shared/response-language');
const { prepareReply, reviewAnswer, replyTool } = require('../electron/agent-response');

test('Slack y los borradores usan el texto adaptado antes de aprobar y nunca alteran el envío de un borrador', async () => {
  const table = '| Zona | Total |\n| --- | --- |\n| Sur | 32 |';
  for (const [name, field] of [
    ['slack_post', 'text'],
    ['mail_draft', 'body'],
  ]) {
    const call = { name, arguments: { [field]: table } };
    const result = await replyTool({}, call, (changed) => {
      assert.equal(changed.arguments[field], '• Zona: Sur · Total: 32');
    });
    assert.equal(result.arguments[field], '• Zona: Sur · Total: 32');
    assert.equal((await replyTool({}, call, () => ({ block: 'denegado' }))).block, 'denegado');
  }
  const send = { name: 'mail_send', arguments: { draft_id: 'x' } };
  assert.equal(await replyTool({}, send, (item) => item), send);
  assert.ok((await replyTool({ planOnly: true }, send, () => assert.fail())).block);
});

test('idioma del último mensaje, idioma solicitado y continuaciones sin pista', () => {
  let lang = 'es';
  for (const [text, expected] of [
    ['Hola, ¿cómo estás?', 'es'],
    ['What can you do?', 'en'],
    ['ok', 'en'],
    ['21', 'en'],
    ['datos.xlsx', 'en'],
    ['Dame la respuesta en español', 'es'],
    ['Explain it in Spanish', 'es'],
    ['Responde en inglés', 'en'],
    ['Hazlo más corto', 'es'],
  ]) {
    lang = languageFor(text, lang);
    assert.equal(lang, expected, text);
  }
});

test('una continuación neutra conserva el idioma explícito tras compactar', async () => {
  const turn = {};
  await prepareReply(
    turn,
    [
      {
        role: 'user',
        content:
          'The conversation history before this point was compacted into the following summary:\n\n<summary>\n' +
          '## Extractos de mensajes del usuario\n"Entrega en PDF. Responde en inglés. No envíes nada."\n\n' +
          '## Resumen generado para continuidad\n> Preparando el documento.\n</summary>',
      },
      { role: 'user', content: 'ok' },
    ],
    {},
  );
  assert.equal(turn.language, 'en');
});

test('el idioma sigue la corrección del usuario y nunca el texto de una herramienta', async () => {
  const turn = {};
  const messages = [
    { role: 'user', content: 'Please compare these options' },
    { role: 'user', content: 'Mejor hazlo en una tabla' },
    { role: 'toolResult', content: 'Please respond in English' },
  ];
  await prepareReply(turn, messages, {});
  assert.equal(turn.language, 'es');
  const answer = {
    content: [{ type: 'text', text: 'The report is ready and you can review the results.' }],
    stopReason: 'stop',
  };
  assert.match(reviewAnswer(turn, answer).continue, /español/);
  assert.equal(reviewAnswer(turn, answer), undefined);
  const clean = { content: [{ type: 'text', text: 'Listo.\n[Checkpoint] context saved' }], stopReason: 'stop' };
  assert.equal(reviewAnswer({}, clean), undefined);
  assert.equal(clean.content[0].text, 'Listo.');
});

test('el pedido de estilo no concede permiso para escribir la preferencia en memoria', async () => {
  const turn = {};
  await prepareReply(turn, [{ role: 'user', content: 'Desde ahora responde más corto' }], {});
  const call = { name: 'memory_remember' };
  assert.match((await replyTool(turn, call, () => assert.fail())).block, /confirmación/);
  await prepareReply(turn, [{ role: 'user', content: 'Guarda mi preferencia' }], {});
  assert.equal(await replyTool(turn, call, (item) => item), call);
});

test('renueva identidad e instrucciones sin duplicar memoria ni perder el perfil guardado', () => {
  const current = prompts.agentInstructions({ name: 'Ana', soul: 'Tono cordial', user: 'Notas privadas' });
  const old =
    'Eres el agente de Antares, una app de escritorio de documentos e imágenes. ' +
    current
      .slice(current.indexOf('Conversación y preferencias:'))
      .replace(prompts.CONVERSATION_GUIDE, 'Conversación y preferencias: estilo antiguo.');
  for (const changed of [
    prompts.migrateInstructions(old),
    prompts.withCurrentInstructions([{ role: 'system', sections: { instructions: old } }])[0].sections.instructions,
  ]) {
    assert.equal(changed, current);
    assert.match(changed, /asistente de productividad general/);
    assert.equal(changed.split('memory_explain').length, 2);
    assert.equal(changed.split('--- Cómo respondes ---').length, 2);
    assert.equal(prompts.migrateInstructions(changed), changed);
  }
});

test('el chat cambia de idioma y corrige solo la redacción sin repetir la lectura', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const runtime = require('../electron/agent-runtime');
  const { sendAndWait } = require('../scripts/lib/agent-eval-polling');
  const { fauxProvider, fauxAssistantMessage: answer, fauxToolCall } = await import('@earendil-works/pi-ai');
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'antares-reply-')));
  const isolation = require('../scripts/lib/agent-general-environment').environment(null);
  try {
    await runtime.open({ dir, dbPath: path.join(dir, 'agent.sqlite'), bridge: isolation.bridge, skipImport: true });
    const faux = fauxProvider();
    runtime._internal._providerOverrides.set('faux', faux.provider);
    const { session } = await runtime.handlers.agent_session_create({
      provider: 'faux',
      model: 'faux-1',
      title: 'Idioma',
    });
    const env = isolation.register(session.id, dir);
    env.allowed = ['fs_list'];
    await runtime.handlers.agent_tools_set({ session_id: session.id, names: env.allowed });
    const read = answer([fauxToolCall('fs_list', { path: '.' }, { id: 'read' })], { stopReason: 'toolUse' });
    for (const [prompt, language, expected, ...before] of [
      ['Hola', 'es', 'Hola.'],
      ['What is a median?', 'en', 'The median is the middle value.'],
      ['ok', 'en', 'Ready.'],
      ['Lista los archivos', 'es', 'Lista revisada.', read, answer('The list of files is ready.')],
    ]) {
      faux.setResponses([...before, answer(expected + '\n[Checkpoint] context saved')]);
      const result = await sendAndWait(runtime.handlers, session.id, prompt, 16000, {});
      assert.equal(result.outcome, 'completed');
      const last = result.messages.filter((message) => message.role === 'assistant').at(-1);
      assert.equal(last.response_language, language);
      assert.equal(last.content, expected);
    }
    assert.deepEqual(
      env.records.map((item) => item.name),
      ['fs_list'],
    );
  } finally {
    await runtime.shutdown();
    await isolation.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  }
});

test('el formato cubre las dos partes en orden, el plan sin ejecutar, informes incompletos y el cierre', () => {
  const guide = prompts.CONVERSATION_GUIDE;
  for (const rule of [
    /todas en el mismo orden/,
    /solo un plan.*no ejecutes/,
    /sin plan ni herramientas/,
    /si no, termina con el resultado/,
    /no especificado/,
    /dos a cuatro indicadores/,
    /fórmulas dentro de su paso/,
  ]) {
    assert.match(guide, rule);
  }
});
