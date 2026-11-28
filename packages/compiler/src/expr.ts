import { parseExpression } from '@babel/parser';
import { findWalrus } from './scan.js';
import type { Src } from './ast.js';

export type BindingKind =
  | 'source'
  | 'equation'
  | 'await'
  | 'action'
  | 'props'
  | 'local' // a markup block local (`for` item/index, `errored` param)
  | 'module' // a pure module-level value: pure import, fn, const, component
  | 'module-io' // an import not marked pure
  | 'type' // a type-only import
  | 'builtin'
  | 'global';

export interface Binding {
  kind: BindingKind;
  name: string;
}

export const BUILTINS = new Set(['request', 'refresh', 'save', 'create', 'destroy']);

/** Globals that are fine to reference. Calls to the ones in IO_GLOBALS are I/O. */
export const GLOBALS = new Set([
  'Math', 'JSON', 'Date', 'Number', 'String', 'Boolean', 'Array', 'Object', 'Symbol', 'BigInt', 'RegExp', 'Error',
  'TypeError', 'RangeError', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise', 'Intl', 'console', 'parseInt',
  'parseFloat', 'isNaN', 'isFinite', 'undefined', 'NaN', 'Infinity', 'encodeURIComponent', 'decodeURIComponent',
  'encodeURI', 'decodeURI', 'structuredClone', 'globalThis', 'window', 'document', 'navigator', 'location',
  'localStorage', 'sessionStorage', 'crypto', 'fetch', 'alert', 'confirm', 'prompt', 'setTimeout', 'clearTimeout',
  'setInterval', 'clearInterval', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'URL',
  'URLSearchParams', 'Event', 'KeyboardEvent', 'MouseEvent', 'HTMLElement', 'HTMLInputElement', 'FormData',
  'AbortController',
]);
export const IO_GLOBALS = new Set(['fetch', 'alert', 'confirm', 'prompt', 'setTimeout', 'setInterval', 'queueMicrotask', 'requestAnimationFrame']);

export type Resolver = (name: string) => Binding | undefined;
export type Report = (code: string, message: string, start: number, end: number) => void;

export interface WalkOptions {
  /** `expr`: a single expression. `block`: a `{ … }` statement block. */
  mode: 'expr' | 'block';
  /** Whether writes and I/O are allowed at the top level of this code. */
  imperative: boolean;
  resolve: Resolver;
  report: Report;
  /** Names declared by an enclosing parameter list (action or fn params). */
  params?: string[];
  /** The code is the awaited call of an `await` equation: its outermost call may be I/O. */
  awaitCall?: boolean;
  /** Describes the context for error messages, e.g. "an equation". */
  context?: string;
}

export interface Read {
  name: string;
  /** True when the read happens inside a nested function, i.e. not at evaluation time. */
  deferred: boolean;
  start: number;
  end: number;
}

export interface WalkResult {
  ok: boolean;
  /** The rewritten code (still TypeScript). */
  code: string;
  ast: any;
  reads: Read[];
  writes: string[];
  locals: Set<string>;
  moduleRefs: Set<string>;
  /** `await` used at the top level of a block (so the enclosing function must be async). */
  hasAwait: boolean;
  usesStore: boolean;
  runtime: Set<string>;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

interface Scope {
  names: Map<string, 'const' | 'let'>;
  parent: Scope | null;
}

const SKIP_KEYS = new Set([
  'type', 'start', 'end', 'loc', 'range', 'extra', 'leadingComments', 'trailingComments', 'innerComments',
  'typeAnnotation', 'typeParameters', 'typeArguments', 'returnType', 'predicate', 'decorators',
]);

const TS_EXPRESSION_WRAPPERS = new Set([
  'TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion', 'TSInstantiationExpression',
]);

export function applyEdits(text: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  for (const e of sorted) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/** Collects the names bound by a pattern (identifier, object/array pattern, rest, default). */
export function patternNames(node: any, out: string[] = []): string[] {
  if (!node) return out;
  switch (node.type) {
    case 'Identifier':
      out.push(node.name);
      break;
    case 'ObjectPattern':
      for (const p of node.properties) patternNames(p.type === 'RestElement' ? p.argument : p.value, out);
      break;
    case 'ArrayPattern':
      for (const e of node.elements) patternNames(e, out);
      break;
    case 'RestElement':
      patternNames(node.argument, out);
      break;
    case 'AssignmentPattern':
      patternNames(node.left, out);
      break;
    case 'TSParameterProperty':
      patternNames(node.parameter, out);
      break;
  }
  return out;
}

/** Parses a parameter list (without parentheses) and returns the bound names. */
export function paramNames(params: Src, report: Report): string[] | null {
  if (!params.text.trim()) return [];
  const prefix = '(';
  try {
    const ast: any = parseExpression(`${prefix}${params.text}) => 0`, { plugins: ['typescript'] });
    const out: string[] = [];
    for (const p of ast.params) patternNames(p, out);
    return out;
  } catch (e: any) {
    const pos = typeof e.pos === 'number' ? e.pos - prefix.length : 0;
    report('SYNTAX', cleanBabelMessage(e.message), params.start + Math.max(0, pos), params.start + Math.max(0, pos) + 1);
    return null;
  }
}

export function cleanBabelMessage(msg: string): string {
  return msg.replace(/\s*\(\d+:\d+\)\s*$/, '');
}

export function walk(src: Src, opts: WalkOptions): WalkResult {
  const walrus = findWalrus(src.text);
  let text = src.text;
  for (const m of walrus) text = text.slice(0, m) + ' =' + text.slice(m + 2);

  const prefix = opts.mode === 'block' ? '(async () => ' : '';
  const suffix = opts.mode === 'block' ? ')' : '';
  const result: WalkResult = {
    ok: false,
    code: text,
    ast: null,
    reads: [],
    writes: [],
    locals: new Set(),
    moduleRefs: new Set(),
    hasAwait: false,
    usesStore: false,
    runtime: new Set(),
  };

  let ast: any;
  try {
    ast = parseExpression(prefix + text + suffix, {
      plugins: ['typescript'],
      allowAwaitOutsideFunction: true,
      sourceType: 'module',
    });
  } catch (e: any) {
    const pos = typeof e.pos === 'number' ? Math.max(0, e.pos - prefix.length) : 0;
    opts.report('SYNTAX', cleanBabelMessage(e.message), src.start + pos, src.start + pos + 1);
    return result;
  }

  const P = prefix.length;
  const rel = (n: any) => n.start - P;
  const abs = (n: any) => src.start + rel(n);
  const absEnd = (n: any) => src.start + n.end - P;
  const edits: Edit[] = [];
  const report = (code: string, message: string, n: any) => opts.report(code, message, abs(n), absEnd(n));
  const isWalrusAssign = (n: any) =>
    n.operator === '=' && walrus.some((m) => m >= n.left.end - P && m < n.right.start - P);

  const lookupLocal = (name: string, scope: Scope | null): 'const' | 'let' | undefined => {
    for (let s = scope; s; s = s.parent) {
      const k = s.names.get(name);
      if (k) return k;
    }
    return undefined;
  };

  const declareBlock = (body: any[], scope: Scope) => {
    for (const stmt of body) {
      if (stmt.type === 'VariableDeclaration') {
        const kind = stmt.kind === 'const' ? 'const' : 'let';
        for (const d of stmt.declarations) for (const n of patternNames(d.id)) scope.names.set(n, kind);
      } else if ((stmt.type === 'FunctionDeclaration' || stmt.type === 'ClassDeclaration') && stmt.id) {
        scope.names.set(stmt.id.name, 'const');
      }
    }
  };

  const rewriteIdentifier = (node: any, binding: Binding) => {
    if (binding.kind === 'props') edits.push({ start: rel(node), end: node.end - P, text: 'this.args' });
    else edits.push({ start: rel(node), end: node.end - P, text: `this.${node.name}` });
  };

  /** Handles a reference to `name`; returns the replacement text (or null to keep it). */
  const reference = (node: any, scope: Scope | null, fnDepth: number): string | null => {
    const name: string = node.name;
    if (lookupLocal(name, scope)) return null;
    const b = opts.resolve(name);
    if (!b) {
      if (GLOBALS.has(name)) return null;
      report('UNKNOWN_NAME', `\`${name}\` is not defined`, node);
      return null;
    }
    switch (b.kind) {
      case 'source':
      case 'equation':
      case 'await':
      case 'action':
        result.reads.push({ name, deferred: fnDepth > 0, start: abs(node), end: absEnd(node) });
        return `this.${name}`;
      case 'props':
        result.reads.push({ name, deferred: fnDepth > 0, start: abs(node), end: absEnd(node) });
        return 'this.args';
      case 'local':
        result.locals.add(name);
        return null;
      case 'module':
      case 'module-io':
        result.moduleRefs.add(name);
        return null;
      case 'type':
        report('TYPE_AS_VALUE', `\`${name}\` is a type-only import and has no value`, node);
        return null;
      case 'builtin':
        report('BUILTIN_NOT_CALLED', `\`${name}\` is built in and can only be called, e.g. \`${name}(…)\``, node);
        return null;
      case 'global':
        return null;
    }
  };

  const ioCheck = (node: any, what: string, fnDepth: number, allowed: boolean) => {
    if (allowed) return;
    if (opts.imperative || fnDepth > 0) return;
    report(
      'IO_IN_DERIVATION',
      `${what} is I/O, and I/O happens in actions and event handlers, not in ${opts.context ?? 'a derivation'}. ` +
        'To load data, write `name = await request(…)`',
      node,
    );
  };

  const visitPattern = (node: any, scope: Scope, fnDepth: number) => {
    if (!node) return;
    switch (node.type) {
      case 'AssignmentPattern':
        visitPattern(node.left, scope, fnDepth);
        visit(node.right, scope, fnDepth);
        break;
      case 'ObjectPattern':
        for (const p of node.properties) {
          if (p.type === 'RestElement') visitPattern(p.argument, scope, fnDepth);
          else {
            if (p.computed) visit(p.key, scope, fnDepth);
            visitPattern(p.value, scope, fnDepth);
          }
        }
        break;
      case 'ArrayPattern':
        for (const e of node.elements) visitPattern(e, scope, fnDepth);
        break;
      case 'RestElement':
        visitPattern(node.argument, scope, fnDepth);
        break;
    }
  };

  const visitFunction = (node: any, scope: Scope | null, fnDepth: number) => {
    const inner: Scope = { names: new Map(), parent: scope };
    for (const p of node.params) for (const n of patternNames(p)) inner.names.set(n, 'let');
    if (node.id && node.type === 'FunctionExpression') inner.names.set(node.id.name, 'const');
    for (const p of node.params) visitPattern(p, inner, fnDepth + 1);
    if (node.body.type === 'BlockStatement') visitBlock(node.body, inner, fnDepth + 1);
    else visit(node.body, inner, fnDepth + 1);
  };

  const visitBlock = (node: any, scope: Scope | null, fnDepth: number) => {
    const inner: Scope = { names: new Map(), parent: scope };
    declareBlock(node.body, inner);
    for (const stmt of node.body) visit(stmt, inner, fnDepth);
  };

  /** The root identifier of an assignment target (`a` in `a.b[c].d`), or null. */
  const targetRoot = (node: any): any => {
    let n = node;
    while (n && (n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression' || TS_EXPRESSION_WRAPPERS.has(n.type))) {
      n = n.object ?? n.expression;
    }
    return n && n.type === 'Identifier' ? n : null;
  };

  const visitWrite = (node: any, target: any, scope: Scope | null, fnDepth: number, walrusOp: boolean) => {
    const root = targetRoot(target);
    const isMember = root !== target;
    if (!root) {
      report('INVALID_WRITE', 'only names and their properties can be written', target);
      visit(target, scope, fnDepth);
      return;
    }
    const local = lookupLocal(root.name, scope);
    if (local) {
      if (local === 'const' && !isMember) report('WRITE_TO_CONST', `\`${root.name}\` is a constant`, root);
      visit(target, scope, fnDepth);
      return;
    }
    const b = opts.resolve(root.name);
    if (!walrusOp) {
      report(
        'ASSIGNMENT_OPERATOR',
        `\`${node.operator ?? node.type}\` can't write \`${root.name}\`: write sources with \`:=\`, e.g. \`${root.name} := …\``,
        node,
      );
    }
    if (!b) {
      if (!GLOBALS.has(root.name)) report('UNKNOWN_NAME', `\`${root.name}\` is not defined`, root);
      visit(target, scope, fnDepth);
      return;
    }
    if (walrusOp) {
      if (b.kind === 'source') {
        if (isMember) {
          report(
            'MEMBER_WRITE',
            `write the whole source instead of a part of it: \`${root.name} := { ...${root.name}, … }\` or \`${root.name} := [...]\``,
            target,
          );
        } else if (!opts.imperative && fnDepth === 0) {
          report(
            'WRITE_OUTSIDE_ACTION',
            `\`${root.name}\` is written in ${opts.context ?? 'a derivation'}: writes happen in actions and event handlers`,
            node,
          );
        }
      } else if (b.kind === 'equation') {
        report('WRITE_TO_NON_SOURCE', `\`${root.name}\` is an equation: only sources are written`, target);
      } else if (b.kind === 'await') {
        report(
          'WRITE_TO_NON_SOURCE',
          `\`${root.name}\` is loaded data: only sources are written. Change records with \`save(${root.name}, { … })\``,
          target,
        );
      } else if (b.kind === 'props') {
        report('WRITE_TO_PROP', 'props are read-only: pass a callback from the parent and call it instead', target);
      } else if (b.kind === 'local') {
        report('WRITE_TO_NON_SOURCE', `\`${root.name}\` is a block variable: only sources are written`, target);
      } else {
        report('WRITE_TO_NON_SOURCE', `\`${root.name}\` is not a source: only sources are written`, target);
      }
    }
    if (b.kind === 'source' && !isMember) result.writes.push(root.name);
    // Rewrite the target but don't count the root as a read for a plain write.
    if (!isMember) {
      if (b.kind === 'source' || b.kind === 'equation' || b.kind === 'await' || b.kind === 'action') {
        edits.push({ start: rel(root), end: root.end - P, text: `this.${root.name}` });
      } else if (b.kind === 'props') {
        rewriteIdentifier(root, b);
      }
    } else {
      visit(target, scope, fnDepth);
    }
  };

  const visitCall = (node: any, scope: Scope | null, fnDepth: number, allowIo: boolean) => {
    const callee = node.callee;
    if (callee.type === 'Identifier' && !lookupLocal(callee.name, scope)) {
      const b = opts.resolve(callee.name);
      if (b?.kind === 'builtin') {
        const name = callee.name;
        ioCheck(node, `\`${name}(…)\``, fnDepth, allowIo && name === 'request');
        if (name === 'refresh') {
          const arg = node.arguments[0];
          const ab = arg?.type === 'Identifier' ? opts.resolve(arg.name) : undefined;
          if (node.arguments.length !== 1 || ab?.kind !== 'await' || lookupLocal(arg.name, scope)) {
            report('REFRESH_TARGET', '`refresh(x)` takes a name bound with `x = await …`', node);
          } else {
            edits.push({ start: rel(node), end: node.end - P, text: `this.__refresh_${arg.name}()` });
          }
          return;
        }
        result.usesStore = true;
        if (name === 'request') {
          edits.push({ start: rel(callee), end: callee.end - P, text: 'this.store.request' });
        } else {
          result.runtime.add(name);
          edits.push({ start: rel(callee), end: callee.end - P, text: `__${name}` });
          const open = text.indexOf('(', callee.end - P);
          edits.push({ start: open + 1, end: open + 1, text: node.arguments.length ? 'this.store, ' : 'this.store' });
        }
        for (const a of node.arguments) visit(a, scope, fnDepth);
        return;
      }
      if (b?.kind === 'module-io') ioCheck(node, `\`${callee.name}(…)\` (an import not marked \`pure\`)`, fnDepth, allowIo);
      else if (b?.kind === 'action') ioCheck(node, `calling the action \`${callee.name}\``, fnDepth, allowIo);
      else if (!b && IO_GLOBALS.has(callee.name)) ioCheck(node, `\`${callee.name}(…)\``, fnDepth, allowIo);
    }
    visit(callee, scope, fnDepth);
    for (const a of node.arguments) visit(a, scope, fnDepth);
  };

  const visit = (node: any, scope: Scope | null, fnDepth: number): void => {
    if (!node || typeof node.type !== 'string') return;
    switch (node.type) {
      case 'Identifier': {
        const replacement = reference(node, scope, fnDepth);
        if (replacement) edits.push({ start: rel(node), end: node.end - P, text: replacement });
        return;
      }
      case 'ThisExpression':
        report('THIS', '`this` is not available: refer to sources, equations and props by name', node);
        return;
      case 'JSXElement':
      case 'JSXFragment':
        report('MARKUP_IN_EXPRESSION', 'markup can only appear in the view, not inside an expression', node);
        return;
      case 'ClassExpression':
      case 'ClassDeclaration':
        report('UNSUPPORTED', 'classes are not supported inside EmberScript code', node);
        return;
      case 'MemberExpression':
      case 'OptionalMemberExpression': {
        const obj = node.object;
        if (obj.type === 'Identifier' && !node.computed && node.property.name === 'children') {
          const b = lookupLocal(obj.name, scope) ? undefined : opts.resolve(obj.name);
          if (b?.kind === 'props') {
            report('CHILDREN_OUTSIDE_VIEW', '`props.children` can only be rendered in the view, as `{props.children}`', node);
          }
        }
        visit(obj, scope, fnDepth);
        if (node.computed) visit(node.property, scope, fnDepth);
        return;
      }
      case 'ObjectProperty': {
        if (node.computed) visit(node.key, scope, fnDepth);
        if (node.shorthand && node.value.type === 'Identifier') {
          const replacement = reference(node.value, scope, fnDepth);
          if (replacement) edits.push({ start: rel(node), end: node.end - P, text: `${node.key.name}: ${replacement}` });
          return;
        }
        visit(node.value, scope, fnDepth);
        return;
      }
      case 'ObjectMethod':
        if (node.computed) visit(node.key, scope, fnDepth);
        visitFunction(node, scope, fnDepth);
        return;
      case 'ArrowFunctionExpression':
      case 'FunctionExpression':
        visitFunction(node, scope, fnDepth);
        return;
      case 'FunctionDeclaration':
        visitFunction(node, scope, fnDepth);
        return;
      case 'BlockStatement':
        visitBlock(node, scope, fnDepth);
        return;
      case 'VariableDeclaration':
        for (const d of node.declarations) {
          visitPattern(d.id, scope!, fnDepth);
          visit(d.init, scope, fnDepth);
        }
        return;
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement': {
        const inner: Scope = { names: new Map(), parent: scope };
        const init = node.init ?? node.left;
        if (init?.type === 'VariableDeclaration') declareBlock([init], inner);
        for (const key of ['init', 'left', 'right', 'test', 'update', 'body']) {
          const child = node[key];
          if (!child) continue;
          if (key === 'left' && child.type !== 'VariableDeclaration') visitWrite(child, child, inner, fnDepth, true);
          else visit(child, inner, fnDepth);
        }
        return;
      }
      case 'CatchClause': {
        const inner: Scope = { names: new Map(), parent: scope };
        for (const n of patternNames(node.param)) inner.names.set(n, 'let');
        visit(node.body, inner, fnDepth);
        return;
      }
      case 'LabeledStatement':
        visit(node.body, scope, fnDepth);
        return;
      case 'BreakStatement':
      case 'ContinueStatement':
        return;
      case 'AssignmentExpression': {
        const w = isWalrusAssign(node);
        visitWrite(node, node.left, scope, fnDepth, w);
        visit(node.right, scope, fnDepth);
        return;
      }
      case 'UpdateExpression':
        visitWrite(node, node.argument, scope, fnDepth, false);
        return;
      case 'AwaitExpression':
        if (!opts.imperative && fnDepth === 0) {
          report(
            'AWAIT_IN_EXPRESSION',
            '`await` must be the whole right-hand side of an equation (`name = await …`), or be inside an action',
            node,
          );
        }
        if (fnDepth === 0) result.hasAwait = true;
        visit(node.argument, scope, fnDepth);
        return;
      case 'CallExpression':
      case 'OptionalCallExpression':
        visitCall(node, scope, fnDepth, false);
        return;
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSNonNullExpression':
      case 'TSTypeAssertion':
      case 'TSInstantiationExpression':
        visit(node.expression, scope, fnDepth);
        return;
    }
    if (node.type.startsWith('TS')) return;
    for (const key of Object.keys(node)) {
      if (SKIP_KEYS.has(key)) continue;
      const child = node[key];
      if (Array.isArray(child)) for (const c of child) visit(c, scope, fnDepth);
      else if (child && typeof child.type === 'string') visit(child, scope, fnDepth);
    }
  };

  const top: Scope = { names: new Map(), parent: null };
  for (const p of opts.params ?? []) top.names.set(p, 'let');

  if (opts.mode === 'block') {
    const body = ast.body;
    visitBlock(body, top, 0);
  } else if (opts.awaitCall) {
    let n = ast;
    while (TS_EXPRESSION_WRAPPERS.has(n.type)) n = n.expression;
    if (n.type === 'CallExpression') visitCall(n, top, 0, true);
    else {
      report('AWAIT_TARGET', '`await` takes a call, e.g. `await request(findRecord(…))` or `await loadThing(…)`', n);
      visit(ast, top, 0);
    }
  } else {
    visit(ast, top, 0);
  }

  // `x := e` was parsed as `x  = e`; tidy the doubled space.
  for (const m of walrus) edits.push({ start: m, end: m + 2, text: '=' });

  result.ok = true;
  result.ast = ast;
  result.code = applyEdits(text, edits);
  return result;
}
