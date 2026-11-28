import { parse } from '@babel/parser';

const SKIP = new Set(['type', 'start', 'end', 'loc', 'range', 'extra', 'leadingComments', 'trailingComments', 'innerComments']);
const TYPE_KEYS = ['typeAnnotation', 'returnType', 'typeParameters', 'typeArguments', 'superTypeParameters', 'superTypeArguments'];
const TS_STATEMENTS = new Set([
  'TSInterfaceDeclaration', 'TSTypeAliasDeclaration', 'TSDeclareFunction', 'TSModuleDeclaration', 'TSEnumDeclaration',
]);

/**
 * Removes TypeScript syntax from a module, leaving plain JavaScript. Covers
 * the TypeScript that EmberScript code may contain (annotations, type
 * arguments, `as`/`satisfies`/`!`, type declarations, type-only imports);
 * it is not a general-purpose TypeScript compiler (no enums, namespaces or
 * parameter properties).
 */
export function stripTypes(code: string): string {
  const ast: any = parse(code, { sourceType: 'module', plugins: ['typescript'] });
  const cuts: [number, number][] = [];
  const cut = (s: number, e: number) => {
    if (e > s) cuts.push([s, e]);
  };

  const visit = (node: any) => {
    if (!node || typeof node.type !== 'string') return;
    if (TS_STATEMENTS.has(node.type)) return cut(node.start, node.end);
    if ((node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration') && (node.importKind === 'type' || node.exportKind === 'type')) {
      return cut(node.start, node.end);
    }
    if ((node.type === 'ClassProperty' || node.type === 'ClassAccessorProperty') && node.declare) return cut(node.start, node.end);
    if (node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression') {
      // Cut ` as T` / ` satisfies T` exactly, so parentheses around either side survive.
      const kw = node.type === 'TSAsExpression' ? 'as' : 'satisfies';
      const k = code.lastIndexOf(kw, node.typeAnnotation.start);
      cut(k, node.typeAnnotation.end);
      return visit(node.expression);
    }
    if (node.type === 'TSNonNullExpression') {
      cut(node.end - 1, node.end);
      return visit(node.expression);
    }
    if (node.type === 'TSTypeAssertion') {
      cut(node.start, code.indexOf('>', node.typeAnnotation.end) + 1);
      return visit(node.expression);
    }
    if (node.type === 'TSInstantiationExpression') {
      const t = node.typeParameters ?? node.typeArguments;
      if (t) cut(t.start, t.end);
      return visit(node.expression);
    }
    if (node.type === 'Identifier' && node.optional) {
      const q = node.start + node.name.length;
      if (code[q] === '?') cut(q, q + 1);
    }
    for (const key of TYPE_KEYS) {
      const t = node[key];
      if (t && typeof t.type === 'string' && t.type.startsWith('TS')) cut(t.start, t.end);
    }
    if (node.type.startsWith('TS')) return;
    for (const key of Object.keys(node)) {
      if (SKIP.has(key) || TYPE_KEYS.includes(key)) continue;
      const child = node[key];
      if (Array.isArray(child)) for (const c of child) visit(c);
      else if (child && typeof child.type === 'string') visit(child);
    }
  };
  visit(ast.program);

  cuts.sort((a, b) => a[0] - b[0]);
  let out = '';
  let pos = 0;
  for (const [s, e] of cuts) {
    if (s < pos) {
      pos = Math.max(pos, e);
      continue;
    }
    out += code.slice(pos, s);
    pos = e;
  }
  out += code.slice(pos);
  return out.replace(/\n{3,}/g, '\n\n');
}
