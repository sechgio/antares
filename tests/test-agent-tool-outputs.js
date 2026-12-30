'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

test('la salida extensa de Electron es paginable solo en su conversación', () => {
  const outputs = require('../electron/agent-tool-outputs');
  const cache = new Map();
  const text = 'inicio' + '😀"'.repeat(49996) + '!!';
  const result = JSON.parse(outputs.preview(cache, 'a', text, true));
  assert.equal(result.total_chars, 100000);
  assert(result.isError && result.preview.startsWith('inicio') && result.tail.endsWith('!!'));
  const args = { output_id: result.output_id, limit: 2400 };
  assert.throws(() => outputs.read(cache, 'b', args), /conversación/);
  let full = '';
  do {
    const page = outputs.read(cache, 'a', args);
    full += page.content;
    args.offset = page.next_offset;
  } while (args.offset !== null);
  assert.equal(full, text);
});
