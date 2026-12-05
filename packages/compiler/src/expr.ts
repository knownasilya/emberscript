import { parseExpression } from '@babel/parser';
import { checkRouteCall } from './route-check.js';
import { codeMask, findGuess, findWalrus, isIdentStart } from './scan.js';
import type { Src } from './ast.js';

export type BindingKind =
  | 'source'
  | 'equation'
  | 'await'
  | 'action'
  | 'machine' // an XState actor run by the component
  | 'service' // an injected Ember service
  | 'raw' // a member of a `class { … }` block
  | 'cell' // a module-level source, shared by the module's components
  | 'arg' // a component argument, `@name` (resolved by its `@`-prefixed name)
  | 'local' // a markup block local (`each` item/index, `{else error as |e|}` param)
  | 'module' // a pure module-level value: pure import, fn, const, component
  | 'module-io' // an import not marked pure
  | 'type' // a type-only import
  | 'builtin'
  | 'global';

export interface Binding {
  kind: BindingKind;
  name: string;
  /** An argument with a default: read through a generated getter. */
  defaulted?: boolean;
  /** A local emitted under another name (e.g. a route's URL `query`). */
  as?: string;
  /** What the name means when it's called: `query(…)` the builder, `query.x` the URL. */
  called?: Binding;
}

/** Stands in for `@` in argument names while Babel parses the code. */
const ARG = '\u00aa';

export const BUILTINS = new Set(['request', 'refresh', 'save', 'create', 'destroy', 'pending', 'failure', 'urlFor', 'isActive', 'navigate', 'debounced', 'signal', 'sleep', 'hasBlock', 'use', 'nonEmpty', '__deferred']);

/** Router built-ins: reactive reads, and `navigate` (a transition, so I/O). */
const ROUTER_BUILTINS = new Set(['urlFor', 'isActive', 'navigate']);

/** Globals that are fine to reference. Calls to the ones in IO_GLOBALS are I/O. */
export const GLOBALS = new Set([
  'Math', 'JSON', 'Date', 'Number', 'String', 'Boolean', 'Array', 'Object', 'Symbol', 'BigInt', 'RegExp', 'Error',
  'TypeError', 'RangeError', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise', 'Intl', 'console', 'parseInt',
  'parseFloat', 'isNaN', 'isFinite', 'undefined', 'NaN', 'Infinity', 'encodeURIComponent', 'decodeURIComponent',
  'encodeURI', 'decodeURI', 'structuredClone', 'globalThis', 'window', 'document', 'navigator', 'location',
  'localStorage', 'sessionStorage', 'crypto', 'fetch', 'alert', 'confirm', 'prompt', 'setTimeout', 'clearTimeout',
  'setInterval', 'clearInterval', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'URL',
  'URLSearchParams', 'Event', 'KeyboardEvent', 'MouseEvent', 'HTMLElement', 'HTMLInputElement', 'FormData',
  'AbortController', 'AbortSignal', 'history', 'screen', 'performance', 'Blob', 'File', 'FileReader', 'Image',
  'HTMLElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLFormElement', 'HTMLButtonElement', 'HTMLImageElement',
  'Element', 'Node', 'SubmitEvent', 'InputEvent', 'FocusEvent', 'CustomEvent', 'DOMException', 'IntersectionObserver',
  'ResizeObserver', 'MutationObserver', 'atob', 'btoa', 'TextEncoder', 'TextDecoder', 'Response', 'Request', 'Headers',
  'matchMedia', 'getComputedStyle', 'scrollTo', 'open', 'Reflect', 'Proxy', 'Uint8Array', 'ArrayBuffer',
]);
export const IO_GLOBALS = new Set(['fetch', 'alert', 'confirm', 'prompt', 'setTimeout', 'setInterval', 'queueMicrotask', 'requestAnimationFrame', 'open', 'scrollTo']);

export type Resolver = (name: string) => Binding | undefined;
export type Report = (code: string, message: string, start: number, end: number) => void;

/** Whether the last line of `code` ends inside a `//` comment. */
function endsInLineComment(code: string): boolean {
  const mask = codeMask(code);
  const lastLine = code.lastIndexOf('\n') + 1;
  for (let k = code.length - 2; k >= lastLine; k--) {
    if (code[k] === '/' && code[k + 1] === '/' && !mask[k]) {
      // A comment if the characters before it on this line are code or blank.
      return k === lastLine || mask[k - 1] || /\s/.test(code[k - 1]);
    }
  }
  return false;
}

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
  /** `guess` statements are allowed at the top level of this block (an action body). */
  guess?: boolean;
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
  usesRouter: boolean;
  runtime: Set<string>;
  /** Number of `guess` statements. */
  guesses: number;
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
  // `guess x := v` becomes `$gues, x  = v` (same length) so Babel can parse it.
  for (const g of findGuess(src.text)) text = text.slice(0, g) + '$gues,' + text.slice(g + 6);
  // `@name` becomes `ªname` (same length; `ª` is a valid identifier start).
  {
    const mask = codeMask(text);
    for (let k = 0; k < text.length; k++) {
      if (text[k] === '@' && mask[k] && isIdentStart(text[k + 1])) text = text.slice(0, k) + ARG + text.slice(k + 1);
    }
  }
  /** Walrus offsets inside ranges that a guess rewrites wholesale. */
  const consumed = new Set<number>();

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
    usesRouter: false,
    runtime: new Set(),
    guesses: 0,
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
  const resolve = (name: string): Binding | undefined =>
    name.startsWith(ARG) ? opts.resolve('@' + name.slice(1)) : opts.resolve(name);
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
    if (binding.kind === 'arg') edits.push({ start: rel(node), end: node.end - P, text: `this.args.${node.name.slice(1)}` });
    else edits.push({ start: rel(node), end: node.end - P, text: `this.${node.name}` });
  };

  /** Handles a reference to `name`; returns the replacement text (or null to keep it). */
  const reference = (node: any, scope: Scope | null, fnDepth: number): string | null => {
    const name: string = node.name;
    if (lookupLocal(name, scope)) return null;
    const b = resolve(name);
    if (!b) {
      if (name.startsWith(ARG)) {
        report('UNKNOWN_ARG', `\`@${name.slice(1)}\` is not an argument of this component: declare it, e.g. \`component Name(@${name.slice(1)}: Type)\``, node);
        return null;
      }
      if (GLOBALS.has(name)) return null;
      report('UNKNOWN_NAME', `\`${name}\` is not defined`, node);
      return null;
    }
    switch (b.kind) {
      case 'source':
      case 'equation':
      case 'await':
      case 'action':
      case 'machine':
        result.reads.push({ name, deferred: fnDepth > 0, start: abs(node), end: absEnd(node) });
        return `this.${name}`;
      case 'service':
      case 'raw':
        return `this.${name}`;
      case 'cell':
        result.moduleRefs.add(name);
        return `${name}.value`;
      case 'arg':
        result.reads.push({ name: '@' + name.slice(1), deferred: fnDepth > 0, start: abs(node), end: absEnd(node) });
        return b.defaulted ? `this.__arg_${name.slice(1)}` : `this.args.${name.slice(1)}`;
      case 'local':
        result.locals.add(name);
        return b.as ?? null;
      case 'module':
      case 'module-io':
        result.moduleRefs.add(name);
        return null;
      case 'type':
        report('TYPE_AS_VALUE', `\`${name}\` is a type-only import and has no value`, node);
        return null;
      case 'builtin':
        if (name === 'signal') {
          // The running action's AbortSignal (aborted when the run is cancelled).
          if (opts.guess) return '__t.signal';
          report('SIGNAL_OUTSIDE_ACTION', '`signal` is the running action\'s AbortSignal, so it is only available inside an action', node);
          return null;
        }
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
    const b = resolve(root.name);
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
    if (walrusOp && b.kind === 'cell') {
      if (isMember) report('MEMBER_WRITE', `write the whole source instead of a part of it: \`${root.name} := { ...${root.name}, … }\``, target);
      else if (!opts.imperative && fnDepth === 0) report('WRITE_OUTSIDE_ACTION', `\`${root.name}\` is written in ${opts.context ?? 'a derivation'}: writes happen in actions and event handlers`, node);
      if (!isMember) {
        result.moduleRefs.add(root.name);
        edits.push({ start: rel(root), end: root.end - P, text: `${root.name}.value` });
        return;
      }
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
      } else if (b.kind === 'service') {
        report('WRITE_TO_NON_SOURCE', `\`${root.name}\` is a service: call its methods instead`, target);
      } else if (b.kind === 'machine') {
        report('WRITE_TO_NON_SOURCE', `\`${root.name}\` is a machine: change it by sending an event, \`${root.name}.send('…')\``, target);
      } else if (b.kind === 'arg') {
        report('WRITE_TO_ARG', `\`@${root.name.slice(1)}\` is an argument, and arguments are read-only: have the parent pass a callback and call it instead`, target);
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
      } else if (b.kind === 'arg') {
        rewriteIdentifier(root, b);
      }
    } else {
      visit(target, scope, fnDepth);
    }
  };

  const visitCall = (node: any, scope: Scope | null, fnDepth: number, allowIo: boolean) => {
    const callee = node.callee;
    if (callee.type === 'Identifier' && !lookupLocal(callee.name, scope)) {
      const b0 = resolve(callee.name);
      if (b0?.called) {
        // e.g. a route's `query(…)`: the imported builder, not the URL's query.
        if (b0.called.kind === 'module' || b0.called.kind === 'module-io') result.moduleRefs.add(callee.name);
        if (b0.called.kind === 'module-io') ioCheck(node, `\`${callee.name}(…)\``, fnDepth, allowIo);
        for (const a of node.arguments) visit(a, scope, fnDepth);
        return;
      }
      const b = b0;
      if (b?.kind === 'builtin') {
        const name = callee.name;
        if (name === 'use') {
          // use(Resource, { …args }): the resource's value, owned by this component.
          const [klass, args] = node.arguments;
          if (!klass || node.arguments.length > 2) report('USE_ARGS', '`use(Resource, { …arguments })` takes a resource and optionally its arguments', node);
          result.runtime.add('use');
          edits.push({ start: rel(callee), end: callee.end - P, text: '__use' });
          const open = text.indexOf('(', callee.end - P);
          edits.push({ start: open + 1, end: open + 1, text: `this, ${JSON.stringify(`use@${abs(node)}`)}, ` });
          if (args) {
            edits.push({ start: rel(args), end: rel(args), text: '() => (' });
            edits.push({ start: args.end - P, end: args.end - P, text: ')' });
          }
          for (const a of node.arguments) visit(a, scope, fnDepth);
          return;
        }
        if (name === 'hasBlock') {
          report('HAS_BLOCK_IN_CODE', '`hasBlock(…)` only works directly in the template, e.g. `{#if hasBlock("icon")}`', node);
          return;
        }
        if (name === '__deferred') {
          // A route's deferred value: the promise itself.
          edits.push({ start: rel(callee), end: callee.end - P, text: '' });
          for (const a of node.arguments) visit(a, scope, fnDepth);
          return;
        }
        if (name === 'nonEmpty') {
          // Glimmer's truthiness: like JavaScript's, but an empty array is false.
          if (node.arguments.length !== 1) report('NON_EMPTY_ARGS', '`nonEmpty(x)` takes one value', node);
          result.runtime.add('nonEmpty');
          // `nonEmpty` is imported under its own name (a reserved built-in).
          for (const a of node.arguments) visit(a, scope, fnDepth);
          return;
        }
        if (name === 'sleep') {
          ioCheck(node, '`sleep(…)`', fnDepth, false);
          result.runtime.add('sleep');
          edits.push({ start: rel(callee), end: callee.end - P, text: '__sleep' });
          for (const a of node.arguments) visit(a, scope, fnDepth);
          return;
        }
        if (name === 'debounced') {
          // debounced(value, ms): `value`, updated at most every `ms` once it stops changing.
          if (node.arguments.length !== 2) report('DEBOUNCED_ARGS', '`debounced(value, ms)` takes a value and a delay in milliseconds', node);
          result.runtime.add('debounced');
          edits.push({ start: rel(callee), end: callee.end - P, text: '__debounced' });
          const open = text.indexOf('(', callee.end - P);
          edits.push({ start: open + 1, end: open + 1, text: `this, ${JSON.stringify(`debounced@${abs(node)}`)}, ` });
          for (const a of node.arguments) visit(a, scope, fnDepth);
          return;
        }
        if (ROUTER_BUILTINS.has(name)) {
          if (name === 'navigate') ioCheck(node, '`navigate(…)` (a route transition)', fnDepth, false);
          checkRouteCall(name, node.arguments, (n) => [abs(n), absEnd(n)], opts.report);
          result.usesRouter = true;
          result.runtime.add(name);
          edits.push({ start: rel(callee), end: callee.end - P, text: `__${name}` });
          const open = text.indexOf('(', callee.end - P);
          edits.push({ start: open + 1, end: open + 1, text: node.arguments.length ? 'this.router, ' : 'this.router' });
          for (const a of node.arguments) visit(a, scope, fnDepth);
          return;
        }
        if (name !== 'pending' && name !== 'failure') ioCheck(node, `\`${name}(…)\``, fnDepth, allowIo && name === 'request');
        if (name === 'pending' || name === 'failure') {
          const arg = node.arguments[0];
          const ab = arg?.type === 'Identifier' && !lookupLocal(arg.name, scope) ? resolve(arg.name) : undefined;
          if (node.arguments.length !== 1 || ab?.kind !== 'action') {
            report('ACTION_STATE_TARGET', `\`${name}(x)\` takes the name of an action`, node);
          } else {
            const fnName = name === 'pending' ? 'actionPending' : 'actionFailure';
            result.runtime.add(fnName);
            result.reads.push({ name: arg.name, deferred: fnDepth > 0, start: abs(arg), end: absEnd(arg) });
            edits.push({ start: rel(node), end: node.end - P, text: `__${fnName}(this, ${JSON.stringify(arg.name)})` });
          }
          return;
        }
        if (name === 'refresh') {
          const arg = node.arguments[0];
          const ab = arg?.type === 'Identifier' ? resolve(arg.name) : undefined;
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
    // Calling a service method is I/O (except as the awaited call of an `await` equation).
    if (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') {
      const root = targetRoot(callee);
      if (root && !lookupLocal(root.name, scope) && resolve(root.name)?.kind === 'service') {
        ioCheck(node, `calling \`${text.slice(callee.start - P, callee.end - P).replace(/\s+/g, '')}(…)\` on a service`, fnDepth, allowIo);
      }
    }
    // `machine.send(…)` changes the machine's state: imperative only.
    if (
      (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') &&
      callee.object.type === 'Identifier' &&
      !callee.computed &&
      callee.property.name === 'send' &&
      !lookupLocal(callee.object.name, scope) &&
      resolve(callee.object.name)?.kind === 'machine'
    ) {
      ioCheck(node, `sending an event to \`${callee.object.name}\``, fnDepth, false);
    }
    visit(callee, scope, fnDepth);
    for (const a of node.arguments) visit(a, scope, fnDepth);
  };

  const markWalrusConsumed = (from: number, to: number) => {
    for (const m of walrus) if (m >= from && m < to) consumed.add(m);
  };

  /** `guess target := value`: an optimistic write, undone if the action fails. */
  const visitGuess = (seq: any, scope: Scope | null, fnDepth: number) => {
    const marker = seq.expressions[0];
    const a = seq.expressions[1];
    edits.push({ start: rel(marker), end: a ? rel(a) : marker.end - P + 1, text: '' });
    if (!opts.guess || fnDepth > 0) {
      report('GUESS_OUTSIDE_ACTION', '`guess` can only be used directly in an action body', marker);
    }
    if (seq.expressions.length !== 2 || a.type !== 'AssignmentExpression' || !isWalrusAssign(a)) {
      report('GUESS_SYNTAX', 'write `guess name := value` or `guess record.field := value`', seq);
      for (const x of seq.expressions.slice(1)) visit(x, scope, fnDepth);
      return;
    }
    result.guesses++;
    const left = a.left;
    const between = { start: left.end - P, end: rel(a.right) };
    markWalrusConsumed(between.start, between.end);
    if (left.type === 'Identifier') {
      const b = lookupLocal(left.name, scope) ? undefined : resolve(left.name);
      if (b?.kind === 'source') {
        result.writes.push(left.name);
        edits.push({ start: rel(left), end: between.end, text: `__t.source(this, ${JSON.stringify(left.name)}, ` });
      } else if (b?.kind === 'cell') {
        result.moduleRefs.add(left.name);
        edits.push({ start: rel(left), end: between.end, text: `__t.source(${left.name}, "value", ` });
      } else if (b?.kind === 'await') {
        edits.push({
          start: rel(left),
          end: between.end,
          text: `__t.binding(this, ${JSON.stringify(left.name)}, () => this.__${left.name}_q, `,
        });
      } else {
        report('GUESS_TARGET', `\`guess\` writes a source, loaded data (\`x = await …\`) or a field of a record; \`${left.name}\` is none of these`, left);
        visit(a.right, scope, fnDepth);
        return;
      }
      edits.push({ start: a.right.end - P, end: a.right.end - P, text: ')' });
      visit(a.right, scope, fnDepth);
      return;
    }
    if ((left.type === 'MemberExpression' || left.type === 'OptionalMemberExpression') && !left.computed && left.property.type === 'Identifier') {
      const root = targetRoot(left);
      const rb = root && !lookupLocal(root.name, scope) ? resolve(root.name) : undefined;
      if (rb?.kind === 'source') {
        report('MEMBER_WRITE', `\`${root.name}\` is a source: guess the whole value, \`guess ${root.name} := { ...${root.name}, … }\``, left);
        return;
      }
      result.usesStore = true;
      edits.push({ start: rel(left), end: rel(left), text: '__guessField(__t, this.store, ' });
      result.runtime.add('guessField');
      edits.push({ start: left.object.end - P, end: between.end, text: `, ${JSON.stringify(left.property.name)}, ` });
      edits.push({ start: a.right.end - P, end: a.right.end - P, text: ')' });
      visit(left.object, scope, fnDepth);
      visit(a.right, scope, fnDepth);
      return;
    }
    report('GUESS_TARGET', '`guess` writes a name or `record.field`', left);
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
        report('THIS', '`this` is not available: refer to sources and equations by name, and to arguments as `@name`', node);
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
      case 'ExpressionStatement': {
        const e = node.expression;
        if (e.type === 'SequenceExpression' && e.expressions[0]?.type === 'Identifier' && e.expressions[0].name === '$gues') {
          visitGuess(e, scope, fnDepth);
          return;
        }
        visit(e, scope, fnDepth);
        return;
      }
      case 'AwaitExpression':
        if (!opts.imperative && fnDepth === 0) {
          report(
            'AWAIT_IN_EXPRESSION',
            '`await` must be the whole right-hand side of an equation (`name = await …`), or be inside an action',
            node,
          );
        }
        if (fnDepth === 0) result.hasAwait = true;
        // In an action, every top-level await is a cancellation point.
        if (opts.guess && fnDepth === 0) {
          edits.push({ start: rel(node.argument), end: rel(node.argument), text: '__t.step(' });
          edits.push({ start: node.argument.end - P, end: node.argument.end - P, text: ')' });
        }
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
  for (const m of walrus) if (!consumed.has(m)) edits.push({ start: m, end: m + 2, text: '=' });

  result.ok = true;
  result.ast = ast;
  result.code = applyEdits(text, edits);
  // `x := false   // a note`: a trailing line comment would swallow whatever
  // the code is wrapped in (`cell(false // a note)`), so end its line.
  if (endsInLineComment(result.code)) result.code += '\n';
  return result;
}
