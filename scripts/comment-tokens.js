const fs = require('node:fs');
const { parse } = require('@babel/parser');
const { tokenize, isTokenComment } = require('@csstools/css-tokenizer');

function comments(file, source) {
  if (file.endsWith('.css')) {
    return tokenize({ css: source })
      .filter(isTokenComment)
      .map(([, raw, offset]) => [source.slice(0, offset).split('\n').length, raw.slice(2, -2)]);
  }
  const plugins = [];
  if (/\.[cm]?tsx?$/.test(file)) plugins.push(['typescript', { dts: file.endsWith('.d.ts') }]);
  if (/\.[jt]sx$/.test(file)) plugins.push('jsx');
  const ast = parse(source, {
    sourceFilename: file,
    sourceType: 'unambiguous',
    allowReturnOutsideFunction: true,
    attachComment: false,
    plugins,
  });
  return ast.comments.map(({ loc, value }) => [loc.start.line, value]);
}

if (require.main === module) {
  const files = JSON.parse(fs.readFileSync(0, 'utf8'));
  const result = {};
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    if (source.includes('//') || source.includes('/*')) result[file] = comments(file, source);
  }
  process.stdout.write(JSON.stringify(result));
}

module.exports = { comments };
