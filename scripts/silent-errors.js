const fs = require('node:fs');
const { parse } = require('@babel/parser');

function fallback(node) {
  if (
    !node ||
    node.type === 'NullLiteral' ||
    (node.type === 'Identifier' && node.name === 'undefined') ||
    (node.type === 'UnaryExpression' && node.operator === 'void')
  )
    return 'discard';
  if (node.type === 'ObjectExpression') {
    if (
      node.properties.some(
        ({ key, value }) =>
          ['success', 'ok', 'saved', 'deleted'].includes(key?.name ?? key?.value) && value?.value === true,
      )
    )
      return 'false-success';
    if (!node.properties.length) return 'fallback';
  }
  if (
    (node.type === 'ArrayExpression' && !node.elements.length) ||
    ['BooleanLiteral', 'NumericLiteral', 'StringLiteral'].includes(node.type)
  )
    return 'fallback';
  if (node.type === 'Identifier' && /^fallback/i.test(node.name)) return 'fallback';
  if (node.type === 'Identifier' && /^(?:mock|fake|dummy)(?:[A-Z_]|$)/.test(node.name)) return 'mock';
}

function isIgnoredStatement(item) {
  if (item.type === 'EmptyStatement') return true;
  const expr = item.expression;
  return (
    item.type === 'ExpressionStatement' &&
    expr.type === 'UnaryExpression' &&
    expr.operator === 'void' &&
    expr.argument.type === 'Identifier'
  );
}

function handlerKind(body) {
  if (body.type !== 'BlockStatement') return fallback(body);
  const statements = body.body.filter((item) => !isIgnoredStatement(item));
  if (!statements.length) return 'empty';
  if (statements.length === 1 && statements[0].type === 'ContinueStatement') return 'continue';
  if (statements.length === 1 && statements[0].type === 'ReturnStatement') return fallback(statements[0].argument);
}

function inspect(file, source) {
  const issues = [];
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
  function visit(node) {
    if (!node || typeof node.type !== 'string') return;
    let kind;
    if (node.type === 'CatchClause') kind = handlerKind(node.body);
    if (['CallExpression', 'OptionalCallExpression'].includes(node.type)) {
      const method = node.callee.property?.name ?? node.callee.property?.value;
      const handler = method === 'catch' ? node.arguments[0] : method === 'then' ? node.arguments[1] : null;
      if (['ArrowFunctionExpression', 'FunctionExpression'].includes(handler?.type)) {
        const result = handlerKind(handler.body);
        if (result) issues.push([node.callee.property.loc.start.line, 'promise-' + result]);
      }
    }
    if (node.type === 'ReturnStatement' && fallback(node.argument) === 'mock') kind = 'mock';
    if (kind) issues.push([node.loc.start.line, kind]);
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach(visit);
      else if (child?.type) visit(child);
    }
  }
  visit(ast.program);
  return issues;
}

if (require.main === module) {
  const files = JSON.parse(fs.readFileSync(0, 'utf8'));
  process.stdout.write(JSON.stringify(files.map(([file, source]) => inspect(file, source))));
}
module.exports = { inspect };
