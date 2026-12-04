import { parse as babelParse } from '@babel/parser';
import type { IfBranch, Span, LoadEntry, RouteItem, UrlInput,
  ActionMember,
  ArgDecl,
  Attr,
  Modifier,
  AwaitMember,
  ComponentItem,
  CellItem,
  ConstItem,
  EffectMember,
  EquationMember,
  FnItem,
  ImportItem,
  ImportName,
  MachineMember,
  ServiceMember,
  MarkupNode,
  Member,
  Module,
  SourceMember,
  Src,
  TopItem,
} from './ast.js';
import {
  ParseError,
  findAtDepth0,
  skipString,
  readIdent,
  readStatementEnd,
  skipBalanced,
  skipInlineTrivia,
  skipTrivia,
  wordAt,
} from './scan.js';

const TOP_WORDS = ['import', 'export', 'component', 'resource', 'route', 'source', 'fn', 'const', 'type', 'interface'];
const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr',
]);

/** Pure-by-default import sources: request builders and other side-effect-free helpers. */
const PURE_MODULES = [/^@warp-drive\/utilities(\/|$)/, /^xstate(\/|$)/, /\.gx$/];

export function parseModule(src: string): Module {
  return new Parser(src).module();
}

function trimSrc(src: string, start: number, end: number): Src {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(src[s])) s++;
  while (e > s && /\s/.test(src[e - 1])) e--;
  return { text: src.slice(s, e), start: s };
}

class Parser {
  constructor(private src: string) {}

  private fail(code: string, message: string, at: number, end?: number): never {
    throw new ParseError(code, message, at, end);
  }

  private expect(i: number, ch: string, what?: string): number {
    if (this.src[i] !== ch) {
      const found = i >= this.src.length ? 'end of file' : `\`${this.src[i]}\``;
      this.fail('EXPECTED', `expected \`${ch}\`${what ? ` ${what}` : ''} but found ${found}`, i);
    }
    return i + 1;
  }

  private expectWord(i: number, word: string): number {
    if (!wordAt(this.src, i, word)) this.fail('EXPECTED', `expected \`${word}\``, i);
    return i + word.length;
  }

  private ident(i: number, what: string): { name: string; end: number } {
    const name = readIdent(this.src, i);
    if (!name) this.fail('EXPECTED_NAME', `expected ${what}`, i);
    return { name, end: i + name.length };
  }

  private isTopStart = (j: number): boolean => TOP_WORDS.some((w) => wordAt(this.src, j, w));

  // ---------------------------------------------------------------------------
  // Top level

  module(): Module {
    const src = this.src;
    const items: TopItem[] = [];
    let i = skipTrivia(src, 0);
    while (i < src.length) {
      const start = i;
      if (src[i] === ';') {
        i = skipTrivia(src, i + 1);
        continue;
      }
      if (wordAt(src, i, 'import')) {
        const end = readStatementEnd(src, i, this.isTopStart);
        items.push(this.importItem(start, end));
        i = end;
      } else if (wordAt(src, i, 'export')) {
        let j = skipTrivia(src, i + 6);
        let isDefault = false;
        if (wordAt(src, j, 'default')) {
          isDefault = true;
          j = skipTrivia(src, j + 7);
        }
        if (wordAt(src, j, 'source') && !isDefault) {
          const item = this.cell(start, j, true);
          items.push(item);
          i = item.span.end;
        } else if (wordAt(src, j, 'component') || wordAt(src, j, 'resource')) {
          const item = this.component(start, j, true, isDefault);
          items.push(item);
          i = item.span.end;
        } else if (wordAt(src, j, 'route')) {
          const item = this.route(start, j, true, isDefault);
          items.push(item);
          i = item.span.end;
        } else if (isDefault) {
          this.fail('UNSUPPORTED_EXPORT', '`export default` must be followed by `component` or `route`', j);
        } else if (wordAt(src, j, 'fn')) {
          const item = this.fn(start, j, true);
          items.push(item);
          i = item.span.end;
        } else if (wordAt(src, j, 'const')) {
          const item = this.const(start, j, true);
          items.push(item);
          i = item.span.end;
        } else if (wordAt(src, j, 'type') || wordAt(src, j, 'interface')) {
          const end = readStatementEnd(src, j, this.isTopStart);
          items.push({ kind: 'raw', text: src.slice(start, end).trim(), span: { start, end } });
          i = end;
        } else {
          this.fail('UNSUPPORTED_EXPORT', 'expected `component`, `resource`, `source`, `fn`, `const`, `type` or `interface` after `export`', j);
        }
      } else if (wordAt(src, i, 'route')) {
        const item = this.route(start, i, false, false);
        items.push(item);
        i = item.span.end;
      } else if (wordAt(src, i, 'source')) {
        const item = this.cell(start, i, false);
        items.push(item);
        i = item.span.end;
      } else if (wordAt(src, i, 'component') || wordAt(src, i, 'resource')) {
        const item = this.component(start, i, false, false);
        items.push(item);
        i = item.span.end;
      } else if (wordAt(src, i, 'fn')) {
        const item = this.fn(start, i, false);
        items.push(item);
        i = item.span.end;
      } else if (wordAt(src, i, 'const')) {
        const item = this.const(start, i, false);
        items.push(item);
        i = item.span.end;
      } else if (wordAt(src, i, 'type') || wordAt(src, i, 'interface')) {
        const end = readStatementEnd(src, i, this.isTopStart);
        items.push({ kind: 'raw', text: src.slice(start, end).trim(), span: { start, end } });
        i = end;
      } else {
        this.fail(
          'UNEXPECTED_TOP_LEVEL',
          'expected `import`, `component`, `fn`, `const`, `type`, `interface` or `export` at the top level',
          i,
          Math.max(i + 1, i + readIdent(src, i).length),
        );
      }
      i = skipTrivia(src, i);
    }
    return { items };
  }

  private importItem(start: number, end: number): ImportItem {
    let text = this.src.slice(start, end).trim();
    let pure = false;
    const m = /^import\s+pure\b\s*/.exec(text);
    if (m) {
      pure = true;
      text = 'import ' + text.slice(m[0].length);
    }
    let ast;
    try {
      ast = babelParse(text, { sourceType: 'module', plugins: ['typescript'] });
    } catch (e) {
      this.fail('IMPORT_SYNTAX', `invalid import: ${(e as Error).message.replace(/\s*\(\d+:\d+\)$/, '')}`, start, end);
    }
    const decl = ast.program.body[0] as any;
    if (!decl || decl.type !== 'ImportDeclaration' || ast.program.body.length !== 1) {
      this.fail('IMPORT_SYNTAX', 'expected a single import declaration', start, end);
    }
    const typeOnly = decl.importKind === 'type';
    const names: ImportName[] = decl.specifiers.map((s: any): ImportName => {
      if (s.type === 'ImportDefaultSpecifier') return { imported: 'default', local: s.local.name, typeOnly };
      if (s.type === 'ImportNamespaceSpecifier') return { imported: '*', local: s.local.name, typeOnly };
      const imported = s.imported.type === 'StringLiteral' ? s.imported.value : s.imported.name;
      return { imported, local: s.local.name, typeOnly: typeOnly || s.importKind === 'type' };
    });
    const source: string = decl.source.value;
    if (!pure && PURE_MODULES.some((re) => re.test(source))) pure = true;
    return { kind: 'import', pure, typeOnly, source, names, text, span: { start, end } };
  }

  private fn(start: number, at: number, exported: boolean): FnItem {
    const src = this.src;
    let i = skipTrivia(src, this.expectWord(at, 'fn'));
    const nameStart = i;
    const { name, end: nameEnd } = this.ident(i, 'a function name');
    i = skipTrivia(src, nameEnd);
    let typeParams: string | null = null;
    if (src[i] === '<') {
      const close = this.typeParamsEnd(i);
      typeParams = src.slice(i + 1, close).trim();
      i = skipTrivia(src, close + 1);
    }
    if (src[i] !== '(') this.fail('EXPECTED', 'expected `(` after the function name', i);
    const pEnd = skipBalanced(src, i);
    const params = { text: src.slice(i + 1, pEnd - 1), start: i + 1 };
    i = skipTrivia(src, pEnd);
    let returnType: string | null = null;
    if (src[i] === ':') {
      const arrow = findAtDepth0(src, i + 1, (k) => src[k] === '=' && src[k + 1] === '>');
      if (arrow === -1) this.fail('EXPECTED', 'expected `=>` after the return type', i);
      returnType = src.slice(i + 1, arrow).trim();
      i = arrow;
    }
    if (!(src[i] === '=' && src[i + 1] === '>')) this.fail('EXPECTED', 'expected `=>` (functions are written `fn name(args) => expr`)', i);
    i = skipTrivia(src, i + 2);
    let bodyEnd: number;
    if (src[i] === '{') bodyEnd = skipBalanced(src, i);
    else bodyEnd = readStatementEnd(src, i, this.isTopStart);
    const body = trimSrc(src, i, bodyEnd);
    return { kind: 'fn', exported, name, typeParams, params, returnType, body, span: { start, end: bodyEnd }, nameSpan: { start: nameStart, end: nameEnd } };
  }

  /** The index of the `>` closing type parameters that open at `i`. */
  private typeParamsEnd(i: number): number {
    const src = this.src;
    let depth = 0;
    for (let k = i; k < src.length; k++) {
      if (src[k] === '<') depth++;
      else if (src[k] === '>' && src[k - 1] !== '=' && --depth === 0) return k;
    }
    this.fail('EXPECTED', 'expected `>` to close the type parameters', i);
  }

  private cell(start: number, at: number, exported: boolean): CellItem {
    const src = this.src;
    let i = skipTrivia(src, this.expectWord(at, 'source'));
    const nameStart = i;
    const { name, end: nameEnd } = this.ident(i, 'a name');
    i = skipTrivia(src, nameEnd);
    let type: string | null = null;
    if (src[i] === ':' && src[i + 1] !== '=') {
      const w = findAtDepth0(src, i + 1, (k) => src[k] === ':' && src[k + 1] === '=');
      if (w === -1) this.fail('SOURCE_SYNTAX', 'shared sources are declared `source name: Type := initial`', i);
      type = src.slice(i + 1, w).trim();
      i = w;
    }
    if (!(src[i] === ':' && src[i + 1] === '=')) this.fail('SOURCE_SYNTAX', 'shared sources are declared with `:=`, e.g. `source theme := "light"`', i);
    i = skipTrivia(src, i + 2);
    const end = readStatementEnd(src, i, this.isTopStart);
    const init = trimSrc(src, i, end);
    if (!init.text) this.fail('SOURCE_SYNTAX', 'expected an initial value', i);
    return { kind: 'cell', exported, name, type, init, span: { start, end }, nameSpan: { start: nameStart, end: nameEnd } };
  }

  private const(start: number, at: number, exported: boolean): ConstItem {
    const src = this.src;
    let i = skipTrivia(src, this.expectWord(at, 'const'));
    const nameStart = i;
    const { name, end: nameEnd } = this.ident(i, 'a name');
    i = skipTrivia(src, nameEnd);
    let type: string | null = null;
    if (src[i] === ':') {
      const eq = findAtDepth0(src, i + 1, (k) => isPlainEquals(src, k));
      if (eq === -1) this.fail('EXPECTED', 'expected `=`', i);
      type = src.slice(i + 1, eq).trim();
      i = eq;
    }
    i = skipTrivia(src, this.expect(i, '=', 'in a `const` declaration'));
    const end = readStatementEnd(src, i, this.isTopStart);
    return { kind: 'const', exported, name, type, init: trimSrc(src, i, end), span: { start, end }, nameSpan: { start: nameStart, end: nameEnd } };
  }

  // ---------------------------------------------------------------------------
  // Components

  private component(start: number, at: number, exported: boolean, isDefault: boolean): ComponentItem {
    const src = this.src;
    const isResource = wordAt(src, at, 'resource');
    let i = skipTrivia(src, this.expectWord(at, isResource ? 'resource' : 'component'));
    const nameStart = i;
    const { name, end: nameEnd } = this.ident(i, 'a component name');
    if (!/^[A-Z]/.test(name)) this.fail('COMPONENT_NAME', `component names start with a capital letter: \`${name}\``, nameStart, nameEnd);
    i = skipTrivia(src, nameEnd);
    let typeParams: string | null = null;
    if (src[i] === '<') {
      const k = this.typeParamsEnd(i);
      typeParams = src.slice(i + 1, k).trim();
      i = skipTrivia(src, k + 1);
    }
    const args: ArgDecl[] = [];
    if (src[i] === '(') {
      const pEnd = skipBalanced(src, i);
      let k = i + 1;
      while (k < pEnd - 1) {
        // Commas inside a type's angle brackets (`Record<string, unknown>`) don't split arguments.
        let comma = findAtDepth0(src, k, (j) => src[j] === ',' && angleDepth(src, k, j) === 0, pEnd - 1);
        if (comma === -1) comma = pEnd - 1;
        const part = trimSrc(src, k, comma);
        if (part.text) {
          // `@name?: Type = default`: the default follows the first `=` at depth 0.
          const eq = findAtDepth0(part.text, 0, (q) => part.text[q] === '=' && !'=>!<'.includes(part.text[q + 1] ?? '') && !'=!<>'.includes(part.text[q - 1] ?? '') && angleDepth(part.text, 0, q) === 0);
          const head = eq === -1 ? part.text : part.text.slice(0, eq).trimEnd();
          const def = eq === -1 ? null : trimSrc(src, part.start + eq + 1, part.start + part.text.length);
          if (def && !def.text) this.fail('EMPTY_EXPRESSION', 'expected a default value after `=`', part.start + eq);
          const m = /^@([A-Za-z_$][\w$]*)\s*(\?)?\s*(?::([\s\S]*))?$/.exec(head);
          if (!m) {
            this.fail(
              'ARGS',
              'components declare their arguments with `@`: `component Card(@title: string, @count?: number)`',
              part.start,
              part.start + part.text.length,
            );
          }
          args.push({ name: m[1], optional: !!m[2], type: m[3]?.trim() || null, default: def, span: { start: part.start, end: part.start + part.text.length } });
        }
        k = comma + 1;
      }
      i = skipTrivia(src, pEnd);
    }
    i = this.expect(i, '{', 'to open the component body');
    const { members, view, end } = this.body(i);
    return {
      kind: 'component',
      name,
      exported,
      isDefault,
      args,
      isResource,
      typeParams,
      members,
      view,
      span: { start, end: end + 1 },
      nameSpan: { start: nameStart, end: nameEnd },
    };
  }

  private isMemberStart = (j: number): boolean => {
    const src = this.src;
    const ch = src[j];
    if (ch === '}' || src.startsWith('<template', j)) return true;
    for (const w of ['source', 'action', 'effect', 'machine', 'service']) if (wordAt(src, j, w)) return true;
    if (wordAt(src, j, 'class') && src[skipTrivia(src, j + 5)] === '{') return true;
    const name = readIdent(src, j);
    if (!name) return false;
    const k = skipInlineTrivia(src, j + name.length);
    if (src[k] === ':' && src[k + 1] !== ':') return true;
    return isPlainEquals(src, k);
  };

  private body(i: number): { members: Member[]; view: MarkupNode[]; end: number } {
    const src = this.src;
    const members: Member[] = [];
    let view: MarkupNode[] = [];
    let sawView = false;
    for (;;) {
      i = skipTrivia(src, i);
      if (i >= src.length) this.fail('EXPECTED', 'expected `}` to close the component body', i);
      const ch = src[i];
      if (ch === '}') return { members, view, end: i };
      if (ch === ';') {
        i++;
        continue;
      }
      if (ch === '<') {
        if (!/^<template\s*>/.test(src.slice(i, i + 20))) {
          this.fail('VIEW_SYNTAX', 'the view is written inside `<template>…</template>`', i, i + 1);
        }
        if (sawView) this.fail('MULTIPLE_VIEWS', 'a component has one `<template>`', i);
        sawView = true;
        const open = src.indexOf('>', i) + 1;
        const r = this.nodes(open, 'template');
        view = r.nodes;
        i = skipTrivia(src, r.end + 2 + 'template'.length);
        i = this.expect(i, '>', 'to close `</template`');
        continue;
      }
      if (sawView) this.fail('MEMBER_AFTER_VIEW', 'the `<template>` comes last in a component body', i);
      const m = this.member(i);
      members.push(m);
      i = m.span.end;
    }
  }

  /** One member of a component (or route) body at `i`. */
  private member(i: number): Member {
    const src = this.src;
    {
      let m: Member;
      if (wordAt(src, i, 'source')) m = this.source(i);
      else if (wordAt(src, i, 'action')) m = this.action(i);
      else if (wordAt(src, i, 'class') && src[skipTrivia(src, i + 5)] === '{') {
        const open = skipTrivia(src, i + 5);
        const end = skipBalanced(src, open);
        m = { kind: 'class', body: { text: src.slice(open + 1, end - 1), start: open + 1 }, span: { start: i, end } };
      } else if (wordAt(src, i, 'effect')) m = this.effect(i);
      else if (wordAt(src, i, 'service') && /^service\s+[A-Za-z_$]/.test(src.slice(i, i + 40))) m = this.service(i);
      else if (wordAt(src, i, 'machine') && /^machine\s+[A-Za-z_$]/.test(src.slice(i, i + 40))) m = this.machine(i);
      else if (readIdent(src, i)) m = this.equation(i);
      else this.fail('UNEXPECTED', 'expected `source`, `action`, `effect`, an equation (`name = …`) or the `<template>`', i);
      return m;
    }
  }

  // ---------------------------------------------------------------------------
  // Routes

  private route(start: number, at: number, exported: boolean, isDefault: boolean): RouteItem {
    const src = this.src;
    let i = skipTrivia(src, this.expectWord(at, 'route'));
    const nameStart = i;
    const { name, end: nameEnd } = this.ident(i, 'a route name');
    if (!/^[A-Z]/.test(name)) this.fail('COMPONENT_NAME', `route names start with a capital letter: \`${name}\``, nameStart, nameEnd);
    i = skipTrivia(src, nameEnd);
    // `url '…'` is optional: an index route defaults to `/`, others to `/<file name>`.
    let url: string | null = null;
    let urlSpan = { start: nameStart, end: nameEnd };
    if (wordAt(src, i, 'url')) {
      i = skipTrivia(src, i + 3);
      if (src[i] !== "'" && src[i] !== '"') this.fail('ROUTE_URL', 'the URL is a quoted string: `url \'/posts/:post_id\'`', i);
      const urlEnd = skipString(src, i);
      url = src.slice(i + 1, urlEnd - 1);
      urlSpan = { start: i, end: urlEnd };
      i = skipTrivia(src, urlEnd);
    }
    // Optional `(params { … }, query { … })`.
    let params: UrlInput[] = [];
    let query: UrlInput[] = [];
    if (src[i] === '(') {
      const pEnd = skipBalanced(src, i);
      let k = skipTrivia(src, i + 1);
      while (k < pEnd - 1) {
        const which = wordAt(src, k, 'params') ? 'params' : wordAt(src, k, 'query') ? 'query' : null;
        if (!which) this.fail('ROUTE_HEADER', 'the route header takes `params { … }` and `query { … }`', k);
        const open = skipTrivia(src, k + which.length);
        if (src[open] !== '{') this.fail('ROUTE_HEADER', `expected \`{\` after \`${which}\``, open);
        const close = skipBalanced(src, open);
        const inputs = this.urlInputs(open + 1, close - 1);
        if (which === 'params') params = inputs;
        else query = inputs;
        k = skipTrivia(src, close);
        if (src[k] === ',') k = skipTrivia(src, k + 1);
      }
      i = skipTrivia(src, pEnd);
    }
    i = this.expect(i, '{', 'to open the route body');
    const members: Member[] = [];
    const load: LoadEntry[] = [];
    const defer: LoadEntry[] = [];
    let before: Src | null = null;
    let after: Src | null = null;
    let view: MarkupNode[] | null = null;
    let loadingView: MarkupNode[] | null = null;
    let errorView: { param: string; nodes: MarkupNode[] } | null = null;
    // Blocks come in a fixed order: before, load, after, defer, members, templates.
    const ORDER = ['before', 'load', 'after', 'defer', 'member', 'template'];
    let stage = 0;
    const at_ = (what: string, pos: number) => {
      const n = ORDER.indexOf(what);
      if (n < stage) this.fail('ROUTE_ORDER', `\`${what}\` comes before ${ORDER.slice(n + 1, stage + 1).filter((w) => w !== 'member').map((w) => (w === 'template' ? 'the templates' : `\`${w}\``)).join(', ') || 'what precedes it'}: a route's parts are in the order before, load, after, defer, members, templates`, pos, pos + what.length);
      stage = n;
    };
    for (;;) {
      i = skipTrivia(src, i);
      if (i >= src.length) this.fail('EXPECTED', 'expected `}` to close the route body', i);
      if (src[i] === '}') break;
      if (src[i] === ';') {
        i++;
        continue;
      }
      if (src[i] === '<') {
        const head = /^<template(?:\s+(loading)|\s+(error)(?:\s+as\s*\|\s*([A-Za-z_$][\w$]*)\s*\|)?)?\s*>/.exec(src.slice(i, i + 80));
        if (!head) this.fail('VIEW_SYNTAX', 'a route has `<template>`, and optionally `<template loading>` and `<template error as |e|>`', i, i + 1);
        at_('template', i);
        const open = i + head[0].length;
        const r = this.nodes(open, 'template');
        if (head[1]) loadingView = r.nodes;
        else if (head[2]) errorView = { param: head[3] ?? 'error', nodes: r.nodes };
        else {
          if (view) this.fail('MULTIPLE_VIEWS', 'a route has one main `<template>`', i);
          view = r.nodes;
        }
        i = skipTrivia(src, r.end + 2 + 'template'.length);
        i = this.expect(i, '>', 'to close `</template`');
        continue;
      }
      const word = ['before', 'load', 'after', 'defer'].find((w) => wordAt(src, i, w) && src[skipTrivia(src, i + w.length)] === '{');
      if (word) {
        at_(word, i);
        const open = skipTrivia(src, i + word.length);
        const close = skipBalanced(src, open);
        if (word === 'before') before = { text: src.slice(open, close), start: open };
        else if (word === 'after') after = { text: src.slice(open, close), start: open };
        else (word === 'load' ? load : defer).push(...this.loadEntries(open + 1, close - 1));
        i = close;
        continue;
      }
      at_('member', i);
      const m = this.member(i);
      members.push(m);
      i = m.span.end;
    }
    if (!view) this.fail('VIEW_SYNTAX', 'a route needs a `<template>`', start, nameEnd);
    return {
      kind: 'route',
      exported,
      isDefault,
      name,
      nameSpan: { start: nameStart, end: nameEnd },
      url,
      urlSpan,
      params,
      query,
      before,
      after,
      load,
      defer,
      members,
      view,
      loadingView,
      errorView,
      span: { start, end: i + 1 },
    };
  }

  /** `name: Type = default, …` inside `params { … }` or `query { … }`. */
  private urlInputs(from: number, to: number): UrlInput[] {
    const src = this.src;
    const out: UrlInput[] = [];
    let k = from;
    while (k < to) {
      k = skipTrivia(src, k);
      if (k >= to) break;
      let end = findAtDepth0(src, k, (j) => (src[j] === ',' || src[j] === '\n') && angleDepth(src, k, j) === 0, to);
      if (end === -1) end = to;
      const part = trimSrc(src, k, end);
      if (part.text) {
        const m = /^([A-Za-z_$][\w$]*)\s*(\?)?\s*:\s*([^=]+?)\s*(?:=\s*([\s\S]+))?$/.exec(part.text);
        if (!m) this.fail('ROUTE_HEADER', 'write `name: Type` or `name: Type = default`, e.g. `page: number = 1`', part.start, part.start + part.text.length);
        const def = m[4] ? { text: m[4].trim(), start: part.start + part.text.indexOf(m[4]) } : null;
        out.push({ name: m[1], type: m[3].trim(), optional: !!m[2] || !!def, default: def, span: { start: part.start, end: part.start + part.text.length } });
      }
      k = end + 1;
    }
    return out;
  }

  /** The lines of a `load { … }` or `defer { … }` block. */
  private loadEntries(from: number, to: number): LoadEntry[] {
    const src = this.src;
    const out: LoadEntry[] = [];
    let i = from;
    for (;;) {
      i = skipTrivia(src, i);
      if (i >= to) break;
      const nameStart = i;
      const { name, end: nameEnd } = this.ident(i, 'a name (`user = findRecord(…)`)');
      i = skipTrivia(src, nameEnd);
      let type: string | null = null;
      if (src[i] === ':') {
        const eq = findAtDepth0(src, i + 1, (k) => isPlainEquals(src, k), to);
        if (eq === -1) this.fail('LOAD_SYNTAX', 'expected `=` after the type', i);
        type = src.slice(i + 1, eq).trim();
        i = eq;
      }
      if (!isPlainEquals(src, i)) this.fail('LOAD_SYNTAX', `expected \`=\`: write \`${name} = findRecord(…)\``, i);
      i = skipTrivia(src, i + 1);
      let cache: LoadEntry['cache'] = null;
      for (const w of ['fresh', 'background'] as const) {
        if (wordAt(src, i, w)) {
          cache = w;
          i = skipTrivia(src, i + w.length);
          if (wordAt(src, i, w === 'fresh' ? 'background' : 'fresh')) this.fail('CACHE_WORDS', '`fresh` and `background` don\'t go together: `fresh` always re-requests, `background` shows the cached value first', i);
        }
      }
      let isAwait = false;
      if (wordAt(src, i, 'await')) {
        isAwait = true;
        i = skipTrivia(src, i + 5);
      }
      let end = readStatementEnd(src, i, (j) => j >= to || this.isMemberStart(j));
      if (end > to) end = to;
      const whole = trimSrc(src, i, end);
      if (!whole.text) this.fail('LOAD_SYNTAX', 'expected a request (`findRecord(…)`, `query(…)`) or `await call(…)`', i);
      const exprEnd = whole.start + whole.text.length;
      const c = findAtDepth0(src, whole.start, (k) => wordAt(src, k, 'catch'), exprEnd);
      let catchParam: string | null = null;
      let catchExpr: Src | null = null;
      let exprStop = exprEnd;
      if (c !== -1) {
        exprStop = c;
        let k = skipTrivia(src, c + 5);
        if (src[k] === '(') {
          const pEnd = skipBalanced(src, k);
          catchParam = src.slice(k + 1, pEnd - 1).trim() || null;
          k = skipTrivia(src, pEnd);
        }
        if (!(src[k] === '=' && src[k + 1] === '>')) this.fail('CATCH_SYNTAX', 'expected `=>`: write `… catch => fallback`', k);
        catchExpr = trimSrc(src, k + 2, exprEnd);
      }
      const expr = trimSrc(src, whole.start, exprStop);
      out.push({ name, type, cache, isAwait, expr, catchParam, catchExpr, span: { start: nameStart, end }, nameSpan: { start: nameStart, end: nameEnd } });
      i = end;
    }
    return out;
  }

  private source(start: number): SourceMember {
    const src = this.src;
    let i = skipTrivia(src, start + 'source'.length);
    const nameStart = i;
    const { name, end: nameEnd } = this.ident(i, 'a source name');
    i = skipTrivia(src, nameEnd);
    let type: string | null = null;
    const isOp = (k: number) => (src[k] === ':' && src[k + 1] === '=') || isPlainEquals(src, k);
    if (src[i] === ':' && src[i + 1] !== '=') {
      const w = findAtDepth0(src, i + 1, isOp);
      if (w === -1) this.fail('SOURCE_SYNTAX', 'sources are declared `source name: Type := initial` (or `= linked` to follow a value)', i);
      type = src.slice(i + 1, w).trim();
      i = w;
    }
    const linked = isPlainEquals(src, i);
    if (!linked && !(src[i] === ':' && src[i + 1] === '=')) {
      this.fail('SOURCE_SYNTAX', 'sources are declared with `:=` (`source count := 0`), or `=` to follow a value (`source status = @status`)', i);
    }
    i = skipTrivia(src, i + (linked ? 1 : 2));
    const end = readStatementEnd(src, i, this.isMemberStart);
    const init = trimSrc(src, i, end);
    if (!init.text) this.fail('SOURCE_SYNTAX', 'expected an initial value', i);
    return { kind: 'source', name, type, init, linked, span: { start, end }, nameSpan: { start: nameStart, end: nameEnd } };
  }

  private equation(start: number): EquationMember | AwaitMember {
    const src = this.src;
    const nameStart = start;
    const { name, end: nameEnd } = this.ident(start, 'a name');
    let i = skipTrivia(src, nameEnd);
    if (src[i] === ':' && src[i + 1] === '=') {
      this.fail(
        'WRITE_OUTSIDE_ACTION',
        `\`${name} := …\` is a write, and writes happen in actions and event handlers. To declare state, write \`source ${name} := …\``,
        nameStart,
        i + 2,
      );
    }
    let type: string | null = null;
    if (src[i] === ':') {
      const eq = findAtDepth0(src, i + 1, (k) => isPlainEquals(src, k));
      if (eq === -1) this.fail('EQUATION_SYNTAX', 'expected `=` after the type', i);
      type = src.slice(i + 1, eq).trim();
      i = eq;
    }
    if (!isPlainEquals(src, i)) {
      this.fail('EQUATION_SYNTAX', 'expected `=` (equations are written `name = expression`)', i);
    }
    i = skipTrivia(src, i + 1);
    const end = readStatementEnd(src, i, this.isMemberStart);
    const expr = trimSrc(src, i, end);
    if (!expr.text) this.fail('EQUATION_SYNTAX', 'expected an expression', i);
    const span = { start, end };
    const nameSpan = { start: nameStart, end: nameEnd };
    if (wordAt(src, expr.start, 'await')) {
      const callStart = skipTrivia(src, expr.start + 5);
      const exprEnd = expr.start + expr.text.length;
      const c = findAtDepth0(src, callStart, (k) => wordAt(src, k, 'catch'), exprEnd);
      let catchParam: string | null = null;
      let catchExpr: Src | null = null;
      let callEnd = exprEnd;
      if (c !== -1) {
        callEnd = c;
        let k = skipTrivia(src, c + 5);
        if (src[k] === '(') {
          const pEnd = skipBalanced(src, k);
          catchParam = src.slice(k + 1, pEnd - 1).trim() || null;
          if (catchParam && !/^[A-Za-z_$][\w$]*$/.test(catchParam)) {
            this.fail('CATCH_SYNTAX', 'the catch parameter is a single name: `catch (e) => …`', k + 1, pEnd - 1);
          }
          k = skipTrivia(src, pEnd);
        }
        if (!(src[k] === '=' && src[k + 1] === '>')) {
          this.fail('CATCH_SYNTAX', 'expected `=>`: write `await … catch (e) => fallback`', k);
        }
        catchExpr = trimSrc(src, k + 2, exprEnd);
        if (!catchExpr.text) this.fail('CATCH_SYNTAX', 'expected a fallback expression after `=>`', k + 2);
      }
      const call = trimSrc(src, callStart, callEnd);
      if (!call.text) this.fail('AWAIT_SYNTAX', 'expected an expression after `await`', callStart);
      return { kind: 'await', name, type, expr: call, catchParam, catchExpr, span, nameSpan };
    }
    return { kind: 'equation', name, type, expr, span, nameSpan };
  }

  private machine(start: number): MachineMember {
    const src = this.src;
    let i = skipTrivia(src, start + 'machine'.length);
    const nameStart = i;
    const { name, end: nameEnd } = this.ident(i, 'a machine name');
    i = skipTrivia(src, nameEnd);
    if (!isPlainEquals(src, i)) this.fail('MACHINE_SYNTAX', 'write `machine name = { initial: …, states: { … } }` or `machine name = someMachine`', i);
    i = skipTrivia(src, i + 1);
    const end = readStatementEnd(src, i, this.isMemberStart);
    const expr = trimSrc(src, i, end);
    if (!expr.text) this.fail('MACHINE_SYNTAX', 'expected a machine config or machine logic', i);
    return { kind: 'machine', name, expr, span: { start, end }, nameSpan: { start: nameStart, end: nameEnd } };
  }

  private action(start: number): ActionMember {
    const src = this.src;
    this.lastActionStart = start;
    let i = skipTrivia(src, start + 'action'.length);
    const nameStart = i;
    const { name, end: nameEnd } = this.ident(i, 'an action name');
    i = skipTrivia(src, nameEnd);
    if (src[i] !== '(') this.fail('EXPECTED', 'expected `(` after the action name', i);
    const pEnd = skipBalanced(src, i);
    const params = { text: src.slice(i + 1, pEnd - 1), start: i + 1 };
    i = skipTrivia(src, pEnd);
    let policy: ActionMember['policy'] = null;
    const affects: { name: string; span: Span }[] = [];
    for (let word = readIdent(src, i); word; word = readIdent(src, i)) {
      if (word === 'affects') {
        // `affects users, posts`: refreshed when the action succeeds.
        i = skipTrivia(src, i + word.length);
        for (;;) {
          const n = readIdent(src, i);
          if (!n) this.fail('AFFECTS_SYNTAX', 'expected a loaded value after `affects`: `affects users`', i);
          affects.push({ name: n, span: { start: i, end: i + n.length } });
          i = skipTrivia(src, i + n.length);
          if (src[i] !== ',') break;
          i = skipTrivia(src, i + 1);
        }
        continue;
      }
      if (!['drop', 'restartable', 'enqueue', 'keepLatest'].includes(word)) {
        this.fail('ACTION_POLICY', `\`${word}\` is not a concurrency policy: use drop, restartable, enqueue or keepLatest (or \`affects x\`)`, i, i + word.length);
      }
      if (policy) this.fail('ACTION_POLICY', 'an action has one concurrency policy', i, i + word.length);
      policy = word as ActionMember['policy'];
      i = skipTrivia(src, i + word.length);
    }
    if (src[i] !== '{') this.fail('EXPECTED', 'expected `{` to open the action body', i);
    const bEnd = skipBalanced(src, i);
    return {
      kind: 'action',
      name,
      params,
      policy,
      affects,
      body: { text: src.slice(i, bEnd), start: i },
      ...this.actionCatch(bEnd),
      nameSpan: { start: nameStart, end: nameEnd },
    };
  }

  /** An optional `catch (e) { … }` after an action body. */
  private actionCatch(after: number): { catchParam: string | null; catchBody: Src | null; span: { start: number; end: number } } & { span: { start: number; end: number } } {
    const src = this.src;
    const start = after;
    const j = skipTrivia(src, after);
    if (!wordAt(src, j, 'catch')) return { catchParam: null, catchBody: null, span: { start: this.lastActionStart, end: after } };
    let k = skipTrivia(src, j + 5);
    let catchParam: string | null = null;
    if (src[k] === '(') {
      const pEnd = skipBalanced(src, k);
      catchParam = src.slice(k + 1, pEnd - 1).trim() || null;
      if (catchParam && !/^[A-Za-z_$][\w$]*$/.test(catchParam)) this.fail('CATCH_SYNTAX', 'the catch parameter is a single name: `catch (e) { … }`', k + 1, pEnd - 1);
      k = skipTrivia(src, pEnd);
    }
    if (src[k] !== '{') this.fail('CATCH_SYNTAX', 'expected `{` to open the catch block', k);
    const bEnd = skipBalanced(src, k);
    void start;
    return { catchParam, catchBody: { text: src.slice(k, bEnd), start: k }, span: { start: this.lastActionStart, end: bEnd } };
  }

  private lastActionStart = 0;

  private service(start: number): ServiceMember {
    const src = this.src;
    let i = skipTrivia(src, start + 'service'.length);
    const nameStart = i;
    const { name, end: nameEnd } = this.ident(i, 'a service name');
    i = skipTrivia(src, nameEnd);
    let type: string | null = null;
    let registryName = name;
    const end = readStatementEnd(src, i, this.isMemberStart);
    const rest = src.slice(i, end).trim();
    if (rest) {
      const m = /^(?::\s*([\s\S]*?))?\s*(?:=\s*(['"])([\w\-/@]+)\2)?$/.exec(rest);
      if (!m) this.fail('SERVICE_SYNTAX', "write `service name: Type`, or `service name: Type = 'registry-name'`", i, end);
      type = m[1]?.trim() || null;
      if (m[3]) registryName = m[3];
    }
    return { kind: 'service', name, type, registryName, span: { start, end }, nameSpan: { start: nameStart, end: nameEnd } };
  }

  private effect(start: number): EffectMember {
    const src = this.src;
    let i = skipTrivia(src, start + 'effect'.length);
    if (src[i] !== '(') this.fail('EXPECTED', 'expected `(` with the values the effect reacts to, e.g. `effect (count) { … }`', i);
    const pEnd = skipBalanced(src, i);
    const deps: Src[] = [];
    let k = i + 1;
    while (k < pEnd - 1) {
      let comma = findAtDepth0(src, k, (j) => src[j] === ',', pEnd - 1);
      if (comma === -1) comma = pEnd - 1;
      const dep = trimSrc(src, k, comma);
      if (dep.text) deps.push(dep);
      k = comma + 1;
    }
    i = skipTrivia(src, pEnd);
    if (src[i] !== '{') this.fail('EXPECTED', 'expected `{` to open the effect body', i);
    const bEnd = skipBalanced(src, i);
    return { kind: 'effect', deps, body: { text: src.slice(i, bEnd), start: i }, span: { start, end: bEnd } };
  }

  // ---------------------------------------------------------------------------
  // Markup (Glimmer-style, with single braces and JavaScript expressions)

  /**
   * Parses markup from `i`. With `closeTag`, stops at `</closeTag`. With
   * `inBlock`, stops at a block control tag (`{else …}` or `{/…}`). Returns
   * the index of the stopping character.
   */
  private nodes(i: number, closeTag: string | null, inBlock = false): { nodes: MarkupNode[]; end: number } {
    const src = this.src;
    const nodes: MarkupNode[] = [];
    for (;;) {
      if (i >= src.length) {
        this.fail('EXPECTED', closeTag ? `expected \`</${closeTag}>\`` : 'expected a closing `{/…}`', i);
      }
      const ch = src[i];
      if (ch === '<') {
        if (src[i + 1] === '/') {
          if (!closeTag) this.fail('UNEXPECTED_CLOSE_TAG', 'unexpected closing tag', i);
          return { nodes, end: i };
        }
        if (src.startsWith('<!--', i)) {
          const end = src.indexOf('-->', i);
          if (end === -1) this.fail('UNTERMINATED_COMMENT', 'unterminated HTML comment', i);
          i = end + 3;
          continue;
        }
        const el = this.element(i);
        nodes.push(el);
        i = el.span.end;
        continue;
      }
      if (ch === '{' && src[i + 1] === '{') {
        if (this.isControl(i)) {
          if (inBlock && !closeTag) return { nodes, end: i };
          this.fail('UNEXPECTED_BLOCK_TAG', `unexpected \`${src.slice(i, rawEnd(src, i))}\``, i, rawEnd(src, i));
        }
        const r = this.raw(i);
        if (r.node) nodes.push(r.node);
        i = r.end;
        continue;
      }
      if (ch === '{') {
        if (this.isControl(i)) {
          if (inBlock && !closeTag) return { nodes, end: i };
          const what = closeTag ? `before \`</${closeTag}>\`` : 'outside a block';
          this.fail('UNEXPECTED_BLOCK_TAG', `unexpected \`${src.slice(i, skipBalanced(src, i))}\` ${what}`, i, skipBalanced(src, i));
        }
        const node = this.mustache(i);
        if (node.node) nodes.push(node.node);
        i = node.end;
        continue;
      }
      let j = i;
      let text = '';
      while (j < src.length && src[j] !== '<' && src[j] !== '{') {
        if (src[j] === '\\' && src[j + 1] === '{') {
          text += '{';
          j += 2;
          continue;
        }
        text += src[j++];
      }
      nodes.push({ kind: 'text', text, span: { start: i, end: j } });
      i = j;
    }
  }

  /** True if a `{else …}` or `{/…}` tag starts at `i`. */
  private isControl(i: number): boolean {
    const j = skipTrivia(this.src, i + (this.src[i + 1] === '{' ? 2 : 1));
    return this.src[j] === '/' || wordAt(this.src, j, 'else') || (this.matchDepth > 0 && this.src[i + 1] !== '{' && wordAt(this.src, j, 'when'));
  }

  private matchDepth = 0;

  /** `{{…}}` in content: a comment, a raw Glimmer block, or a raw mustache. */
  private raw(start: number): { node: MarkupNode | null; end: number } {
    const src = this.src;
    if (src.startsWith('{{!--', start)) {
      const e = src.indexOf('--}}', start);
      if (e === -1) this.fail('UNTERMINATED_COMMENT', 'unterminated `{{!-- … --}}` comment', start);
      return { node: null, end: e + 4 };
    }
    const end = rawEnd(src, start);
    if (src[start + 2] === '!') return { node: null, end };
    const j = skipTrivia(src, start + 2);
    if (src[j] === '#') return this.rawBlock(start, j, end);
    return { node: { kind: 'raw', text: trimSrc(src, start + 2, end - 2), span: { start, end } }, end };
  }

  private rawBlock(start: number, hash: number, openEnd: number): { node: MarkupNode; end: number } {
    const src = this.src;
    const open = trimSrc(src, hash + 1, openEnd - 2);
    const name = /^[@\w-]+(?:\.[\w-]+)*/.exec(open.text)?.[0];
    if (!name) this.fail('RAW_BLOCK', 'expected a block name after `{{#`', hash);
    const params = /\bas\s*\|([^|]*)\|\s*$/.exec(open.text)?.[1].trim().split(/\s+/).filter(Boolean) ?? [];
    const branches: { head: Src | null; body: MarkupNode[] }[] = [];
    let head: Src | null = null;
    let i = openEnd;
    for (;;) {
      const r = this.nodes(i, null, true);
      branches.push({ head, body: r.nodes });
      if (src[r.end + 1] !== '{') this.fail('MISMATCHED_BLOCK', `\`{{#${name}}}\` is closed by \`{{/${name}}}\`, not a single-brace tag`, r.end);
      const end = rawEnd(src, r.end);
      const inner = src.slice(r.end + 2, end - 2).trim();
      if (inner.startsWith('/')) {
        if (inner.slice(1).trim() !== name) this.fail('MISMATCHED_BLOCK', `\`{{#${name}}}\` is closed by \`{{${inner}}}\``, r.end, end);
        return { node: { kind: 'rawBlock', name, open, params, branches, span: { start, end } }, end };
      }
      head = trimSrc(src, r.end + 2, end - 2);
      i = end;
    }
  }

  /** Parses `{…}` in content: a comment, `{yield}`, a block, or an expression. */
  private mustache(start: number): { node: MarkupNode | null; end: number } {
    const src = this.src;
    if (src.startsWith('{!--', start)) {
      const end = src.indexOf('--}', start);
      if (end === -1) this.fail('UNTERMINATED_COMMENT', 'unterminated `{!-- … --}` comment', start);
      return { node: null, end: end + 3 };
    }
    const end = skipBalanced(src, start);
    if (src[start + 1] === '!') return { node: null, end };
    const j = skipTrivia(src, start + 1);
    if (src[j] === '#') return this.block(start, j);
    const inner = src.slice(start + 1, end - 1);
    if (/^\s*yield\b/.test(inner)) {
      let rest = inner.replace(/^\s*yield\b/, '');
      let to: string | null = null;
      const t = /\s+to\s*=\s*(["'])([A-Za-z][\w-]*)\1\s*$/.exec(rest);
      if (t) {
        to = t[2];
        rest = rest.slice(0, t.index);
      }
      const values: Src[] = [];
      const base = start + 1 + inner.indexOf('yield') + 5;
      let k = 0;
      while (k < rest.length) {
        let comma = findAtDepth0(rest, k, (q) => rest[q] === ',');
        if (comma === -1) comma = rest.length;
        const v = trimSrc(src, base + k, base + comma);
        if (v.text) values.push(v);
        k = comma + 1;
      }
      return { node: { kind: 'yield', to, values, span: { start, end } }, end };
    }
    if (/^\s*outlet\s*$/.test(inner)) return { node: { kind: 'outlet', span: { start, end } }, end };
    if (!stripComments(inner).trim()) return { node: null, end };
    return { node: { kind: 'expr', expr: trimSrc(src, start + 1, end - 1), span: { start, end } }, end };
  }

  /** Reads a control tag at `i`: `{else}`, `{else if cond}`, `{else as |e|}` or `{/name}`. */
  private control(i: number):
    | { kind: 'close'; name: string; end: number }
    | { kind: 'when'; values: Src[]; end: number }
    | { kind: 'else'; cond: Src | null; param: string | null; section?: 'loading' | 'error'; end: number } {
    const src = this.src;
    const end = skipBalanced(src, i);
    let j = skipTrivia(src, i + 1);
    if (src[j] === '/') {
      const name = src.slice(j + 1, end - 1).trim();
      return { kind: 'close', name, end };
    }
    if (wordAt(src, j, 'when')) {
      const values: Src[] = [];
      let k = j + 4;
      while (k < end - 1) {
        let comma = findAtDepth0(src, k, (q) => src[q] === ',', end - 1);
        if (comma === -1) comma = end - 1;
        const v = trimSrc(src, k, comma);
        if (v.text) values.push(v);
        k = comma + 1;
      }
      if (!values.length) this.fail('MATCH_SYNTAX', 'expected a value after `when`: `{when "pending"}`', i, end);
      return { kind: 'when', values, end };
    }
    j = skipTrivia(src, j + 4);
    if (wordAt(src, j, 'if')) {
      const cond = trimSrc(src, j + 2, end - 1);
      if (!cond.text) this.fail('EMPTY_EXPRESSION', 'expected a condition after `else if`', j);
      return { kind: 'else', cond, param: null, end };
    }
    const rest = src.slice(j, end - 1).trim();
    if (!rest) return { kind: 'else', cond: null, param: null, end };
    if (rest === 'loading') return { kind: 'else', cond: null, param: null, section: 'loading', end };
    const em = /^error(?:\s+as\s*\|\s*([A-Za-z_$][\w$]*)\s*\|)?$/.exec(rest);
    if (em) return { kind: 'else', cond: null, param: em[1] ?? 'error', section: 'error', end };
    const m = /^as\s*\|\s*([A-Za-z_$][\w$]*)\s*\|$/.exec(rest);
    if (!m) this.fail('BLOCK_SYNTAX', 'expected `{else}`, `{else if …}` or `{else as |e|}`', i, end);
    return { kind: 'else', cond: null, param: m[1], end };
  }

  /** Parses a section of a block and the control tag that ends it. */
  private section(i: number) {
    const r = this.nodes(i, null, true);
    return { nodes: r.nodes, ctl: this.control(r.end) };
  }

  private expectClose(ctl: { kind: string; name?: string; end: number }, kw: string, at: number): number {
    if (ctl.kind !== 'close') this.fail('BLOCK_SYNTAX', `expected \`{/${kw}}\``, at);
    if (ctl.name !== kw) this.fail('MISMATCHED_BLOCK', `\`{#${kw}}\` is closed by \`{/${ctl.name}}\``, at);
    return ctl.end;
  }

  private block(start: number, hash: number): { node: MarkupNode; end: number } {
    const src = this.src;
    const kw = src.startsWith('each-in', hash + 1) ? 'each-in' : src.startsWith('in-element', hash + 1) ? 'in-element' : readIdent(src, hash + 1);
    const headerEnd = skipBalanced(src, start);
    const header = trimSrc(src, hash + 1 + kw.length, headerEnd - 1);
    switch (kw) {
      case 'if':
      case 'unless': {
        if (!header.text) this.fail('EMPTY_EXPRESSION', `expected a condition after \`{#${kw}\``, hash);
        const branches: { cond: Src | null; negate: boolean; body: MarkupNode[] }[] = [];
        let cond: Src | null = header;
        let negate = kw === 'unless';
        let s = this.section(headerEnd);
        for (;;) {
          branches.push({ cond, negate, body: s.nodes });
          const ctl = s.ctl;
          if (ctl.kind === 'close') {
            const end = this.expectClose(ctl, kw, ctl.end - 1);
            return { node: { kind: 'if', branches, span: { start, end } }, end };
          }
          if (ctl.kind === 'when') this.fail('BLOCK_SYNTAX', '`{when}` belongs to `{#match}`', ctl.end);
          if (ctl.section) this.fail('BLOCK_SYNTAX', `\`{else ${ctl.section}}\` belongs to \`{#await}\``, ctl.end);
          if (cond === null) this.fail('BLOCK_SYNTAX', `expected \`{/${kw}}\` after \`{else}\``, ctl.end);
          if (ctl.param) this.fail('BLOCK_SYNTAX', '`{else as |…|}` belongs to `{#errored}`', ctl.end);
          cond = ctl.cond;
          negate = false;
          s = this.section(ctl.end);
        }
      }
      case 'each': {
        let text = header.text;
        const as = /\s+as\s*\|\s*([A-Za-z_$][\w$]*)\s*(?:,?\s*([A-Za-z_$][\w$]*))?\s*\|\s*$/.exec(text);
        if (!as) this.fail('EACH_SYNTAX', 'write `{#each list as |item|}` (optionally `key="id"` and an index: `as |item i|`)', start, headerEnd);
        text = text.slice(0, as.index);
        let key: string | null = null;
        const k = /\s+key\s*=\s*(["'])([^"']*)\1\s*$/.exec(text);
        if (k) {
          key = k[2];
          text = text.slice(0, k.index);
        }
        const list = { text: text.trim(), start: header.start };
        if (!list.text) this.fail('EMPTY_EXPRESSION', 'expected a list after `{#each`', hash);
        const body = this.section(headerEnd);
        let inverse: MarkupNode[] | null = null;
        let ctl = body.ctl;
        if (ctl.kind === 'else') {
          if (ctl.cond || ctl.param) this.fail('BLOCK_SYNTAX', '`{#each}` takes a plain `{else}`', ctl.end);
          const inv = this.section(ctl.end);
          inverse = inv.nodes;
          ctl = inv.ctl;
        }
        const end = this.expectClose(ctl, 'each', ctl.end - 1);
        return {
          node: { kind: 'each', item: as[1], index: as[2] ?? null, list, key, body: body.nodes, inverse, span: { start, end } },
          end,
        };
      }
      case 'loading':
      case 'errored': {
        if (header.text) this.fail('BLOCK_SYNTAX', `\`{#${kw}}\` takes no arguments`, header.start, header.start + header.text.length);
        const body = this.section(headerEnd);
        let fallback: MarkupNode[] = [];
        let param = 'error';
        let ctl = body.ctl;
        if (ctl.kind === 'else') {
          if (ctl.cond) this.fail('BLOCK_SYNTAX', `\`{#${kw}}\` takes \`{else}\`, not \`{else if}\``, ctl.end);
          if (ctl.param) {
            if (kw === 'loading') this.fail('BLOCK_SYNTAX', '`{#loading}` takes a plain `{else}`', ctl.end);
            param = ctl.param;
          }
          const fb = this.section(ctl.end);
          fallback = fb.nodes;
          ctl = fb.ctl;
        }
        const end = this.expectClose(ctl, kw, ctl.end - 1);
        const node: MarkupNode =
          kw === 'loading'
            ? { kind: 'loading', body: body.nodes, fallback, span: { start, end } }
            : { kind: 'errored', param, body: body.nodes, fallback, span: { start, end } };
        return { node, end };
      }
      case 'await': {
        // {#await} body {else loading} … {else error as |e|} … {/await}:
        // {#loading} inside {#errored}, in one block.
        if (header.text) this.fail('BLOCK_SYNTAX', '`{#await}` takes no arguments: it covers the loaded values its body reads', header.start, header.start + header.text.length);
        const body = this.section(headerEnd);
        let ctl = body.ctl;
        let loading: MarkupNode[] = [];
        let error: { param: string; nodes: MarkupNode[] } | null = null;
        while (ctl.kind === 'else') {
          if (!ctl.section) this.fail('BLOCK_SYNTAX', '`{#await}` takes `{else loading}` and `{else error as |e|}`', ctl.end);
          const which = ctl.section;
          const param = ctl.param ?? 'error';
          const s = this.section(ctl.end);
          if (which === 'loading') {
            if (error) this.fail('BLOCK_SYNTAX', 'put `{else loading}` before `{else error}`', ctl.end);
            loading = s.nodes;
          } else {
            if (error) this.fail('BLOCK_SYNTAX', '`{else error}` appears twice', ctl.end);
            error = { param, nodes: s.nodes };
          }
          ctl = s.ctl;
        }
        if (ctl.kind === 'when') this.fail('BLOCK_SYNTAX', '`{when}` belongs to `{#match}`', ctl.end);
        const end = this.expectClose(ctl, 'await', ctl.end - 1);
        const inner: MarkupNode = { kind: 'loading', body: body.nodes, fallback: loading, span: { start, end } };
        // Without `{else error}` failures still have to be handled somewhere
        // (an outer {#errored}, or `catch`), so only wrap when it's given.
        const node: MarkupNode = error ? { kind: 'errored', param: error.param, body: [inner], fallback: error.nodes, span: { start, end } } : inner;
        return { node, end };
      }
      case 'match': {
        // {#match subject}{when "a", "b"} … {when "c"} … {else} … {/match}
        if (!header.text) this.fail('EMPTY_EXPRESSION', 'expected a value after `{#match`', hash);
        this.matchDepth++;
        let s = this.section(headerEnd);
        if (s.nodes.some((n) => n.kind !== 'text' || n.text.trim())) this.fail('MATCH_SYNTAX', '`{#match}` starts with a `{when …}` case', headerEnd);
        const branches: IfBranch[] = [];
        const cases: Src[] = [];
        let hasElse = false;
        for (;;) {
          const ctl = s.ctl;
          if (ctl.kind === 'close') {
            this.matchDepth--;
            const end = this.expectClose(ctl, 'match', ctl.end - 1);
            if (!branches.length) this.fail('MATCH_SYNTAX', '`{#match}` needs at least one `{when …}`', start, headerEnd);
            return { node: { kind: 'if', branches, match: hasElse ? undefined : { subject: header, cases }, span: { start, end } }, end };
          }
          if (hasElse) this.fail('MATCH_SYNTAX', '`{else}` is the last case of `{#match}`', ctl.end);
          let cond: Src | null = null;
          if (ctl.kind === 'when') {
            cases.push(...ctl.values);
            // `(subject) === (a) || (subject) === (b)`, with the subject at its own position.
            const parts = ctl.values.map((v) => `(${header.text}) === (${v.text})`);
            cond = { text: parts.join(' || '), start: header.start - 1 };
          } else {
            if (ctl.cond || ctl.param || ctl.section) this.fail('MATCH_SYNTAX', '`{#match}` takes `{when …}` cases and a plain `{else}`', ctl.end);
            hasElse = true;
          }
          const next = this.section(ctl.end);
          branches.push({ cond, negate: false, body: next.nodes });
          s = next;
        }
      }
      case 'let':
      case 'each-in': {
        const as = /\s+as\s*\|([^|]*)\|\s*$/.exec(header.text);
        if (!as) this.fail('BLOCK_SYNTAX', `write \`{#${kw} … as |name|}\``, start, headerEnd);
        const params = as[1].trim().split(/[\s,]+/).filter(Boolean);
        const text = header.text.slice(0, as.index);
        const body = this.section(headerEnd);
        let ctl = body.ctl;
        let inverse: MarkupNode[] | null = null;
        if (kw === 'each-in' && ctl.kind === 'else') {
          const inv = this.section(ctl.end);
          inverse = inv.nodes;
          ctl = inv.ctl;
        }
        const end = this.expectClose(ctl, kw, ctl.end - 1);
        if (kw === 'each-in') {
          return { node: { kind: 'eachIn', object: { text: text.trim(), start: header.start }, params, body: body.nodes, inverse, span: { start, end } }, end };
        }
        const values: Src[] = [];
        let k = 0;
        while (k < text.length) {
          let comma = findAtDepth0(text, k, (q) => text[q] === ',');
          if (comma === -1) comma = text.length;
          const v = trimSrc(src, header.start + k, header.start + comma);
          if (v.text) values.push(v);
          k = comma + 1;
        }
        if (values.length !== params.length) this.fail('BLOCK_SYNTAX', `\`{#let}\` binds one name per value: ${values.length} value(s), ${params.length} name(s)`, start, headerEnd);
        return { node: { kind: 'let', values, params, body: body.nodes, span: { start, end } }, end };
      }
      case 'in-element': {
        if (!header.text) this.fail('EMPTY_EXPRESSION', 'expected the element to render into', hash);
        const body = this.section(headerEnd);
        const end = this.expectClose(body.ctl, kw, body.ctl.end - 1);
        return { node: { kind: 'inElement', target: header, body: body.nodes, span: { start, end } }, end };
      }
      default:
        this.fail('UNKNOWN_BLOCK', `unknown block \`{#${kw}}\`: blocks are #if, #unless, #match, #each, #each-in, #let, #in-element, #await, #loading and #errored (use \`{{#${kw} …}}\` for any other Glimmer block)`, hash, hash + 1 + kw.length);
    }
  }

  private element(start: number): MarkupNode {
    const src = this.src;
    let i = start + 1;
    const m = /^(?::[A-Za-z][\w-]*|@?[A-Za-z][\w\-.:]*)/.exec(src.slice(i));
    if (!m) this.fail('TAG_NAME', 'expected a tag name after `<`', i);
    const tag = m[0];
    i += tag.length;
    const attrs: Attr[] = [];
    const modifiers: Modifier[] = [];
    const blockParams: string[] = [];
    const binds: { target: Src; span: Span }[] = [];
    let selfClosing = false;
    for (;;) {
      i = skipTrivia(src, i);
      if (src.startsWith('/>', i)) {
        selfClosing = true;
        i += 2;
        break;
      }
      if (src[i] === '>') {
        i++;
        break;
      }
      if (i >= src.length) this.fail('EXPECTED', `expected \`>\` to close \`<${tag}\``, start);
      const aStart = i;
      if (src[i] === '{' && src[i + 1] === '{') {
        const end = rawEnd(src, i);
        modifiers.push({ name: 'raw', text: trimSrc(src, i + 2, end - 2), span: { start: i, end } });
        i = end;
        continue;
      }
      if (src[i] === '{') {
        const end = skipBalanced(src, i);
        const inner = src.slice(i + 1, end - 1);
        const bm = /^\s*bind\s+/.exec(inner);
        if (bm) {
          const target = trimSrc(src, i + 1 + bm[0].length, end - 1);
          if (!target.text) this.fail('EMPTY_EXPRESSION', 'expected a source after `bind`: `{bind name}`', i, end);
          binds.push({ target, span: { start: i, end } });
          i = end;
          continue;
        }
        const mm = /^\s*on\s+(["'])([\w:-]+)\1\s+/.exec(inner);
        if (!mm) {
          if (/^\s*[A-Za-z_$@][\w$.-]*(\s|$)/.test(inner) && !/^\s*on\b/.test(inner)) {
            // Any other modifier, in Glimmer argument syntax: `{tooltip "Hi" placement="top"}`.
            modifiers.push({ name: 'raw', text: trimSrc(src, i + 1, end - 1), span: { start: i, end } });
            i = end;
            continue;
          }
          this.fail('MODIFIER_SYNTAX', 'in a tag, `{…}` is a modifier: `{on "click" handler}`, or another modifier like `{tooltip "Hi"}`', i, end);
        }
        const handler = trimSrc(src, i + 1 + mm[0].length, end - 1);
        if (!handler.text) this.fail('EMPTY_EXPRESSION', 'expected a handler after the event name', i);
        modifiers.push({ name: 'on', event: mm[2], handler, span: { start: i, end } });
        i = end;
        continue;
      }
      if (wordAt(src, i, 'as') && src[skipTrivia(src, i + 2)] === '|') {
        const open = skipTrivia(src, i + 2);
        const close = src.indexOf('|', open + 1);
        if (close === -1) this.fail('BLOCK_PARAMS', 'expected a closing `|`', open);
        const names = src.slice(open + 1, close).trim().split(/[\s,]+/).filter(Boolean);
        for (const n of names) if (!/^[A-Za-z_$][\w$]*$/.test(n)) this.fail('BLOCK_PARAMS', `\`${n}\` is not a valid name`, open + 1, close);
        blockParams.push(...names);
        i = close + 1;
        continue;
      }
      if (src.startsWith('...attributes', i)) {
        i += '...attributes'.length;
        attrs.push({ name: '...attributes', value: { kind: 'bool' }, span: { start: aStart, end: i } });
        continue;
      }
      const nm = /^[^\s=/>{}"']+/.exec(src.slice(i));
      if (!nm) this.fail('ATTR_NAME', 'expected an attribute name', i);
      const name = nm[0];
      i += name.length;
      const afterName = skipTrivia(src, i);
      if (src[afterName] === '=') {
        i = skipTrivia(src, afterName + 1);
        if (src[i] === '"' || src[i] === "'") {
          const r = this.attrString(i);
          attrs.push({ name, value: r.value, span: { start: aStart, end: r.end } });
          i = r.end;
        } else if (src[i] === '{' && src[i + 1] === '{') {
          const end = rawEnd(src, i);
          attrs.push({ name, value: { kind: 'raw', text: trimSrc(src, i + 2, end - 2) }, span: { start: aStart, end } });
          i = end;
        } else if (src[i] === '{') {
          const end = skipBalanced(src, i);
          const expr = trimSrc(src, i + 1, end - 1);
          if (!expr.text) this.fail('EMPTY_EXPRESSION', 'expected an expression inside `{}`', i, end);
          attrs.push({ name, value: { kind: 'expr', expr }, span: { start: aStart, end } });
          i = end;
        } else {
          this.fail('ATTR_VALUE', 'attribute values are `"text"`, `"text {expr}"` or `{expr}`', i);
        }
      } else {
        attrs.push({ name, value: { kind: 'bool' }, span: { start: aStart, end: i } });
      }
    }
    for (const b of binds) this.lowerBind(tag, attrs, modifiers, b);
    let children: MarkupNode[] = [];
    const lower = tag.toLowerCase();
    if (!selfClosing && !(VOID_ELEMENTS.has(lower) && tag === lower)) {
      if (lower === 'style' || lower === 'script') {
        const close = src.indexOf(`</${tag}`, i);
        if (close === -1) this.fail('EXPECTED', `expected \`</${tag}>\``, start);
        children = [{ kind: 'text', text: src.slice(i, close), span: { start: i, end: close } }];
        i = close;
      } else {
        const r = this.nodes(i, tag);
        children = r.nodes;
        i = r.end;
      }
      const closeStart = i;
      i += 2;
      if (!src.startsWith(tag, i) || isTagChar(src[i + tag.length])) {
        const found = /^[\w\-.:]*/.exec(src.slice(i))![0];
        this.fail('MISMATCHED_TAG', `\`<${tag}>\` is closed by \`</${found}>\``, closeStart, i + found.length + 1);
      }
      i = skipTrivia(src, i + tag.length);
      i = this.expect(i, '>', `to close \`</${tag}\``);
    }
    return { kind: 'element', tag, attrs, modifiers, blockParams, children, span: { start, end: i } };
  }

  /**
   * `{bind name}`: two-way binding to a source. Becomes the property and the
   * listener that fit the element: `value` + `input` for text, `checked` +
   * `change` for checkboxes and radios, `valueAsNumber` for number and range
   * inputs, and a value-setting modifier for `<select>` (whose value can only
   * be set once its options exist).
   */
  private lowerBind(tag: string, attrs: Attr[], modifiers: Modifier[], b: { target: Src; span: Span }) {
    const t = b.target;
    const typeAttr = attrs.find((a) => a.name === 'type');
    const type = typeAttr?.value.kind === 'string' ? typeAttr.value.text.toLowerCase() : 'text';
    const lower = tag.toLowerCase();
    const has = (n: string) => attrs.some((a) => a.name === n);
    const conflict = (n: string) => {
      if (has(n)) this.fail('BIND_CONFLICT', `\`{bind ${t.text}}\` sets \`${n}\`: remove the \`${n}\` attribute`, b.span.start, b.span.end);
    };
    // A handler whose text puts the target at its own source position, so
    // diagnostics about it (writing a non-source, say) point at the right place.
    const handler = (prefix: string, suffix: string, event: string) => {
      modifiers.push({ name: 'on', event, handler: { text: `${prefix}${t.text}${suffix}`, start: t.start - prefix.length }, span: b.span });
    };
    const el = lower === 'select' ? 'HTMLSelectElement' : lower === 'textarea' ? 'HTMLTextAreaElement' : 'HTMLInputElement';
    if (lower === 'input' && type === 'checkbox') {
      conflict('checked');
      attrs.push({ name: 'checked', value: { kind: 'expr', expr: t }, span: b.span });
      handler('(__e: Event) => { ', ' := (__e.target as HTMLInputElement).checked }', 'change');
    } else if (lower === 'input' && type === 'radio') {
      conflict('checked');
      const v = attrs.find((a) => a.name === 'value');
      const value = v?.value.kind === 'string' ? JSON.stringify(v.value.text) : v?.value.kind === 'expr' ? `(${v.value.expr.text})` : null;
      if (!value) this.fail('BIND_RADIO', 'a bound radio button needs a `value`: `<input type="radio" value="a" {bind choice}>`', b.span.start, b.span.end);
      attrs.push({ name: 'checked', value: { kind: 'expr', expr: { text: `${t.text} === ${value}`, start: t.start } }, span: b.span });
      handler('() => { ', ` := ${value} }`, 'change');
    } else if (lower === 'input' && (type === 'number' || type === 'range')) {
      conflict('value');
      attrs.push({ name: 'value', value: { kind: 'expr', expr: t }, span: b.span });
      handler('(__e: Event) => { ', ' := (__e.target as HTMLInputElement).valueAsNumber }', 'input');
    } else if (lower === 'select') {
      conflict('value');
      modifiers.push({ name: 'setValue', value: t, span: b.span });
      handler('(__e: Event) => { ', ' := (__e.target as HTMLSelectElement).value as any }', 'change');
    } else {
      // Text inputs, textareas, and components that pass `...attributes` to one.
      conflict('value');
      attrs.push({ name: 'value', value: { kind: 'expr', expr: t }, span: b.span });
      handler('(__e: Event) => { ', ` := (__e.target as ${el}).value }`, 'input');
    }
  }

  /** A quoted attribute value, which may interpolate `{expr}`s (escape a brace as `\{`). */
  private attrString(i: number): { value: Attr['value']; end: number } {
    const src = this.src;
    const q = src[i];
    const parts: (string | Src)[] = [];
    let text = '';
    let j = i + 1;
    for (;;) {
      if (j >= src.length) this.fail('UNTERMINATED_STRING', 'unterminated attribute value', i);
      const ch = src[j];
      if (ch === q) break;
      if (ch === '\\' && src[j + 1] === '{') {
        text += '{';
        j += 2;
        continue;
      }
      if (ch === '{') {
        const end = skipBalanced(src, j);
        if (text) parts.push(text);
        text = '';
        const expr = trimSrc(src, j + 1, end - 1);
        if (!expr.text) this.fail('EMPTY_EXPRESSION', 'expected an expression inside `{}`', j, end);
        parts.push(expr);
        j = end;
        continue;
      }
      text += ch;
      j++;
    }
    if (text) parts.push(text);
    const end = j + 1;
    if (parts.every((p) => typeof p === 'string')) return { value: { kind: 'string', text: parts.join('') }, end };
    return { value: { kind: 'concat', parts }, end };
  }
}

/** The index after the `}}` that closes the mustache starting at `i` (`{{`). */
function rawEnd(src: string, i: number): number {
  let j = i + 2;
  while (j < src.length) {
    const ch = src[j];
    if (ch === '"' || ch === "'") {
      const close = src.indexOf(ch, j + 1);
      if (close === -1) break;
      j = close + 1;
      continue;
    }
    if (ch === '}' && src[j + 1] === '}') return j + 2;
    j++;
  }
  throw new ParseError('UNTERMINATED_MUSTACHE', 'expected `}}`', i, i + 2);
}

function isTagChar(ch: string | undefined): boolean {
  return !!ch && /[\w\-.:]/.test(ch);
}

/** True if `src[k]` is a lone `=` (not `==`, `=>`, `<=`, `>=`, `!=`, `:=`). */
function isPlainEquals(src: string, k: number): boolean {
  if (src[k] !== '=') return false;
  const prev = src[k - 1];
  const next = src[k + 1];
  return next !== '=' && next !== '>' && prev !== '=' && prev !== '!' && prev !== '<' && prev !== '>' && prev !== ':';
}

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}


/** The `<…>` nesting between `from` and `to`, ignoring `=>`. */
function angleDepth(src: string, from: number, to: number): number {
  let d = 0;
  for (let i = from; i < to; i++) {
    if (src[i] === '<') d++;
    else if (src[i] === '>' && src[i - 1] !== '=') d = Math.max(0, d - 1);
  }
  return d;
}
