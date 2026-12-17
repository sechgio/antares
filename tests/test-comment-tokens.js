const assert = require('node:assert/strict');
const test = require('node:test');
const { comments } = require('../scripts/comment-tokens');

test('detects inline and JSX comments without treating strings, templates, regexes or JSX text as comments', () => {
  const source = [
    'const url: string = "https://example.org"; // inline',
    'const pattern = /[/*]/;',
    'const template = `// data`;',
    'const view = <p>// text{/* hidden */}</p>;',
  ].join('\n');
  assert.deepEqual(comments('view.tsx', source), [
    [1, ' inline'],
    [4, ' hidden '],
  ]);
});

test('handles CommonJS top-level return and multiline comments', () => {
  assert.deepEqual(comments('app.cjs', '/* first\nsecond */\nreturn;'), [[1, ' first\nsecond ']]);
});

test('CSS comments in declarations are distinct from quoted content', () => {
  assert.deepEqual(comments('app.css', 'a { content: "/* data */"; color: /* note */ red }'), [[1, ' note ']]);
});
