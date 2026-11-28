import { parse as babelParse } from '@babel/parser';
import type {
  ActionMember,
  Attr,
  AwaitMember,
  ComponentItem,
  ConstItem,
  EffectMember,
  EquationMember,
  FnItem,
  ImportItem,
  ImportName,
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
  readIdent,
  readStatementEnd,
  skipBalanced,
  skipInlineTrivia,
  skipTrivia,
  wordAt,
} from './scan.js';

const TOP_WORDS = ['import', 'export', 'component', 'fn', 'const', 'type', 'interface'];
const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr',
]);

/** Pure-by-default import sources: request builders and other side-effect-free helpers. */
const PURE_MODULES = [/^@warp-drive\/utilities(\/|$)/, /\.gx$/];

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
        if (wordAt(src, j, 'component')) {
          const item = this.component(start, j, true, isDefault);
          items.push(item);
          i = item.span.end;
        } else if (isDefault) {
          this.fail('UNSUPPORTED_EXPORT', '`export default` must be followed by `component`', j);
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
          this.fail('UNSUPPORTED_EXPORT', 'expected `component`, `fn`, `const`, `type` or `interface` after `export`', j);
        }
      } else if (wordAt(src, i, 'component')) {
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
    return { kind: 'fn', exported, name, params, returnType, body, span: { start, end: bodyEnd }, nameSpan: { start: nameStart, end: nameEnd } };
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
    let i = skipTrivia(src, this.expectWord(at, 'component'));
    const nameStart = i;
    const { name, end: nameEnd } = this.ident(i, 'a component name');
    if (!/^[A-Z]/.test(name)) this.fail('COMPONENT_NAME', `component names start with a capital letter: \`${name}\``, nameStart, nameEnd);
    i = skipTrivia(src, nameEnd);
    let propsName: string | null = null;
    let propsType: string | null = null;
    if (src[i] === '(') {
      const pEnd = skipBalanced(src, i);
      const inner = src.slice(i + 1, pEnd - 1);
      if (inner.trim()) {
        const colon = findAtDepth0(inner, 0, (k) => inner[k] === ':');
        const nameText = (colon === -1 ? inner : inner.slice(0, colon)).trim();
        if (!/^[A-Za-z_$][\w$]*$/.test(nameText)) {
          this.fail('PROPS', 'components take a single parameter: `component Name(props: { … })`', i + 1, pEnd - 1);
        }
        propsName = nameText;
        propsType = colon === -1 ? null : inner.slice(colon + 1).trim() || null;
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
      propsName,
      propsType,
      members,
      view,
      span: { start, end: end + 1 },
      nameSpan: { start: nameStart, end: nameEnd },
    };
  }

  private isMemberStart = (j: number): boolean => {
    const src = this.src;
    const ch = src[j];
    if (ch === '}' || ch === '<') return true;
    for (const w of ['source', 'action', 'effect']) if (wordAt(src, j, w)) return true;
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
        if (sawView) this.fail('MULTIPLE_VIEWS', 'a component has one view', i);
        sawView = true;
        const r = this.nodes(i, null);
        view = r.nodes;
        i = r.end;
        continue;
      }
      if (sawView) this.fail('MEMBER_AFTER_VIEW', 'the view comes last in a component body', i);
      let m: Member;
      if (wordAt(src, i, 'source')) m = this.source(i);
      else if (wordAt(src, i, 'action')) m = this.action(i);
      else if (wordAt(src, i, 'effect')) m = this.effect(i);
      else if (readIdent(src, i)) m = this.equation(i);
      else this.fail('UNEXPECTED', 'expected `source`, `action`, `effect`, an equation (`name = …`) or the view (`<…>`)', i);
      members.push(m);
      i = m.span.end;
    }
  }

  private source(start: number): SourceMember {
    const src = this.src;
    let i = skipTrivia(src, start + 'source'.length);
    const nameStart = i;
    const { name, end: nameEnd } = this.ident(i, 'a source name');
    i = skipTrivia(src, nameEnd);
    let type: string | null = null;
    if (src[i] === ':' && src[i + 1] !== '=') {
      const w = findAtDepth0(src, i + 1, (k) => src[k] === ':' && src[k + 1] === '=');
      if (w === -1) this.fail('SOURCE_SYNTAX', 'sources are declared `source name: Type := initial`', i);
      type = src.slice(i + 1, w).trim();
      i = w;
    }
    if (!(src[i] === ':' && src[i + 1] === '=')) {
      this.fail('SOURCE_SYNTAX', 'sources are declared with `:=`, e.g. `source count := 0`', i);
    }
    i = skipTrivia(src, i + 2);
    const end = readStatementEnd(src, i, this.isMemberStart);
    const init = trimSrc(src, i, end);
    if (!init.text) this.fail('SOURCE_SYNTAX', 'expected an initial value', i);
    return { kind: 'source', name, type, init, span: { start, end }, nameSpan: { start: nameStart, end: nameEnd } };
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

  private action(start: number): ActionMember {
    const src = this.src;
    let i = skipTrivia(src, start + 'action'.length);
    const nameStart = i;
    const { name, end: nameEnd } = this.ident(i, 'an action name');
    i = skipTrivia(src, nameEnd);
    if (src[i] !== '(') this.fail('EXPECTED', 'expected `(` after the action name', i);
    const pEnd = skipBalanced(src, i);
    const params = { text: src.slice(i + 1, pEnd - 1), start: i + 1 };
    i = skipTrivia(src, pEnd);
    if (src[i] !== '{') this.fail('EXPECTED', 'expected `{` to open the action body', i);
    const bEnd = skipBalanced(src, i);
    return {
      kind: 'action',
      name,
      params,
      body: { text: src.slice(i, bEnd), start: i },
      span: { start, end: bEnd },
      nameSpan: { start: nameStart, end: nameEnd },
    };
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
  // Markup

  /**
   * Parses markup nodes from `i`. With `closeTag`, stops at `</closeTag`;
   * otherwise stops at a `}` (the end of the component body or of a block).
   * Returns the index of the stopping character.
   */
  private nodes(i: number, closeTag: string | null): { nodes: MarkupNode[]; end: number } {
    const src = this.src;
    const nodes: MarkupNode[] = [];
    for (;;) {
      if (i >= src.length) {
        this.fail('EXPECTED', closeTag ? `expected \`</${closeTag}>\`` : 'expected `}`', i);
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
      if (ch === '{') {
        const node = this.braced(i);
        if (node) nodes.push(node);
        i = node ? node.span.end : skipBalanced(src, i);
        continue;
      }
      if (ch === '}') {
        if (closeTag) this.fail('EXPECTED', `expected \`</${closeTag}>\` before \`}\``, i);
        return { nodes, end: i };
      }
      let j = i;
      while (j < src.length && src[j] !== '<' && src[j] !== '{' && src[j] !== '}') j++;
      nodes.push({ kind: 'text', text: src.slice(i, j), span: { start: i, end: j } });
      i = j;
    }
  }

  private element(start: number): MarkupNode {
    const src = this.src;
    let i = start + 1;
    const m = /^[A-Za-z][\w\-.:]*/.exec(src.slice(i));
    if (!m) this.fail('TAG_NAME', 'expected a tag name after `<`', i);
    const tag = m[0];
    i += tag.length;
    const attrs: Attr[] = [];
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
          const q = src[i];
          const end = src.indexOf(q, i + 1);
          if (end === -1) this.fail('UNTERMINATED_STRING', 'unterminated attribute value', i);
          attrs.push({ name, value: { kind: 'string', text: src.slice(i + 1, end) }, span: { start: aStart, end: end + 1 } });
          i = end + 1;
        } else if (src[i] === '{') {
          const end = skipBalanced(src, i);
          const expr = trimSrc(src, i + 1, end - 1);
          if (!expr.text) this.fail('EMPTY_EXPRESSION', 'expected an expression inside `{}`', i, end);
          attrs.push({ name, value: { kind: 'expr', expr }, span: { start: aStart, end } });
          i = end;
        } else {
          this.fail('ATTR_VALUE', 'attribute values are `"text"` or `{expression}`', i);
        }
      } else {
        attrs.push({ name, value: { kind: 'bool' }, span: { start: aStart, end: i } });
      }
    }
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
    return { kind: 'element', tag, attrs, children, span: { start, end: i } };
  }

  /** Parses `{…}` in markup: a control-flow block or an interpolated expression. */
  private braced(start: number): MarkupNode | null {
    const src = this.src;
    const j = skipTrivia(src, start + 1);
    if (wordAt(src, j, 'if')) return this.ifBlock(start, j);
    if (wordAt(src, j, 'for')) return this.forBlock(start, j);
    if (wordAt(src, j, 'loading')) return this.loadingBlock(start, j);
    if (wordAt(src, j, 'errored')) return this.erroredBlock(start, j);
    const end = skipBalanced(src, start);
    const inner = src.slice(start + 1, end - 1);
    if (!stripComments(inner).trim()) return null;
    return { kind: 'expr', expr: trimSrc(src, start + 1, end - 1), span: { start, end } };
  }

  /** Parses `{ nodes }` at `i` (which must be `{`) and returns the nodes and the index after `}`. */
  private blockBody(i: number, what: string): { nodes: MarkupNode[]; end: number } {
    if (this.src[i] !== '{') this.fail('EXPECTED', `expected \`{\` to open ${what}`, i);
    const r = this.nodes(i + 1, null);
    return { nodes: r.nodes, end: r.end + 1 };
  }

  private closeBlock(i: number, kw: string): number {
    i = skipTrivia(this.src, i);
    if (this.src[i] !== '}') this.fail('EXPECTED', `expected \`}\` to close the \`{${kw} …}\` block`, i, i + 1);
    return i + 1;
  }

  private ifBlock(start: number, at: number): MarkupNode {
    const src = this.src;
    const branches: { cond: Src | null; body: MarkupNode[] }[] = [];
    let i = at + 2;
    for (;;) {
      const brace = findAtDepth0(src, i, (k) => src[k] === '{');
      if (brace === -1) this.fail('EXPECTED', 'expected `{` after the `if` condition', i);
      const cond = trimSrc(src, i, brace);
      if (!cond.text) this.fail('EMPTY_EXPRESSION', 'expected a condition after `if`', i);
      const body = this.blockBody(brace, 'the `if` branch');
      branches.push({ cond, body: body.nodes });
      i = skipTrivia(src, body.end);
      if (!wordAt(src, i, 'else')) break;
      i = skipTrivia(src, i + 4);
      if (wordAt(src, i, 'if')) {
        i += 2;
        continue;
      }
      const els = this.blockBody(i, 'the `else` branch');
      branches.push({ cond: null, body: els.nodes });
      i = els.end;
      break;
    }
    const end = this.closeBlock(i, 'if');
    return { kind: 'if', branches, span: { start, end } };
  }

  private forBlock(start: number, at: number): MarkupNode {
    const src = this.src;
    let i = skipTrivia(src, at + 3);
    const item = this.ident(i, 'a loop variable name').name;
    i = skipTrivia(src, i + item.length);
    let index: string | null = null;
    if (src[i] === ',') {
      i = skipTrivia(src, i + 1);
      index = this.ident(i, 'an index variable name').name;
      i = skipTrivia(src, i + index.length);
    }
    i = skipTrivia(src, this.expectWord(i, 'in'));
    const stop = findAtDepth0(src, i, (k) => src[k] === '{' || wordAt(src, k, 'key'));
    if (stop === -1) this.fail('EXPECTED', 'expected `{` after the list expression', i);
    const list = trimSrc(src, i, stop);
    if (!list.text) this.fail('EMPTY_EXPRESSION', 'expected a list expression after `in`', i);
    let key: Src | null = null;
    i = stop;
    if (wordAt(src, i, 'key')) {
      const brace = findAtDepth0(src, i + 3, (k) => src[k] === '{');
      if (brace === -1) this.fail('EXPECTED', 'expected `{` after the key expression', i);
      key = trimSrc(src, i + 3, brace);
      i = brace;
    }
    const body = this.blockBody(i, 'the loop body');
    const end = this.closeBlock(body.end, 'for');
    return { kind: 'for', item, index, list, key, body: body.nodes, span: { start, end } };
  }

  private loadingBlock(start: number, at: number): MarkupNode {
    const src = this.src;
    let i = skipTrivia(src, at + 'loading'.length);
    i = skipTrivia(src, this.expectWord(i, 'fallback'));
    const fallback = this.blockBody(i, 'the loading fallback');
    const body = this.blockBody(skipTrivia(src, fallback.end), 'the loading body');
    const end = this.closeBlock(body.end, 'loading');
    return { kind: 'loading', fallback: fallback.nodes, body: body.nodes, span: { start, end } };
  }

  private erroredBlock(start: number, at: number): MarkupNode {
    const src = this.src;
    let i = skipTrivia(src, at + 'errored'.length);
    i = skipTrivia(src, this.expectWord(i, 'fallback'));
    let param = 'error';
    if (src[i] === '(') {
      const pEnd = skipBalanced(src, i);
      const p = src.slice(i + 1, pEnd - 1).trim();
      if (p) {
        if (!/^[A-Za-z_$][\w$]*$/.test(p)) this.fail('ERRORED_SYNTAX', 'the fallback parameter is a single name: `fallback(e)`', i + 1, pEnd - 1);
        param = p;
      }
      i = skipTrivia(src, pEnd);
    }
    const fallback = this.blockBody(i, 'the error fallback');
    const body = this.blockBody(skipTrivia(src, fallback.end), 'the errored body');
    const end = this.closeBlock(body.end, 'errored');
    return { kind: 'errored', param, fallback: fallback.nodes, body: body.nodes, span: { start, end } };
  }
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

