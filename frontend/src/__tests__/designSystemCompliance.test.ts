import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import policy from '../design-system-policy.json';

const SRC = resolve(__dirname, '..');
const DOCUMENT_SELECTOR = new RegExp(policy.documentSelectorPattern);
const EXEMPT_FILES = [...policy.documentFiles, ...policy.illustrationFiles];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const files = walk(SRC).map((path) => relative(SRC, path).replaceAll('\\', '/'));
const isExempt = (file: string) => EXEMPT_FILES.some((prefix) => file.startsWith(prefix));
const sourceFiles = files.filter(
  (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$|__tests__\//.test(file) && !isExempt(file),
);
const cssFiles = files.filter((file) => file.endsWith('.css'));

const CLASS_RULES: Array<[string, RegExp]> = [
  ['tamaño fuera de la escala', /(?<=[\s"'`:])text-\[\d+(\.\d+)?(px|rem)\]/],
  ['peso fuera de la escala', /(?<=[\s"'`:])font-(thin|extralight|light|bold|extrabold|black|\[\d+\])(?=[\s"'`]|$)/],
  ['tracking fuera de la escala', /(?<=[\s"'`:])tracking-(tighter|wider|widest|\[[^\]]+\])/],
  ['line-height fuera de la escala', /(?<=[\s"'`:])leading-(\d+|loose|\[[^\]]+\])(?=[\s"'`]|$)/],
  ['radio fuera de la escala', /(?<=[\s"'`:])rounded(-[a-z]+)?-(\[[^\]]+\]|pill|btn|card|chip|3xl)(?=[\s"'`]|$)/],
  ['sombra fuera de la escala', /(?<=[\s"'`:])shadow-(xl|2xl|inner|black|white)\b/],
  ['capa z sin token', /(?<=[\s"'`:])z-\[(\d{3,}|[5-9]\d)\]/],
  [
    'color de paleta fijo',
    /(?<=[\s"'`:])(text|bg|border|ring|fill|stroke)-(amber|emerald|green|red|rose|sky|blue|orange|yellow|slate|gray|zinc|neutral)-\d{2,3}\b/,
  ],
  ['blanco/negro fijo', /(?<=[\s"'`:])(text|bg|border|ring)-(white|black)(?=[\s"'`/]|$)/],
  ['hex en clase', /(?<=[\s"'`:])[a-z-]+-\[#[0-9a-fA-F]{3,8}\]/],
  ['fuente no cargada', /Roboto Mono|'Outfit'/],
];

describe('design system compliance', () => {
  it('finds the source tree it audits', () => {
    expect(sourceFiles.length).toBeGreaterThan(500);
    expect(cssFiles.length).toBeGreaterThan(10);
  });

  it('keeps TSX classes on the typographic, color, radius, shadow and z scales', () => {
    const violations: string[] = [];
    for (const file of sourceFiles) {
      readFileSync(join(SRC, file), 'utf8')
        .split('\n')
        .forEach((line, index) => {
          for (const [label, pattern] of CLASS_RULES) {
            const match = pattern.exec(line);
            if (match) violations.push(`${file}:${index + 1} ${label}: ${match[0]}`);
          }
        });
    }
    expect(violations).toEqual([]);
  });

  it('keeps UI stylesheet declarations on tokens (printed documents excluded)', () => {
    const violations: string[] = [];
    for (const file of cssFiles) {
      const root = postcss.parse(readFileSync(join(SRC, file), 'utf8'));
      root.walkDecls((decl) => {
        let node: postcss.Container | postcss.Document | undefined = decl.parent;
        while (node) {
          if (
            node.type === 'rule' &&
            (DOCUMENT_SELECTOR.test((node as postcss.Rule).selector) ||
              /^(:root|html\.theme-light)$/.test((node as postcss.Rule).selector))
          )
            return;
          if (
            node.type === 'atrule' &&
            ['media', 'font-face'].includes((node as postcss.AtRule).name) &&
            /print|^$/.test((node as postcss.AtRule).params)
          )
            return;
          node = node.parent;
        }
        const value = decl.value.trim();
        const where = `${file}:${decl.source?.start?.line} ${decl.prop}: ${value}`;
        if (decl.prop === 'font-weight' && !/^(var\(--font-weight-|inherit$)/.test(value)) violations.push(where);
        if (decl.prop === 'font-size' && /^\d*\.?\d+(px|rem)$/.test(value)) violations.push(where);
        if (
          decl.prop === 'border-radius' &&
          /(^|\s)([1-9]\d*(\.\d+)?)(px|rem)\b/.test(value) &&
          !/calc|--flyer/.test(value)
        )
          violations.push(where);
        if (decl.prop === 'z-index' && /^\d+$/.test(value) && Number(value) >= 80) violations.push(where);
        if (decl.prop === 'font-family' && !/^(var\(--|inherit$)/.test(value)) violations.push(where);
      });
    }
    expect(violations).toEqual([]);
  });
});
