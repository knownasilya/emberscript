/**
 * `gx from-gts`: converts a Glimmer `.gts` component to `.gx`.
 *
 * It handles the common shapes, and says what it couldn't convert:
 *
 * - `@tracked x = v` → `source x := v`; getters → equations;
 *   `@service declare x: T` → `service x: T`
 * - methods that write state, await or call services → actions; other
 *   methods → function-valued equations
 * - the `this.flag = true; try { … } finally { this.flag = false }` pattern →
 *   an action whose `pending(action)` replaces the flag, with its `catch`
 * - constructor copies of arguments (`this.x = this.args.y`) → linked
 *   sources (`source x = @y`), which also follow later changes
 * - the template, from Glimmer to `.gx` syntax: `{{this.x}}` → `{x}`,
 *   `(eq a b)` → `a === b`, `{{on "click" this.go}}` → `{on "click" go}`, …
 *
 * Anything else is kept in a `class { … }` block or as raw Glimmer and
 * listed in `notes`, so the result compiles and can be finished by hand.
 */
import { parse as babelParse } from '@babel/parser';
import { Preprocessor } from 'content-tag';
import { preprocess } from '@glimmer/syntax';
import { readFileSync } from 'node:fs';
import { format } from './fmt.js';
import { fixAll } from './fix.js';

export interface ConvertResult {
  source: string;
  /** What was converted in a way worth knowing, and what needs a person. */
  notes: string[];
}

const DROP_IMPORTS: Record<string, string[] | '*'> = {
  '@glimmer/component': ['default'],
  '@glimmer/tracking': ['tracked', 'cached'],
  '@ember/object': ['action'],
  '@ember/service': ['service', 'inject'],
  '@ember/modifier': ['on'],
  '@ember/helper': ['fn', 'hash', 'array', 'concat', 'get'],
  '@ember/owner': ['default'],
  '@ember/component/template-only': ['default'],
};

const RESERVED = new Set(['args', 'store', 'router']);

type Kind = 'source' | 'equation' | 'service' | 'action' | 'raw' | 'fn';

/** A declared type (a Babel TS type node) and whether it can be missing. */
interface TypeRef {
  node: any;
  optional: boolean;
}

/** Stands for `number` (an `{{#each}}` index). */
const NUMBER = { type: 'TSNumberKeyword' };

/** For `{{#if x}}`: whether `x` is an array (empty is false in Glimmer), never one, or unknown. */
type Shape = 'array' | 'nullable-array' | 'scalar' | 'unknown';

/** Splits a type at its top-level `|`. */
function splitUnion(t: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if ('<([{'.includes(ch)) depth++;
    else if ('>)]}'.includes(ch) && !(ch === '>' && t[i - 1] === '=')) depth--;
    if (ch === '|' && depth === 0) {
      if (cur.trim()) out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

interface Member {
  name: string;
  kind: Kind;
  text: string;
}

export function fromGts(source: string, filename = 'component.gts'): ConvertResult {
  const notes: string[] = [];
  const templates = new Preprocessor().parse(source, { filename });
  // Replace each <template> with a placeholder Babel can parse.
  let js = '';
  let last = 0;
  const tplText: string[] = [];
  const bytes = Buffer.from(source, 'utf8');
  const slice = (a: number, b: number) => bytes.subarray(a, b).toString('utf8');
  templates.forEach((t, i) => {
    js += slice(last, t.range.startByte);
    tplText.push(t.contents);
    js += t.type === 'class-member' ? `__gxTemplate${i}() {}` : `__gxTemplate${i}`;
    last = t.range.endByte;
  });
  js += slice(last, bytes.length);

  const ast: any = babelParse(js, { sourceType: 'module', plugins: ['typescript', 'decorators-legacy'], errorRecovery: true });
  const text = (n: any) => (n.__source ?? js).slice(n.start, n.end);
  const out: string[] = [];
  const components: string[] = [];
  const templateOnly = new Map<string, number>(); // name → index in components
  // Parameter counts of module-level functions, for `(fn f a)`.
  const moduleArity = new Map<string, number>();
  for (const st of ast.program.body) {
    const d = st.type === 'ExportNamedDeclaration' ? st.declaration : st;
    if (d?.type === 'FunctionDeclaration' && d.id) moduleArity.set(d.id.name, d.params.length);
    if (d?.type === 'VariableDeclaration') for (const v of d.declarations) if (/Function/.test(v.init?.type ?? '')) moduleArity.set(v.id.name, v.init.params.length);
  }
  const generatedSignatures = new Set<string>(); // `${Name}Signature`, which .gx generates and exports
  const interfaces = new Map<string, any>();
  for (const st of ast.program.body) {
    const d = st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration' ? st.declaration : st;
    if (d?.type === 'TSInterfaceDeclaration') interfaces.set(d.id.name, d);
    if (d?.type === 'TSTypeAliasDeclaration') interfaces.set(d.id.name, d);
  }
  const usedForSignature = new Set<string>();
  // Interfaces and type aliases imported from relative files, so conditions
  // can see whether their properties are arrays. Their AST nodes carry their
  // own source for `text()`.
  for (const st of ast.program.body) {
    if (st.type !== 'ImportDeclaration' || !st.source.value.startsWith('.')) continue;
    const base = filename.replace(/[^/]+$/, '') + st.source.value;
    for (const ext of ['.ts', '.d.ts', '.gts', '/index.ts', '']) {
      let code: string;
      try {
        code = readFileSync(base + ext, 'utf8');
      } catch {
        continue;
      }
      if (/\.gts$/.test(base + ext)) break;
      try {
        const other: any = babelParse(code, { sourceType: 'module', plugins: ['typescript', 'decorators-legacy'], errorRecovery: true });
        const found = new Map<string, any>();
        for (const o of other.program.body) {
          const d = o.type === 'ExportNamedDeclaration' ? o.declaration : o;
          if (d?.type === 'TSInterfaceDeclaration' || d?.type === 'TSTypeAliasDeclaration') {
            tagSource(d, code);
            found.set(d.id.name, d);
          }
        }
        for (const sp of st.specifiers) {
          const imported = sp.type === 'ImportSpecifier' ? (sp.imported.name ?? sp.imported.value) : null;
          if (imported && found.has(imported) && !interfaces.has(sp.local.name)) interfaces.set(sp.local.name, found.get(imported));
        }
        // Their own references (interface Profile { church: Church }) resolve too.
        for (const [n, d] of found) if (!interfaces.has(n)) interfaces.set(n, d);
      } catch {
        // Not parseable: its types stay unknown.
      }
      break;
    }
  }
  // Helpers made with `helper()` aren't plain functions: they stay as Glimmer.
  const glimmerHelpers = new Set<string>();
  for (const st of ast.program.body) {
    if (st.type !== 'ImportDeclaration' || !st.source.value.startsWith('.')) continue;
    const base = filename.replace(/[^/]+$/, '') + st.source.value;
    for (const ext of ['.ts', '.js', '/index.ts', '/index.js']) {
      try {
        const code = readFileSync(base + ext, 'utf8');
        if (/\bhelper\s*\(/.test(code) && /@ember\/component\/helper/.test(code)) {
          for (const sp of st.specifiers) glimmerHelpers.add(sp.local.name);
        }
        break;
      } catch {
        // Not this extension.
      }
    }
  }
  // Names called as helpers in templates: their imports are marked `pure`.
  const helperNames = new Set<string>();
  // …and so are functions called in getters, which become equations.
  walkAst(ast.program, (n: any) => {
    if (n.type === 'ClassProperty' && n.value && !/Function/.test(n.value.type) && !(n.decorators ?? []).length) {
      walkAst(n.value, (c: any) => {
        if (c.type === 'CallExpression' && c.callee.type === 'Identifier') helperNames.add(c.callee.name);
      });
      return false;
    }
    if (n.type === 'ClassMethod' && n.kind === 'get') {
      walkAst(n.body, (c: any) => {
        if (c.type === 'CallExpression' && c.callee.type === 'Identifier') helperNames.add(c.callee.name);
      });
      return false;
    }
    return true;
  });
  for (const t of tplText) {
    try {
      walkGlimmer(preprocess(t, { mode: 'codemod' }), (n: any) => {
        if ((n.type === 'SubExpression' || (n.type === 'MustacheStatement' && (n.params.length || n.hash.pairs.length))) && n.path.type === 'PathExpression' && n.path.head.type === 'VarHead') helperNames.add(n.path.head.name);
      });
    } catch {
      // Reported when the template is converted.
    }
  }

  for (const st of ast.program.body) {
    if (st.type === 'ImportDeclaration') {
      const drop = DROP_IMPORTS[st.source.value];
      if (drop) {
        const kept = st.specifiers.filter((s: any) => {
          const imported = s.type === 'ImportDefaultSpecifier' ? 'default' : s.type === 'ImportNamespaceSpecifier' ? '*' : s.imported.name;
          return drop !== '*' && !drop.includes(imported);
        });
        if (!kept.length) continue;
        if (kept.length !== st.specifiers.length) {
          const typeKw = st.importKind === 'type' ? 'type ' : '';
          out.push(`import ${typeKw}{ ${kept.map((s: any) => text(s)).join(', ')} } from '${st.source.value}'`);
          continue;
        }
      }
      const local = st.specifiers.map((s: any) => s.local.name);
      const pure = st.importKind !== 'type' && local.some((n: string) => helperNames.has(n));
      out.push(text(st).replace(/;\s*$/, '').replace(/^import\b/, pure ? 'import pure' : 'import'));
      if (pure) notes.push(`\`${local.filter((n: string) => helperNames.has(n)).join('`, `')}\` is called from the template or a getter, so its import is marked \`pure\` (check it has no side effects)`);
      continue;
    }
    const isDefault = st.type === 'ExportDefaultDeclaration';
    const exported = isDefault || st.type === 'ExportNamedDeclaration';
    const d = exported ? st.declaration : st;
    if (d?.type === 'ClassDeclaration' && d.superClass?.name === 'Component') {
      components.push(convertClass(d, { isDefault, exported }));
      continue;
    }
    // `export default <template>…</template>` (a template-only component).
    const tplOf = (e: any): { id: any; sig: any } | null => {
      if (e?.type === 'Identifier' && /^__gxTemplate\d+$/.test(e.name)) return { id: e, sig: null };
      if ((e?.type === 'TSSatisfiesExpression' || e?.type === 'TSAsExpression') && e.expression.type === 'Identifier' && /^__gxTemplate\d+$/.test(e.expression.name)) {
        return { id: e.expression, sig: e.typeAnnotation?.typeParameters?.params?.[0] ?? null };
      }
      return null;
    };
    if (st.type === 'ExpressionStatement' && tplOf(st.expression)) {
      // A bare top-level <template> is the module's default export.
      const { id, sig } = tplOf(st.expression)!;
      components.push(convertTemplateOnly(componentName(filename), Number(id.name.slice(12)), true, true, sig ? signatureArgs(sig) : []));
      continue;
    }
    if (isDefault && tplOf(d)) {
      const { id, sig } = tplOf(d)!;
      const name = componentName(filename);
      components.push(convertTemplateOnly(name, Number(id.name.slice(12)), true, exported, sig ? signatureArgs(sig) : []));
      continue;
    }
    // `const Foo: TOC<Sig> = <template>…</template>`
    if (d?.type === 'VariableDeclaration' && d.declarations.length === 1 && tplOf(d.declarations[0].init)) {
      const decl = d.declarations[0];
      const { id, sig: satisfied } = tplOf(decl.init)!;
      const sig = decl.id.typeAnnotation?.typeAnnotation?.typeParameters?.params?.[0] ?? satisfied;
      const argsList = sig ? signatureArgs(sig) : [];
      templateOnly.set(decl.id.name, components.length);
      components.push(convertTemplateOnly(decl.id.name, Number(id.name.slice(12)), false, exported, argsList));
      continue;
    }
    if (d?.type === 'FunctionDeclaration') {
      // A function declaration becomes a const arrow function (module-level code).
      const params = d.params.map((p: any) => text(p)).join(', ');
      const ret = d.returnType ? text(d.returnType) : '';
      const tp = d.typeParameters ? text(d.typeParameters) : '';
      out.push(`${exported ? 'export ' : ''}const ${d.id.name} = ${d.async ? 'async ' : ''}${tp}(${params})${ret} => ${text(d.body)}`);
      continue;
    }
    if (isDefault && d?.type === 'Identifier' && templateOnly.has(d.name)) {
      const i = templateOnly.get(d.name)!;
      components[i] = components[i].replace(/^(export )?component /, 'export default component ');
      continue;
    }
    if (st.type === 'ExportDefaultDeclaration' || st.type === 'ExportNamedDeclaration' || d) {
      out.push(text(st).replace(/;\s*$/, ''));
    }
  }

  // Drop the interfaces that only described a component's signature.
  const rest = components.join('\n');
  const body = out.filter((line) => {
    const m = /^(?:export\s+)?(?:interface|type)\s+([\w$]+)/.exec(line);
    if (m && usedForSignature.has(m[1]) && generatedSignatures.has(m[1])) return false; // the component declares it
    return !(m && usedForSignature.has(m[1]) && !new RegExp(`\\b${m[1]}\\b`).test(rest) && !/^export/.test(line));
  });
  if (/\bOwner\b/.test(rest) && !body.some((l) => /\bOwner\b/.test(l))) body.unshift("import type Owner from '@ember/owner'");
  const imports = body.filter((l) => l.startsWith('import '));
  const others = body.filter((l) => !l.startsWith('import '));
  const result = [imports.join('\n'), ...others, ...components].filter(Boolean).join('\n\n').replace(/\n{3,}/g, '\n\n');
  let converted = format(result.trim() + '\n', { verify: false }).source;
  // The mechanical fixes (`drop` on submit actions, …) come for free.
  const fixed = fixAll(converted);
  for (const f of fixed.fixed) notes.push(`fixed: ${f.title}`);
  converted = fixed.source;
  return { source: converted, notes };

  // -------------------------------------------------------------------------

  function argShape(a: { optional: boolean; type: string }): Shape {
    const shape = shapeOfType(a.type);
    return a.optional && shape === 'array' ? 'nullable-array' : shape;
  }

  /** Whether a declared type is an array, never one, or can't be told. */
  function shapeOfType(t: string, depth = 0): Shape {
    const parts = splitUnion(t.trim());
    let arrays = 0;
    let nullish = 0;
    for (const raw of parts) {
      const p = raw.trim().replace(/^\(|\)$/g, '');
      if (/^(null|undefined|void)$/.test(p)) nullish++;
      else if (/\[\]$/.test(p) || /^(Readonly)?Array</.test(p) || /^readonly .*\[\]$/.test(p) || /^\[.*\]$/.test(p)) arrays++;
      else if (/^(any|unknown|object|never)$/.test(p) || /^[A-Z]$/.test(p)) return 'unknown';
      else if (/^(string|number|boolean|bigint|symbol|true|false|Date|RegExp|Function|Promise<.*>|Map<.*>|Set<.*>|WeakMap<.*>|Record<.*>|HTMLElement|Element)$/.test(p)) continue;
      else if (/^(['"`]).*\1$/.test(p) || /^-?\d/.test(p) || /^\{[\s\S]*\}$/.test(p) || /=>/.test(p)) continue;
      else {
        // A named type: an interface is an object; a type alias is looked up.
        const name = /^([A-Za-z_$][\w$]*)$/.exec(p)?.[1];
        const decl = name ? interfaces.get(name) : null;
        if (decl?.type === 'TSInterfaceDeclaration') continue;
        if (decl?.type === 'TSTypeAliasDeclaration' && depth < 5) {
          const inner = shapeOfType(text(decl.typeAnnotation), depth + 1);
          if (inner === 'unknown') return 'unknown';
          if (inner !== 'scalar') arrays++;
          if (inner === 'nullable-array') nullish++;
          continue;
        }
        return 'unknown';
      }
    }
    if (!arrays) return 'scalar';
    if (arrays + nullish !== parts.length) return 'unknown';
    return nullish ? 'nullable-array' : 'array';
  }

  function shapeOfValue(v: any): Shape {
    if (!v) return 'unknown';
    switch (v.type) {
      case 'ArrayExpression':
        return 'array';
      case 'StringLiteral':
      case 'NumericLiteral':
      case 'BooleanLiteral':
      case 'NullLiteral':
      case 'TemplateLiteral':
      case 'ObjectExpression':
      case 'ArrowFunctionExpression':
      case 'FunctionExpression':
        return 'scalar';
      case 'NewExpression':
        return v.callee.type === 'Identifier' && /^(Map|Set|Date|WeakMap|URL|RegExp)$/.test(v.callee.name) ? 'scalar' : 'unknown';
      case 'UnaryExpression':
        return v.operator === '!' || v.operator === 'typeof' ? 'scalar' : 'unknown';
      case 'BinaryExpression':
        return /^(===|!==|==|!=|<|>|<=|>=|instanceof|in|-|\*|\/|%)$/.test(v.operator) ? 'scalar' : 'unknown';
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
        return shapeOfType(text(v.typeAnnotation));
      case 'LogicalExpression':
      case 'ConditionalExpression': {
        const sides = v.type === 'LogicalExpression' ? [v.left, v.right] : [v.consequent, v.alternate];
        const shapes = sides.map(shapeOfValue);
        if (shapes.every((x: Shape) => x === 'scalar')) return 'scalar';
        if (shapes.every((x: Shape) => x === 'array')) return 'array';
        return 'unknown';
      }
      case 'CallExpression':
        return v.callee.type === 'MemberExpression' && /^(filter|map|slice|concat|flatMap|sort|toSorted|reverse)$/.test(v.callee.property?.name ?? '') ? 'array' : 'unknown';
      case 'MemberExpression':
        return v.property?.name === 'length' ? 'scalar' : 'unknown';
      default:
        return 'unknown';
    }
  }

  /** Resolves a named type to its declaration's type, dropping `null`/`undefined` (Glimmer paths are null-safe). */
  function resolveType(node: any, depth = 0): any {
    if (!node || depth > 6) return null;
    if (node.type === 'TSParenthesizedType') return resolveType(node.typeAnnotation, depth + 1);
    if (node.type === 'TSUnionType') {
      const rest = node.types.filter((t: any) => !['TSNullKeyword', 'TSUndefinedKeyword', 'TSVoidKeyword'].includes(t.type));
      return rest.length === 1 ? resolveType(rest[0], depth + 1) : null;
    }
    if (node.type === 'TSTypeReference' && node.typeName.type === 'Identifier') {
      const decl = interfaces.get(node.typeName.name);
      if (decl?.type === 'TSTypeAliasDeclaration') return resolveType(decl.typeAnnotation, depth + 1);
      if (decl?.type === 'TSInterfaceDeclaration') return decl;
      return node; // Array<T>, imported types, …
    }
    return node;
  }

  /** The declared type of `property` on `owner`, if it can be read in this file. */
  function propertyType(owner: TypeRef | null, property: string): TypeRef | null {
    const t = resolveType(owner?.node);
    const members = t?.type === 'TSInterfaceDeclaration' ? t.body.body : t?.type === 'TSTypeLiteral' ? t.members : null;
    const m = members?.find((x: any) => x.type === 'TSPropertySignature' && (x.key.name ?? x.key.value) === property);
    if (!m?.typeAnnotation) return null;
    return { node: m.typeAnnotation.typeAnnotation, optional: !!m.optional || !!owner?.optional };
  }

  /** The element type of an array type. */
  function elementType(list: TypeRef | null): TypeRef | null {
    const t = resolveType(list?.node);
    if (t?.type === 'TSArrayType') return { node: t.elementType, optional: false };
    if (t?.type === 'TSTypeReference' && /^(Readonly)?Array$/.test(t.typeName.name) && t.typeParameters?.params?.[0]) return { node: t.typeParameters.params[0], optional: false };
    if (t?.type === 'TSTypeOperator' && t.typeAnnotation?.type === 'TSArrayType') return { node: t.typeAnnotation.elementType, optional: false };
    return null;
  }

  function shapeOfRef(r: TypeRef | null): Shape {
    if (!r) return 'unknown';
    if (r.node === NUMBER) return 'scalar';
    const shape = shapeOfType(text(r.node));
    return r.optional && shape === 'array' ? 'nullable-array' : shape;
  }

  function signatureArgs(sigType: any): { name: string; optional: boolean; type: string; node?: any }[] {
    // `Component<Sig>`: Sig is an interface/type with `Args`, or the args directly.
    const resolve = (t: any): any => {
      if (t?.type === 'TSTypeReference' && interfaces.has(t.typeName.name)) {
        usedForSignature.add(t.typeName.name);
        const decl = interfaces.get(t.typeName.name);
        return decl.type === 'TSInterfaceDeclaration' ? { members: decl.body.body } : resolve(decl.typeAnnotation);
      }
      if (t?.type === 'TSTypeLiteral') return { members: t.members };
      return null;
    };
    const sig = resolve(sigType);
    if (!sig) return [];
    const argsProp = sig.members.find((m: any) => m.key?.name === 'Args');
    const argsType = argsProp ? resolve(argsProp.typeAnnotation.typeAnnotation) : sig.members.some((m: any) => ['Blocks', 'Element'].includes(m.key?.name)) ? null : sig;
    if (sig.members.some((m: any) => m.key?.name === 'Blocks' || m.key?.name === 'Element')) {
      notes.push('the signature\'s `Blocks` and `Element` are inferred by EmberScript from the template; check they match');
    }
    if (!argsType) return [];
    return argsType.members
      .filter((m: any) => m.type === 'TSPropertySignature')
      .map((m: any) => ({ name: m.key.name ?? m.key.value, optional: !!m.optional, type: m.typeAnnotation ? text(m.typeAnnotation.typeAnnotation) : 'unknown', node: m.typeAnnotation?.typeAnnotation ?? null }));
  }

  function convertClass(cls: any, { isDefault, exported }: { isDefault: boolean; exported: boolean }): string {
    const name = cls.id?.name ?? componentName(filename);
    generatedSignatures.add(`${name}Signature`);
    const sigType = cls.superTypeParameters?.params?.[0];
    const args = sigType ? signatureArgs(sigType) : [];
    const members: Member[] = [];
    const raw: string[] = [];
    const kinds = new Map<string, Kind>();
    const rename = new Map<string, string>();
    const tracked = new Map<string, any>(); // name → class property
    const pendingFlags = new Map<string, string>(); // tracked flag → action
    let template: number | null = null;
    const linked = new Map<string, string>(); // source → initial expression from the constructor
    const plainFields = new Set<string>();
    const plainSources = new Set<string>();
    let fnShadow = new Map<string, string>(); // renamed locals of the function being converted

    // First pass: what each member is.
    for (const m of cls.body.body) {
      const key = m.key?.name;
      if (!key) continue;
      if (m.type === 'ClassMethod' && /^__gxTemplate\d+$/.test(key)) {
        template = Number(key.slice(12));
        continue;
      }
      const decorators = (m.decorators ?? []).map((d: any) => text(d.expression));
      if (decorators.some((d: string) => /^(service|inject)\b/.test(d))) kinds.set(key, 'service');
      else if (decorators.includes('tracked')) {
        kinds.set(key, 'source');
        tracked.set(key, m);
      } else if (m.type === 'ClassMethod' && m.kind === 'get') kinds.set(key, 'equation');
      else if (m.type === 'ClassMethod' && m.kind === 'method' && key !== 'constructor' && key !== 'willDestroy') kinds.set(key, isImperative(m.body) ? 'action' : 'fn');
      else if (m.type === 'ClassProperty' && /ArrowFunctionExpression|FunctionExpression/.test(m.value?.type ?? '')) kinds.set(key, isImperative(m.value.body) ? 'action' : 'fn');
      else if (m.type === 'ClassProperty' && !m.static && !m.declare && m.value && usesThis(m.value)) {
        // `id = guidFor(this)`, `data = trackedFunction(this, …)`: kept as written, used by name.
        kinds.set(key, 'raw');
      } else if (m.type === 'ClassProperty' && !m.static && !m.declare) {
        // A plain field: a source if anything writes it, else a constant equation.
        if (writesTo(key)) {
          kinds.set(key, 'source');
          tracked.set(key, m);
          plainSources.add(key);
        } else kinds.set(key, 'equation');
        plainFields.add(key);
      }
      if (RESERVED.has(key) && kinds.has(key)) rename.set(key, `${key}Service`);
    }
    // A method that calls an action is one too.
    for (let changed = true; changed; ) {
      changed = false;
      for (const m of cls.body.body) {
        const key = m.key?.name;
        if (kinds.get(key) !== 'fn') continue;
        const body = m.type === 'ClassMethod' ? m.body : m.value?.body;
        let calls = false;
        walkAst(body, (n: any) => {
          if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.callee.object.type === 'ThisExpression' && kinds.get(n.callee.property.name) === 'action') calls = true;
          return !calls;
        });
        if (calls) {
          kinds.set(key, 'action');
          changed = true;
        }
      }
    }
    if (plainSources.size) notes.push(`plain fields that are written (${[...plainSources].map((n) => `\`${n}\``).join(', ')}) are now sources, so the screen follows them`);
    // `this.flag = true; try { … } finally { this.flag = false }` → pending(action).
    for (const m of cls.body.body) {
      const key = m.key?.name;
      const fnBody = m.type === 'ClassMethod' ? m.body : m.value?.body;
      if (kinds.get(key) !== 'action' || fnBody?.type !== 'BlockStatement') continue;
      const flag = loadingFlag(fnBody);
      if (flag && tracked.has(flag) && assignmentsOf(flag) === 2) {
        pendingFlags.set(flag, key);
        notes.push(`\`${flag}\` was a loading flag for \`${key}\`: it is now \`pending(${key})\``);
      }
    }
    for (const flag of pendingFlags.keys()) kinds.delete(flag);
    const ctor = cls.body.body.find((m: any) => m.type === 'ClassMethod' && m.kind === 'constructor');
    // `this.args.x ?? fallback` everywhere `x` is read (with one fallback, and
    // no bare `@x` in the template) becomes a declared default.
    const argDefaults = new Map<string, string>();
    {
      const uses = new Map<string, { fallbacks: Set<string>; bare: number }>();
      walkAst(cls, (n: any, parent: any) => {
        if (n.type === 'MemberExpression' && n.object.type === 'MemberExpression' && n.object.object.type === 'ThisExpression' && n.object.property.name === 'args' && !n.computed) {
          const u = uses.get(n.property.name) ?? { fallbacks: new Set(), bare: 0 };
          uses.set(n.property.name, u);
          const right = parent?.type === 'LogicalExpression' && parent.operator === '??' && parent.left === n ? parent.right : null;
          if (right && !usesThisOrArgs(right)) u.fallbacks.add(text(right));
          else u.bare++;
        }
      });
      const tpl = template !== null ? tplText[template] : '';
      for (const a of args) {
        const u = uses.get(a.name);
        if (!u || u.bare || u.fallbacks.size !== 1) continue;
        if (new RegExp(`@${a.name}(?![\\w$])`).test(tpl)) continue;
        argDefaults.set(a.name, [...u.fallbacks][0]);
      }
    }
    const ctorConverted: any[] = [];
    const ctorRest = ctor ? constructorCopies(ctor) : false;

    // Second pass: emit.
    for (const m of cls.body.body) {
      const key: string | undefined = m.key?.name;
      if (!key || (m.type === 'ClassMethod' && /^__gxTemplate\d+$/.test(key))) continue;
      if (pendingFlags.has(key)) continue;
      const nm = rename.get(key) ?? key;
      const kind = kinds.get(key);
      if (key === 'constructor') {
        if (ctorRest) {
          // Keep what wasn't converted to linked sources.
          let t = text(m);
          for (const st of [...ctorConverted].sort((a, b) => b.start - a.start)) t = t.slice(0, st.start - m.start) + t.slice(st.end - m.start);
          raw.push(t.replace(/\n\s*\n(\s*\n)+/g, '\n\n'));
          notes.push('the constructor does more than copy arguments: it is kept in `class { … }`; consider sources and effects');
        }
        continue;
      }
      if (kind === 'service') {
        const dec = m.decorators.map((d: any) => d.expression).find((e: any) => /^(service|inject)\b/.test(text(e)));
        const reg = dec?.type === 'CallExpression' && dec.arguments[0]?.type === 'StringLiteral' ? dec.arguments[0].value : key;
        const type = m.typeAnnotation ? text(m.typeAnnotation.typeAnnotation) : 'unknown';
        members.push({ name: nm, kind, text: `service ${nm}: ${type}${reg !== nm ? ` = '${reg}'` : ''}` });
        if (nm !== key) notes.push(`the \`${key}\` service is \`${nm}\` (\`${key}\` is reserved in .gx)`);
        continue;
      }
      if (kind === 'source') {
        const type = m.typeAnnotation ? `: ${text(m.typeAnnotation.typeAnnotation)}` : '';
        const init = m.value ? rewriteJs(m.value, false) : 'undefined';
        const l = linked.get(key);
        if (l) members.push({ name: nm, kind, text: `source ${nm}${type} = ${l}` });
        else members.push({ name: nm, kind, text: `source ${nm}${type} := ${init.replace(/\n/g, '\n')}` });
        continue;
      }
      if (kind === 'equation' && m.type === 'ClassProperty') {
        const type = m.typeAnnotation ? `: ${text(m.typeAnnotation.typeAnnotation)}` : '';
        members.push({ name: nm, kind, text: `${nm}${type} = ${m.value ? rewriteJs(m.value, false) : 'undefined'}` });
        continue;
      }
      if (kind === 'equation') {
        const type = m.returnType ? `: ${text(m.returnType.typeAnnotation)}` : '';
        const stmts = m.body.body;
        fnShadow = shadowsIn(m.body);
        const expr = stmts.length === 1 && stmts[0].type === 'ReturnStatement' && stmts[0].argument ? rewriteJs(stmts[0].argument, false) : `(() => ${rewriteJs(m.body, false)})()`;
        fnShadow = new Map();
        members.push({ name: nm, kind, text: `${nm}${type} = ${expr}` });
        continue;
      }
      if (kind === 'action' || kind === 'fn') {
        const fn = m.type === 'ClassMethod' ? m : m.value;
        const params = fn.params.map((p: any) => text(p)).join(', ');
        if (kind === 'fn') {
          fnShadow = shadowsIn(fn.body, fn.params);
          const fnParams = renameIn(params);
          const ret = fn.returnType ? text(fn.returnType) : '';
          const body = fn.body.type === 'BlockStatement' ? rewriteJs(fn.body, false) : rewriteJs(fn.body, false);
          fnShadow = new Map();
          members.push({ name: nm, kind: 'equation', text: `${nm} = (${fnParams})${ret} => ${body}` });
          continue;
        }
        members.push({ name: nm, kind, text: actionText(nm, params, fn.body, pendingFlagFor(key), fn.params) });
        continue;
      }
      // Anything else stays as written.
      raw.push(text(m));
      if (kind === 'raw') notes.push(`\`${key}\` is initialised from \`this\`, so it stays in \`class { … }\` (the component refers to it by name)`);
    }
    if (raw.length) notes.push(`${raw.length} class member(s) kept as written in \`class { … }\``);

    const head = `${exported ? (isDefault ? 'export default ' : 'export ') : ''}component ${name}${args.length ? `(${args.map((a) => (argDefaults.has(a.name) ? `@${a.name}: ${a.type} = ${argDefaults.get(a.name)}` : `@${a.name}${a.optional ? '?' : ''}: ${a.type}`)).join(', ')})` : '()'} {`;
    if (argDefaults.size) notes.push(`argument fallbacks became defaults: ${[...argDefaults].map(([n, d]) => `\`@${n} = ${d}\``).join(', ')}`);
    // Members of the same kind (services, sources) sit together; others get a blank line.
    const parts: string[] = [];
    members.forEach((m, i) => {
      const prev = members[i - 1];
      const oneLine = !m.text.includes('\n') && prev && !prev.text.includes('\n') && prev.kind === m.kind;
      if (oneLine) parts[parts.length - 1] += `\n${m.text}`;
      else parts.push(m.text);
    });
    if (raw.length) parts.push(`class {\n${raw.join('\n\n')}\n}`);
    const arity = new Map<string, number>(moduleArity);
    for (const m of cls.body.body) {
      const fn = m.type === 'ClassMethod' ? m : m.value?.params ? m.value : null;
      if (m.key?.name && fn?.params) arity.set(m.key.name, fn.params.length);
    }
    // What each member and argument is, for `{{#if}}` conditions.
    const shapes = new Map<string, Shape>(args.map((a) => [`@${a.name}`, argShape(a)]));
    for (const m of cls.body.body) {
      const key = m.key?.name;
      if (!key) continue;
      const kind = kinds.get(key);
      if (pendingFlags.has(key)) shapes.set(key, 'scalar');
      else if (kind === 'service' || kind === 'action' || kind === 'fn') shapes.set(key, 'scalar');
      else if (m.type === 'ClassProperty') shapes.set(key, m.typeAnnotation ? shapeOfType(text(m.typeAnnotation.typeAnnotation)) : shapeOfValue(m.value));
      else if (m.type === 'ClassMethod' && m.kind === 'get') {
        // Without a return type: what every `return` gives.
        const rets: any[] = [];
        walkAst(m.body, (n: any) => {
          if (n.type === 'ReturnStatement') rets.push(n.argument);
          return !/Function/.test(n.type);
        });
        const each = rets.map(shapeOfValue);
        const inferred: Shape = !each.length ? 'unknown' : each.every((x) => x === 'scalar') ? 'scalar' : each.every((x) => x === 'array') ? 'array' : 'unknown';
        shapes.set(key, m.returnType ? shapeOfType(text(m.returnType.typeAnnotation)) : inferred);
      }
    }
    for (const flag of pendingFlags.keys()) shapes.set(flag, 'scalar');
    // Declared types, to look into properties (`{{#if this.user.photos}}`).
    const types = new Map<string, TypeRef>(args.filter((a) => a.node).map((a) => [`@${a.name}`, { node: a.node, optional: a.optional }]));
    for (const m of cls.body.body) {
      const key = m.key?.name;
      if (!key) continue;
      const node = m.type === 'ClassProperty' ? m.typeAnnotation?.typeAnnotation : m.type === 'ClassMethod' && m.kind === 'get' ? m.returnType?.typeAnnotation : null;
      if (node) types.set(key, { node, optional: false });
    }
    if (template !== null) parts.push(`<template>\n${convertTemplate(tplText[template], { kinds, rename, pendingFlags, arity, shapes, types })}\n</template>`);
    else notes.push('no <template> found');
    return `${head}\n${parts.join('\n\n')}\n}`;

    // --- helpers for this class ---

    function pendingFlagFor(action: string): string | null {
      for (const [flag, a] of pendingFlags) if (a === action) return flag;
      return null;
    }

    function assignmentsOf(flag: string): number {
      let n = 0;
      walkAst(cls, (node: any) => {
        if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression' && node.left.object.type === 'ThisExpression' && node.left.property.name === flag) n++;
      });
      return n;
    }

    function constructorCopies(ctor: any): boolean {
      // `this.x = this.args.y` (optionally under `if (this.args.y)`) → linked sources.
      let rest = false;
      const argsParam = ctor.params[1]?.type === 'Identifier' ? ctor.params[1].name : ctor.params[1]?.left?.name;
      const fromArgs = (t: string) => (argsParam ? t.replace(new RegExp(`\\b${argsParam}\\.([A-Za-z_$][\\w$]*)`, 'g'), '@$1') : t);
      for (const st of ctor.body.body) {
        if (st.type === 'ExpressionStatement' && st.expression.type === 'CallExpression' && st.expression.callee.type === 'Super') continue;
        const copy = (s: any, guarded: any) => {
          const e = s?.type === 'ExpressionStatement' ? s.expression : null;
          if (e?.type !== 'AssignmentExpression' || e.operator !== '=' || e.left.type !== 'MemberExpression' || e.left.object.type !== 'ThisExpression') return false;
          const target = e.left.property.name;
          const m = tracked.get(target);
          if (!m) return false;
          const value = fromArgs(rewriteJs(e.right, false));
          const init = m.value ? rewriteJs(m.value, false) : null;
          // A copy of something other than arguments stays a plain initial value.
          if (!value.includes('@')) return false;
          // Under `if (cond)`: the condition decides, as in the constructor.
          const cond = guarded ? fromArgs(rewriteJs(guarded, false)) : null;
          linked.set(target, cond ? `${cond} ? ${value} : ${init ?? 'undefined'}` : value);
          notes.push(`\`${target}\` was copied from an argument in the constructor: it now follows it (\`source ${target} = …\`)`);
          return true;
        };
        if (copy(st, null)) {
          ctorConverted.push(st);
          continue;
        }
        if (st.type === 'IfStatement' && !st.alternate) {
          const inner = st.consequent.type === 'BlockStatement' && st.consequent.body.length === 1 ? st.consequent.body[0] : st.consequent;
          if (copy(inner, st.test)) {
            ctorConverted.push(st);
            continue;
          }
        }
        rest = true;
      }
      return rest;
    }

    function actionText(nm: string, params: string, body: any, flag: string | null, paramNodes: any[] = []): string {
      fnShadow = shadowsIn(body, paramNodes);
      params = renameIn(params);
      try {
        return actionTextInner(nm, params, body, flag);
      } finally {
        fnShadow = new Map();
      }
    }

    function shadowsIn(body: any, params: any[] = []): Map<string, string> {
      const m = new Map<string, string>();
      const add = (names: string[]) => {
        for (const n of names) if (kinds.has(n)) m.set(n, `${n}Value`);
      };
      for (const p of params) add(patternNames(p));
      walkAst(body, (n: any) => {
        if (n.type === 'VariableDeclarator') add(patternNames(n.id));
        if (n.type === 'CatchClause' && n.param) add(patternNames(n.param));
        if (/Function/.test(n.type) && n !== body) for (const p of n.params) add(patternNames(p));
      });
      return m;
    }

    function actionTextInner(nm: string, params: string, body: any, flag: string | null): string {
      let stmts = body.type === 'BlockStatement' ? body.body : null;
      if (!stmts) return `action ${nm}(${params}) {\n${rewriteJs(body, true)}\n}`;
      let catchPart = '';
      if (flag) {
        // Drop `this.flag = true` and the `finally`'s `this.flag = false`; a
        // trailing try/catch becomes the action's catch.
        stmts = stmts.filter((s: any) => !isFlagWrite(s, flag));
        const lastSt = stmts[stmts.length - 1];
        if (lastSt?.type === 'TryStatement') {
          const fin = (lastSt.finalizer?.body ?? []).filter((s: any) => !isFlagWrite(s, flag));
          const before = stmts.slice(0, -1).map((s: any) => rewriteJs(s, true));
          const inner = lastSt.block.body.map((s: any) => rewriteJs(s, true));
          const finText = fin.length ? `\n} finally {\n${fin.map((s: any) => rewriteJs(s, true)).join('\n')}` : '';
          if (!lastSt.handler && !fin.length) return `action ${nm}(${params}) {\n${[...before, ...inner].join('\n')}\n}`;
          const declaredBefore = new Set<string>();
          for (const st of stmts.slice(0, -1)) walkAst(st, (n: any) => {
            if (n.type === 'VariableDeclarator') for (const nm2 of patternNames(n.id)) declaredBefore.add(nm2);
            return !/Function/.test(n.type);
          });
          const handlerText = lastSt.handler ? text(lastSt.handler.body) : '';
          const usesLocals = [...declaredBefore].some((d) => new RegExp(`\\b${d}\\b`).test(handlerText));
          if (lastSt.handler && !fin.length && !usesLocals) {
            const param = lastSt.handler.param ? ` (${renameIn(catchName(lastSt.handler.param))})` : '';
            catchPart = ` catch${param} {\n${lastSt.handler.body.body.map((s: any) => rewriteJs(s, true)).join('\n')}\n}`;
            return `action ${nm}(${params}) {\n${[...before, ...inner].join('\n')}\n}${catchPart}`;
          }
          const handler = lastSt.handler ? `\n} catch${lastSt.handler.param ? ` (${renameIn(text(lastSt.handler.param))})` : ''} {\n${lastSt.handler.body.body.map((s: any) => rewriteJs(s, true)).join('\n')}` : '';
          return `action ${nm}(${params}) {\n${[...before, `try {\n${inner.join('\n')}${handler}${finText}\n}`].join('\n')}\n}`;
        }
      }
      return `action ${nm}(${params}) {\n${stmts.map((s: any) => rewriteJs(s, true)).join('\n')}\n}${catchPart}`;
    }

    /** Renames shadowing names in a parameter list's text. */
    function renameIn(t: string): string {
      for (const [from, to] of fnShadow) t = t.replace(new RegExp(`(^|[^\\w$.])${from}(?![\\w$])`, 'g'), `$1${to}`);
      return t;
    }

    function catchName(p: any): string {
      if (p.type === 'Identifier') return p.name;
      notes.push('a destructured catch parameter was replaced with `error`');
      return 'error';
    }

    function isFlagWrite(s: any, flag: string): boolean {
      const e = s?.type === 'ExpressionStatement' ? s.expression : null;
      return e?.type === 'AssignmentExpression' && e.left.type === 'MemberExpression' && e.left.object.type === 'ThisExpression' && e.left.property.name === flag;
    }

    /**
     * Rewrites `this.args.x` → `@x`, `this.x` → `x`, `this.x = v` → `x := v`
     * (and `+=`, `++`), and loading flags → `pending(action)`.
     */
    function rewriteJs(node: any, imperative: boolean, inherited?: Map<string, string>): string {
      const edits: { start: number; end: number; text: string }[] = [];
      // A local named like a member would shadow it once `this.` is gone: rename it.
      const shadow = new Map<string, string>(inherited ?? fnShadow);
      walkAst(node, (n: any) => {
        if (n.type === 'VariableDeclarator') for (const v of patternNames(n.id)) if (kinds.has(v) && !shadow.has(v)) shadow.set(v, `${v}Value`);
      });
      walkAst(node, (n: any, parent: any) => {
        if (n.type === 'LogicalExpression' && n.operator === '??' && n.left.type === 'MemberExpression' && n.left.object.type === 'MemberExpression' && n.left.object.object.type === 'ThisExpression' && n.left.object.property.name === 'args' && argDefaults.has(n.left.property.name)) {
          edits.push({ start: n.start, end: n.end, text: `@${n.left.property.name}` });
          return false;
        }
        // `const { a, b } = this.args` → `const { a, b } = { a: @a, b: @b }`
        if (n.type === 'VariableDeclarator' && n.id.type === 'ObjectPattern' && n.init?.type === 'MemberExpression' && n.init.object.type === 'ThisExpression' && n.init.property.name === 'args') {
          const keys = n.id.properties.filter((p: any) => p.type === 'ObjectProperty').map((p: any) => p.key.name ?? p.key.value);
          edits.push({ start: n.init.start, end: n.init.end, text: `{ ${keys.map((k: string) => `${k}: @${k}`).join(', ')} }` });
        }
        if (n.type === 'Identifier' && shadow.has(n.name)) {
          const isKey = parent && ((parent.type === 'MemberExpression' && parent.property === n && !parent.computed) || (parent.type === 'ObjectProperty' && parent.key === n && !parent.shorthand));
          // An identifier's span includes its type annotation: rename the name only.
          const end = n.start + n.name.length;
          if (!isKey) edits.push({ start: n.start, end, text: parent?.type === 'ObjectProperty' && parent.shorthand ? `${n.name}: ${shadow.get(n.name)}` : shadow.get(n.name)! });
          return false;
        }
        if (n.type === 'MemberExpression' && n.object.type === 'MemberExpression' && n.object.object.type === 'ThisExpression' && n.object.property.name === 'args' && !n.computed) {
          edits.push({ start: n.start, end: n.end, text: `@${n.property.name}` });
          return false;
        }
        if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' && n.left.object.type === 'ThisExpression' && kinds.get(n.left.property.name) === 'source') {
          const nm = rename.get(n.left.property.name) ?? n.left.property.name;
          const right = rewriteJs(n.right, imperative, shadow);
          const op = n.operator === '=' ? '' : `${nm} ${n.operator.slice(0, -1)} `;
          edits.push({ start: n.start, end: n.end, text: `${nm} := ${op}${op && !/^[\w$.]+$/.test(right) ? `(${right})` : right}` });
          return false;
        }
        if (n.type === 'UpdateExpression' && n.argument.type === 'MemberExpression' && n.argument.object.type === 'ThisExpression' && kinds.get(n.argument.property.name) === 'source') {
          const nm = rename.get(n.argument.property.name) ?? n.argument.property.name;
          edits.push({ start: n.start, end: n.end, text: `${nm} := ${nm} ${n.operator === '++' ? '+' : '-'} 1` });
          return false;
        }
        if (n.type === 'MemberExpression' && n.object.type === 'ThisExpression' && !n.computed) {
          const key = n.property.name;
          if (pendingFlags.has(key)) {
            edits.push({ start: n.start, end: n.end, text: `pending(${pendingFlags.get(key)})` });
            return false;
          }
          if (kinds.has(key)) {
            edits.push({ start: n.start, end: n.end, text: rename.get(key) ?? key });
            return false;
          }
        }
        void parent;
        return true;
      });
      edits.sort((a, b) => b.start - a.start);
      for (let i = edits.length - 1; i > 0; i--) if (edits[i].start === edits[i - 1].start) edits.splice(i, 1);
      let t = js.slice(node.start, node.end);
      for (const e of edits) t = t.slice(0, e.start - node.start) + e.text + t.slice(e.end - node.start);
      let usesThis = false;
      walkAst(node, (n: any) => {
        if (n.type === 'ThisExpression') usesThis = true;
        return !usesThis;
      });
      const covered = edits.length && !/\bthis\s*[.[]/.test(t.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, ''));
      if (usesThis && !covered) notes.push(`\`this\` is still used in: ${t.split('\n')[0].trim().slice(0, 60)}…`);
      return t;
    }

    function usesThisOrArgs(node: any): boolean {
      let yes = false;
      walkAst(node, (n: any) => {
        if (n.type === 'ThisExpression') yes = true;
        return !yes;
      });
      return yes;
    }

    function usesThis(node: any): boolean {
      let yes = false;
      walkAst(node, (n: any) => {
        if (n.type === 'ThisExpression') yes = true;
        return !yes && n.type !== 'FunctionExpression';
      });
      return yes;
    }

    function writesTo(name: string): boolean {
      let yes = false;
      walkAst(cls, (n: any) => {
        const t = n.type === 'AssignmentExpression' ? n.left : n.type === 'UpdateExpression' ? n.argument : null;
        if (t?.type === 'MemberExpression' && t.object.type === 'ThisExpression' && t.property.name === name) yes = true;
        return !yes;
      });
      return yes;
    }

    function isImperative(body: any): boolean {
      let yes = false;
      walkAst(body, (n: any) => {
        if (n.type === 'AwaitExpression') yes = true;
        if ((n.type === 'AssignmentExpression' || n.type === 'UpdateExpression') && (n.left ?? n.argument)?.type === 'MemberExpression' && (n.left ?? n.argument).object.type === 'ThisExpression') yes = true;
        if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.callee.object.type === 'MemberExpression' && n.callee.object.object.type === 'ThisExpression' && kinds.get(n.callee.object.property.name) === 'service') yes = true;
        return !yes;
      });
      return yes;
    }
  }

  function convertTemplateOnly(name: string, index: number, isDefault: boolean, exported: boolean, args: { name: string; optional: boolean; type: string; node?: any }[] = []): string {
    generatedSignatures.add(`${name}Signature`);
    const shapes = new Map<string, Shape>(args.map((a) => [`@${a.name}`, argShape(a)]));
    const types = new Map<string, TypeRef>(args.filter((a) => a.node).map((a) => [`@${a.name}`, { node: a.node, optional: a.optional }]));
    const tpl = convertTemplate(tplText[index], { kinds: new Map(), rename: new Map(), pendingFlags: new Map(), arity: moduleArity, shapes, types });
    // Arguments used but not declared get `unknown`.
    const used = new Set([...tpl.matchAll(/@([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
    for (const a of args) used.delete(a.name);
    const all = [...args, ...[...used].map((n) => ({ name: n, optional: true, type: 'unknown' }))];
    if (used.size) notes.push(`\`${name}\`: ${[...used].map((u) => `@${u}`).join(', ')} typed \`unknown\`; give them types`);
    const head = `${exported ? (isDefault ? 'export default ' : 'export ') : ''}component ${name}(${all.map((a) => `@${a.name}${a.optional ? '?' : ''}: ${a.type}`).join(', ')}) {`;
    return `${head}\n<template>\n${tpl}\n</template>\n}`;
  }

  function convertTemplate(src: string, ctx: { kinds: Map<string, Kind>; rename: Map<string, string>; pendingFlags: Map<string, string>; arity: Map<string, number>; shapes: Map<string, Shape>; types: Map<string, TypeRef> }): string {
    let tpl: any;
    try {
      tpl = preprocess(src, { mode: 'codemod' });
    } catch (e) {
      notes.push(`the template didn't parse as Glimmer (${(e as Error).message.split('\n')[0]}); it is kept as raw Glimmer`);
      return `{{!-- TODO: convert --}}\n${src}`;
    }
    let arrayChecks = 0;
    const lines = src.split('\n');
    const original = (loc: any) => {
      const s = loc.start;
      const e = loc.end;
      if (s.line === e.line) return lines[s.line - 1].slice(s.column, e.column);
      return [lines[s.line - 1].slice(s.column), ...lines.slice(s.line, e.line - 1), lines[e.line - 1].slice(0, e.column)].join('\n');
    };
    const locals: string[][] = [];
    const localTypes: Map<string, TypeRef | null>[] = [];
    const localType = (n: string): TypeRef | null => {
      for (let i = localTypes.length - 1; i >= 0; i--) if (localTypes[i].has(n)) return localTypes[i].get(n)!;
      return null;
    };
    const typeOfPath = (p: any): TypeRef | null => {
      let t: TypeRef | null;
      let tail: string[];
      if (p.head.type === 'ThisHead') {
        t = ctx.types.get(p.tail[0]) ?? null;
        tail = p.tail.slice(1);
      } else if (p.head.type === 'AtHead') {
        t = ctx.types.get(`@${p.head.name.replace(/^@/, '')}`) ?? null;
        tail = p.tail;
      } else {
        t = localType(p.head.name);
        tail = p.tail;
      }
      for (const seg of tail) t = t ? propertyType(t, seg) : null;
      return t;
    };
    const isLocal = (n: string) => locals.some((l) => l.includes(n));

    const path = (p: any, nullSafe = true): string => {
      const head = p.head;
      let base: string;
      if (head.type === 'ThisHead') {
        const [first, ...tail] = p.tail;
        if (first === undefined) {
          notes.push('a bare `{{this}}` in the template needs converting by hand');
          return 'this';
        }
        if (ctx.pendingFlags.has(first)) base = `pending(${ctx.pendingFlags.get(first)})`;
        else base = ctx.rename.get(first) ?? first;
        return join(base, tail, nullSafe);
      }
      if (head.type === 'AtHead') base = `@${head.name.replace(/^@/, '')}`;
      else base = head.name;
      return join(base, p.tail, nullSafe, isLocal(base));
    };
    // Glimmer paths are null-safe; so are these, except a block variable's own properties.
    const join = (base: string, tail: string[], nullSafe: boolean, local = false) =>
      tail.reduce((acc, seg, i) => {
        const safe = nullSafe && !(local && i === 0);
        return /^\d+$/.test(seg) ? `${acc}${safe ? '?.' : ''}[${seg}]` : `${acc}${safe ? '?.' : '.'}${seg}`;
      }, base);

    const BIN: Record<string, string> = { eq: '===', neq: '!==', gt: '>', gte: '>=', lt: '<', lte: '<=' };

    // A condition, keeping Glimmer's truthiness (an empty array is false):
    // `items.length` for arrays, as is for values that can't be arrays, and
    // `nonEmpty(x)` where it can't be told.
    const shapeOfPath = (p: any): Shape => {
      if (p.head.type === 'ThisHead' && p.tail.length === 1) return ctx.shapes.get(p.tail[0]) ?? 'unknown';
      if (p.head.type === 'AtHead' && p.tail.length === 0) return ctx.shapes.get(`@${p.head.name.replace(/^@/, '')}`) ?? 'unknown';
      // `.length` is a number; anything else from its declared type, if known.
      if (p.tail[p.tail.length - 1] === 'length') return 'scalar';
      if (p.head.type === 'VarHead' && p.tail.length === 0 && localType(p.head.name)?.node === NUMBER) return 'scalar';
      return shapeOfRef(typeOfPath(p));
    };
    const cond = (e: any): string => {
      if (e.type === 'PathExpression') {
        const p = path(e);
        switch (shapeOfPath(e)) {
          case 'scalar':
            return p;
          case 'array':
            return `${p}.length`;
          case 'nullable-array':
            return `${p}?.length`;
          default:
            arrayChecks++;
            return `nonEmpty(${p})`;
        }
      }
      if (e.type === 'SubExpression' && e.path.type === 'PathExpression' && e.path.head.type === 'VarHead' && e.path.tail.length === 0) {
        const name = e.path.head.name;
        if (name === 'not' && e.params.length === 1) {
          const c = cond(e.params[0]);
          return `!${/^[\w$.?@]+$/.test(c) ? c : `(${c})`}`;
        }
        if ((name === 'and' || name === 'or') && e.params.length >= 2) return `(${e.params.map(cond).join(name === 'and' ? ' && ' : ' || ')})`;
        if (BIN[name] || name === 'has-block') return expr(e);
        if (name === 'if' || name === 'unless') return expr(e);
        arrayChecks++;
        return `nonEmpty(${unwrap(expr(e))})`;
      }
      return expr(e);
    };
    const expr = (e: any): string => {
      switch (e.type) {
        case 'PathExpression':
          return path(e);
        case 'StringLiteral':
          return JSON.stringify(e.value).replace(/^"(.*)"$/, (_, s) => (s.includes("'") ? `"${s}"` : `'${s.replace(/\\"/g, '"')}'`));
        case 'NumberLiteral':
        case 'BooleanLiteral':
          return String(e.value);
        case 'NullLiteral':
          return 'null';
        case 'UndefinedLiteral':
          return 'undefined';
        case 'SubExpression':
          return call(e, true);
        default:
          return original(e.loc);
      }
    };
    const call = (e: any, sub: boolean): string => {
      const name = e.path.type === 'PathExpression' && e.path.head.type === 'VarHead' && e.path.tail.length === 0 ? e.path.head.name : null;
      const ps = e.params.map(expr);
      if (name && /-/.test(name) && name !== 'has-block') {
        notes.push(`\`(${name} …)\` is a resolver-looked-up helper: import it and call it, or keep it as raw Glimmer`);
      }
      const hash = e.hash.pairs.map((p: any) => `${p.key}: ${expr(p.value)}`);
      const wrap = (s: string) => (sub ? `(${s})` : s);
      if (name && BIN[name] && ps.length === 2) return wrap(`${ps[0]} ${BIN[name]} ${ps[1]}`);
      if (name === 'not' && ps.length === 1) return `!${/^[\w$.?@]+$/.test(ps[0]) ? ps[0] : `(${ps[0]})`}`;
      if (name === 'and' || name === 'or') return wrap(ps.join(name === 'and' ? ' && ' : ' || '));
      if ((name === 'if' || name === 'unless') && ps.length >= 2) {
        const c0 = cond(e.params[0]);
        const c = name === 'if' ? c0 : `!(${c0})`;
        return wrap(`${c} ? ${ps[1]} : ${ps[2] ?? "''"}`);
      }
      if (name === 'concat') return `\`${e.params.map((p: any) => (p.type === 'StringLiteral' ? p.value.replace(/[`$\\]/g, '\\$&') : `\${${expr(p)}}`)).join('')}\``;
      if (name === 'array') return `[${ps.join(', ')}]`;
      if (name === 'hash') return `{ ${hash.join(', ')} }`;
      if (name === 'fn' && ps.length >= 1) {
        // `(fn f a)`: f with `a` bound. Extra arguments (an event) aren't passed on;
        // TypeScript says so if f needs them.
        const [f, ...bound] = ps;
        const target = e.params[0].type === 'PathExpression' ? (e.params[0].head.type === 'ThisHead' ? e.params[0].tail[0] : e.params[0].tail.length === 0 ? e.params[0].head.name : null) : null;
        const extra = Math.max(0, (target ? ctx.arity.get(target) ?? 0 : 0) - bound.length);
        const rest = Array.from({ length: extra }, (_, i) => `a${i}: any`);
        return `(${rest.join(', ')}) => ${f}(${[...bound, ...rest.map((r) => r.split(':')[0])].join(', ')})`;
      }
      if (name === 'get' && ps.length === 2) return `${ps[0]}?.[${ps[1]}]`;
      if (name === 'has-block') return `hasBlock(${ps.join(', ')})`;
      if (name && glimmerHelpers.has(name)) notes.push(`\`${name}\` is a \`helper()\` helper used inside an expression: call its function directly, or move it to its own \`{{${name} …}}\``);
      const callee = e.path.type === 'PathExpression' ? path(e.path, false) : expr(e.path);
      if (!ps.length && !hash.length && !sub) return callee;
      return `${callee}(${[...ps, ...(hash.length ? [`{ ${hash.join(', ')} }`] : [])].join(', ')})`;
    };

    const attrValue = (v: any): string => {
      if (v.type === 'TextNode') return JSON.stringify(v.chars).replace(/\{/g, '\\{');
      if (v.type === 'MustacheStatement') return isGlimmerHelper(v) ? `{{${glimmerCall(v)}}}` : usesGlimmerHelper(v) ? rawMustache(v) : `{${mustacheExpr(v)}}`;
      if (v.type === 'ConcatStatement') {
        return `"${v.parts.map((p: any) => (p.type === 'TextNode' ? p.chars.replace(/\{/g, '\\{').replace(/"/g, '&quot;') : `{${mustacheExpr(p)}}`)).join('')}"`;
      }
      return `{${original(v.loc)}}`;
    };
    const isGlimmerHelper = (m: any) => m.path?.type === 'PathExpression' && m.path.head.type === 'VarHead' && glimmerHelpers.has(m.path.head.name);
    const glimmerCall = (m: any) => {
      const g = (e: any): string => (e.type === 'PathExpression' ? path(e, false) : e.type === 'SubExpression' ? `(${original(e.loc).replace(/\bthis\./g, '')})` : original(e.loc));
      return [m.path.head.name, ...m.params.map(g), ...m.hash.pairs.map((p: any) => `${p.key}=${g(p.value)}`)].join(' ');
    };
    const usesGlimmerHelper = (m: any): boolean => {
      let found = false;
      walkGlimmer(m, (x: any) => {
        if (x.type === 'SubExpression' && x.path.type === 'PathExpression' && x.path.head.type === 'VarHead' && glimmerHelpers.has(x.path.head.name)) found = true;
      });
      return found;
    };
    const rawMustache = (m: any) => original(m.loc).replace(/\bthis\./g, '');
    const mustacheExpr = (m: any): string => unwrap(m.params.length || m.hash.pairs.length ? call(m, false) : expr(m.path));

    const modifier = (m: any): string => {
      const name = m.path.type === 'PathExpression' && m.path.head.type === 'VarHead' ? m.path.head.name : null;
      if (name === 'on' && m.params.length === 2 && m.params[0].value === 'submit' && m.params[1].type === 'PathExpression' && m.params[1].head.type === 'ThisHead') {
        // `{on "submit" action}` in .gx passes FormData; the .gts method expects the event.
        const handler = expr(m.params[1]);
        notes.push(`\`${handler}\` handles a submit event as before; .gx can pass the form's data instead: \`action ${handler}(form: FormData) drop { … }\` with \`{on "submit" ${handler}}\``);
        return `{on "submit" (event: Event) => ${handler}(event)}`;
      }
      if (name === 'on' && m.params.length >= 2 && m.params[0].type === 'StringLiteral') {
        if (m.params.length > 2) {
          const target = m.params[1].type === 'PathExpression' && m.params[1].head.type === 'ThisHead' ? m.params[1].tail[0] : null;
          const bound = m.params.slice(2).map(expr);
          const extra = (target ? ctx.arity.get(target) ?? 0 : 0) > bound.length;
          return `{on ${JSON.stringify(m.params[0].value)} (${extra ? 'event: Event' : ''}) => ${expr(m.params[1])}(${[...bound, ...(extra ? ['event'] : [])].join(', ')})}`;
        }
        return `{on ${JSON.stringify(m.params[0].value)} ${expr(m.params[1])}}`;
      }
      // Other modifiers keep Glimmer's argument syntax, with names resolved.
      const glimmer = (e: any): string => (e.type === 'PathExpression' ? path(e, false) : e.type === 'SubExpression' ? `(${original(e.loc)})` : original(e.loc));
      return `{${[glimmer(m.path), ...m.params.map(glimmer), ...m.hash.pairs.map((p: any) => `${p.key}=${glimmer(p.value)}`)].join(' ')}}`;
    };

    const nodes = (list: any[]): string => list.map(node).join('');
    const hasBlockInside = (e: any): boolean => {
      let found = false;
      walkGlimmer(e, (x: any) => {
        if (x.type === 'SubExpression' && x.path.head?.name === 'has-block') found = true;
      });
      return found && !(e.type === 'SubExpression' && e.path.head?.name === 'has-block');
    };
    const node = (n: any): string => {
      switch (n.type) {
        case 'TextNode':
          return n.chars.replace(/\{/g, '\\{');
        case 'CommentStatement':
          return `<!--${n.value}-->`;
        case 'MustacheCommentStatement':
          return `{!--${n.value.replace(/^--|--$/g, '')}--}`;
        case 'MustacheStatement': {
          if (n.trusting) {
            notes.push('a `{{{triple-curly}}}` (unescaped HTML) is kept as raw Glimmer: check it is safe');
            return original(n.loc);
          }
          const name = n.path.type === 'PathExpression' && n.path.head.type === 'VarHead' && n.path.tail.length === 0 ? n.path.head.name : null;
          if (name === 'yield') {
            const to = n.hash.pairs.find((p: any) => p.key === 'to');
            return `{yield${n.params.length ? ' ' + n.params.map(expr).join(', ') : ''}${to ? ` to=${JSON.stringify(to.value.value)}` : ''}}`;
          }
          if (name === 'outlet') return '{outlet}';
          if (isGlimmerHelper(n)) return `{{${glimmerCall(n)}}}`;
          if (usesGlimmerHelper(n)) return rawMustache(n);
          return `{${mustacheExpr(n)}}`;
        }
        case 'ElementNode': {
          const params: string[] = n.blockParams ?? [];
          const attrs = n.attributes.map((a: any) => {
            if (a.name === '...attributes') return '...attributes';
            const src = original(a.loc);
            if (a.value.type === 'TextNode' && !src.includes('=')) return a.name;
            return `${a.name}=${attrValue(a.value)}`;
          });
          const mods = n.modifiers.map(modifier);
          const bp = params.length ? ` as |${params.join(' ')}|` : '';
          // An open tag written over several lines stays one attribute per line.
          const multi = n.openTag ? n.openTag.start.line !== n.openTag.end.line : false;
          const sep = multi ? '\n' : ' ';
          const open = `<${n.tag}${[...attrs, ...mods].map((x) => `${sep}${x}`).join('')}${bp}${multi ? '\n' : ''}`;
          if (n.selfClosing || (!n.children.length && /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/.test(n.tag))) return `${open} />`;
          locals.push(params);
          localTypes.push(new Map(params.map((p) => [p, null])));
          const inner = n.tag === 'style' || n.tag === 'pre' ? n.children.map((c: any) => (c.type === 'TextNode' ? c.chars : node(c))).join('') : nodes(n.children);
          localTypes.pop();
          locals.pop();
          return `${open}>${inner}</${n.tag}>`;
        }
        case 'BlockStatement': {
          const name = n.path.type === 'PathExpression' && n.path.head.type === 'VarHead' && n.path.tail.length === 0 ? n.path.head.name : null;
          const params: string[] = n.program.blockParams ?? [];
          const body = () => {
            locals.push(params);
            const lt = new Map<string, TypeRef | null>();
            if (name === 'each' && n.params[0]?.type === 'PathExpression') {
              lt.set(params[0], elementType(typeOfPath(n.params[0])));
              if (params[1]) lt.set(params[1], { node: NUMBER, optional: false });
            } else for (const p of params) lt.set(p, null);
            localTypes.push(lt);
            const b = nodes(n.program.body);
            localTypes.pop();
            locals.pop();
            return b;
          };
          const inverse = (chainKw: string): string => {
            if (!n.inverse) return '';
            if (n.inverse.chained && n.inverse.body.length === 1 && n.inverse.body[0].type === 'BlockStatement') {
              const c = n.inverse.body[0];
              const cname = c.path.head?.name;
              if (cname === 'if' || cname === 'unless') {
                const condText = cname === 'if' ? unwrap(cond(c.params[0])) : `!(${cond(c.params[0])})`;
                // Recurse with the chained block's own inverse.
                const rest = convertChain(c, chainKw);
                return `{else if ${condText}}${rest}`;
              }
            }
            return `{else}${nodes(n.inverse.body)}`;
          };
          const convertChain = (c: any, chainKw: string): string => {
            const saved = n;
            void saved;
            const bodyText = nodes(c.program.body);
            if (!c.inverse) return bodyText;
            if (c.inverse.chained && c.inverse.body.length === 1 && c.inverse.body[0].type === 'BlockStatement' && ['if', 'unless'].includes(c.inverse.body[0].path.head?.name)) {
              const cc = c.inverse.body[0];
              const condText = cc.path.head.name === 'if' ? unwrap(cond(cc.params[0])) : `!(${cond(cc.params[0])})`;
              return `${bodyText}{else if ${condText}}${convertChain(cc, chainKw)}`;
            }
            return `${bodyText}{else}${nodes(c.inverse.body)}`;
          };
          if ((name === 'if' || name === 'unless') && n.params.length === 1 && hasBlockInside(n.params[0])) {
            // `hasBlock` works only on its own in a .gx condition: keep this one as Glimmer.
            notes.push('a condition mixing `has-block` with other values is kept as raw Glimmer (`{{#if …}}`)');
            const cond = original(n.params[0].loc).replace(/\bthis\./g, '');
            return `{{#${name} ${cond}}}${body()}${n.inverse ? `{{else}}${nodes(n.inverse.body)}` : ''}{{/${name}}}`;
          }
          if ((name === 'if' || name === 'unless') && n.params.length === 1) {
            return `{#${name} ${unwrap(cond(n.params[0]))}}${body()}${inverse(name)}{/${name}}`;
          }
          if (name === 'each' && n.params.length === 1 && params.length) {
            const key = n.hash.pairs.find((p: any) => p.key === 'key');
            const keyAttr = key?.value.type === 'StringLiteral' ? ` key=${JSON.stringify(key.value.value)}` : '';
            return `{#each ${expr(n.params[0])}${keyAttr} as |${params.join(' ')}|}${body()}${n.inverse ? `{else}${nodes(n.inverse.body)}` : ''}{/each}`;
          }
          if (name === 'each-in' && n.params.length === 1) return `{#each-in ${expr(n.params[0])} as |${params.join(' ')}|}${body()}${n.inverse ? `{else}${nodes(n.inverse.body)}` : ''}{/each-in}`;
          if (name === 'let') return `{#let ${n.params.map(expr).join(', ')} as |${params.join(' ')}|}${body()}{/let}`;
          if (name === 'in-element' && n.params.length === 1) return `{#in-element ${expr(n.params[0])}}${body()}{/in-element}`;
          notes.push(`\`{{#${original(n.path.loc)}}}\` is kept as a raw Glimmer block`);
          return original(n.loc);
        }
        default:
          return original(n.loc);
      }
    };
    const converted = nodes(tpl.body).replace(/^\n+|\s+$/g, '');
    if (arrayChecks) {
      notes.push(`${arrayChecks} condition(s) use \`nonEmpty(…)\`, which keeps Glimmer's meaning (an empty array is false); where the value is never an array, a plain condition reads better`);
    }
    return converted;
  }
}

/** The names a binding pattern declares: `x`, `{ a, b: c }`, `[d, ...e]`, `f = 1`. */
function patternNames(p: any): string[] {
  if (!p) return [];
  switch (p.type) {
    case 'Identifier':
      return [p.name];
    case 'ObjectPattern':
      return p.properties.flatMap((q: any) => (q.type === 'RestElement' ? patternNames(q.argument) : patternNames(q.value)));
    case 'ArrayPattern':
      return p.elements.flatMap((q: any) => patternNames(q));
    case 'AssignmentPattern':
      return patternNames(p.left);
    case 'RestElement':
      return patternNames(p.argument);
    case 'TSParameterProperty':
      return patternNames(p.parameter);
    default:
      return [];
  }
}

/** Marks every node under `node` as coming from `source` (for `text()`). */
function tagSource(node: any, source: string): void {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') Object.defineProperty(node, '__source', { value: source, enumerable: false });
  for (const key of Object.keys(node)) {
    if (key === 'loc') continue;
    const v = node[key];
    if (Array.isArray(v)) for (const c of v) tagSource(c, source);
    else if (v && typeof v === 'object' && typeof v.type === 'string') tagSource(v, source);
  }
}

/** Drops one pair of parentheses around a whole expression. */
function unwrap(e: string): string {
  if (!e.startsWith('(') || !e.endsWith(')')) return e;
  let depth = 0;
  for (let i = 0; i < e.length; i++) {
    if (e[i] === '(') depth++;
    else if (e[i] === ')' && --depth === 0 && i !== e.length - 1) return e;
  }
  return e.slice(1, -1);
}

function walkGlimmer(node: any, visit: (n: any) => void): void {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') visit(node);
  for (const key of Object.keys(node)) {
    if (key === 'loc') continue;
    const v = node[key];
    if (Array.isArray(v)) for (const c of v) walkGlimmer(c, visit);
    else if (v && typeof v === 'object' && typeof v.type === 'string') walkGlimmer(v, visit);
  }
}

/** `connection-request-button.gts` → `ConnectionRequestButton`. */
function componentName(filename: string): string {
  const base = filename.split('/').pop()!.replace(/\.(gts|gjs)$/, '');
  return base.split(/[-_]/).map((p) => p[0]?.toUpperCase() + p.slice(1)).join('') || 'Component';
}

/** The `this.flag = true … try { … } finally { this.flag = false }` loading-flag pattern. */
function loadingFlag(body: any): string | null {
  const stmts = body.body;
  const tryStmt = stmts[stmts.length - 1];
  if (tryStmt?.type !== 'TryStatement' || !tryStmt.finalizer) return null;
  const setTo = (s: any, v: boolean) => {
    const e = s?.type === 'ExpressionStatement' ? s.expression : null;
    return e?.type === 'AssignmentExpression' && e.left.type === 'MemberExpression' && e.left.object.type === 'ThisExpression' && e.right.type === 'BooleanLiteral' && e.right.value === v ? e.left.property.name : null;
  };
  const off = tryStmt.finalizer.body.map((s: any) => setTo(s, false)).find(Boolean);
  if (!off) return null;
  const on = stmts.slice(0, -1).some((s: any) => setTo(s, true) === off);
  return on ? off : null;
}

const TYPE_EXPRS = new Set(['TSAsExpression', 'TSNonNullExpression', 'TSSatisfiesExpression', 'TSTypeAssertion', 'TSParameterProperty']);

function walkAst(node: any, visit: (n: any, parent: any) => boolean | void, parent: any = null): void {
  if (!node || typeof node.type !== 'string') return;
  // Types aren't code: nothing in them is renamed or rewritten.
  if (node.type.startsWith('TS') && !TYPE_EXPRS.has(node.type)) return;
  if (visit(node, parent) === false) return;
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'leadingComments' || key === 'trailingComments') continue;
    const v = node[key];
    if (Array.isArray(v)) for (const c of v) walkAst(c, visit, node);
    else if (v && typeof v.type === 'string') walkAst(v, visit, node);
  }
}
