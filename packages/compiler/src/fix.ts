/**
 * Automatic fixes for diagnostics whose fix is mechanical: `gx fix`, the
 * `fix` field of `gx check --json`, and editor quick fixes.
 *
 * Each fix is a list of text edits computed from the diagnostic's span. Only
 * codes with one obviously right answer get a fix; the others need a person
 * (or an agent) to decide.
 */
import { parseExpression } from '@babel/parser';
import { compile, type CompileOptions } from './compile.js';
import type { Diagnostic } from './ast.js';

export interface Edit {
  start: number;
  end: number;
  text: string;
}

export interface Fix {
  /** What the fix does, for a list of quick fixes. */
  title: string;
  edits: Edit[];
}

/** The fix for one diagnostic, if it has a mechanical one. */
export function fixFor(source: string, d: Diagnostic): Fix | null {
  const text = source.slice(d.start, d.end);
  switch (d.code) {
    case 'ASSIGNMENT_OPERATOR':
      return assignment(text, d.start);
    case 'ARG_COPY': {
      // `source x: T := @y` → `source x: T = @y`
      const nl = source.indexOf('\n', d.end);
      const line = source.slice(d.end, nl === -1 ? source.length : nl);
      const k = line.indexOf(':=');
      if (k === -1) return null;
      return { title: 'Follow the argument (`=` instead of `:=`)', edits: [{ start: d.end + k, end: d.end + k + 2, text: '=' }] };
    }
    case 'SUBMIT_WITHOUT_POLICY': {
      const name = /`([\w$]+)` can run twice/.exec(d.message)?.[1];
      if (!name) return null;
      const m = new RegExp(`\\baction\\s+${name.replace(/\$/g, '\\$')}\\s*\\(`).exec(source);
      if (!m) return null;
      const close = matching(source, m.index + m[0].length - 1);
      if (close === -1) return null;
      return { title: `Ignore submits while \`${name}\` runs (\`drop\`)`, edits: [{ start: close + 1, end: close + 1, text: ' drop' }] };
    }
    case 'EVENT_ATTRIBUTE': {
      // `onClick={handler}` → `{on "click" handler}`
      const m = /^on([A-Za-z]+)\s*=\s*\{([\s\S]*)\}$/.exec(text);
      if (!m) return null;
      const event = m[1].toLowerCase();
      return { title: `Use \`{on "${event}" …}\``, edits: [{ start: d.start, end: d.end, text: `{on "${event}" ${m[2].trim()}}` }] };
    }
    case 'BLOCK_REMOVED':
      return awaitBlocks(source);
    default:
      return null;
  }
}

/**
 * Every `{#loading}` and `{#errored}` in the file as `{#await}`: the parser
 * stops at the first, so the fix does them all at once. The usual pair,
 * `{#errored}{#loading}…{/loading}{else as |e|}…{/errored}`, becomes one
 * `{#await}` with both fallbacks.
 */
function awaitBlocks(source: string): Fix | null {
  interface Tok { start: number; end: number }
  interface Block { kw: string; open: Tok; elses: Tok[]; close: Tok | null; children: Block[] }
  const root: Block = { kw: '', open: { start: 0, end: 0 }, elses: [], close: null, children: [] };
  const stack: Block[] = [root];
  for (const m of source.matchAll(/\{(#|\/)([\w-]+)[^}]*\}|\{else\b[^}]*\}/g)) {
    const tok = { start: m.index!, end: m.index! + m[0].length };
    const top = stack[stack.length - 1]!;
    if (m[1] === '#') {
      const b: Block = { kw: m[2]!, open: tok, elses: [], close: null, children: [] };
      top.children.push(b);
      stack.push(b);
    } else if (m[1] === '/') {
      if (stack.length > 1) stack.pop()!.close = tok;
    } else top.elses.push(tok);
  }
  const edits: Edit[] = [];
  const blank = (a: number, b: number) => /^\s*$/.test(source.slice(a, b));
  const lineStart = (i: number) => source.lastIndexOf('\n', i - 1) + 1;
  const indentOf = (i: number) => /^[ \t]*/.exec(source.slice(lineStart(i)))![0];
  const elseRest = (t: Tok) => source.slice(t.start + 5, t.end - 1).trim();
  const errorElse = (t: Tok) => `{else error${elseRest(t) ? ` ${elseRest(t)}` : ''}}`;
  const visit = (b: Block) => {
    const only = b.children.length === 1 ? b.children[0]! : null;
    const merge =
      b.kw === 'errored' && only?.kw === 'loading' && only.close && b.close &&
      blank(b.open.end, only.open.start) && blank(only.close.end, (b.elses[0] ?? b.close).start);
    if (merge) {
      const l = only!;
      // `{#errored}` and `{/loading}` go; the loading block moves out a level.
      edits.push({ start: b.open.start, end: l.open.start, text: '' });
      edits.push({ start: l.open.start, end: l.open.end, text: '{#await}' });
      for (const e of l.elses) edits.push({ start: e.start, end: e.end, text: '{else loading}' });
      edits.push({ start: l.close!.start, end: (b.elses[0] ?? b.close!).start, text: '' });
      for (const e of b.elses) edits.push({ start: e.start, end: e.end, text: errorElse(e) });
      edits.push({ start: b.close!.start, end: b.close!.end, text: '{/await}' });
      const extra = indentOf(l.open.start).slice(indentOf(b.open.start).length);
      if (extra) {
        for (let i = source.indexOf('\n', l.open.end); i !== -1 && i < l.close!.start; i = source.indexOf('\n', i + 1)) {
          if (source.startsWith(extra, i + 1)) edits.push({ start: i + 1, end: i + 1 + extra.length, text: '' });
        }
      }
      l.children.forEach(visit);
      return;
    }
    if (b.kw === 'loading' || b.kw === 'errored') {
      edits.push({ start: b.open.start, end: b.open.end, text: '{#await}' });
      for (const e of b.elses) edits.push({ start: e.start, end: e.end, text: b.kw === 'loading' ? '{else loading}' : errorElse(e) });
      if (b.close) edits.push({ start: b.close.start, end: b.close.end, text: '{/await}' });
    }
    b.children.forEach(visit);
  };
  root.children.forEach(visit);
  return edits.length ? { title: 'Use `{#await}`', edits: edits.sort((a, c) => a.start - c.start) } : null;
}

/** `x += 1` → `x := x + 1`, `x++` → `x := x + 1`, `x = v` → `x := v`. */
function assignment(text: string, start: number): Fix | null {
  if (text.includes('@')) return null;
  let ast: any;
  try {
    ast = parseExpression(text, { plugins: ['typescript'] });
  } catch {
    return null;
  }
  const slice = (n: any) => text.slice(n.start, n.end);
  let out: string;
  if (ast.type === 'AssignmentExpression') {
    const left = slice(ast.left);
    const right = slice(ast.right);
    if (ast.operator === '=') out = `${left} := ${right}`;
    else {
      const op = ast.operator.slice(0, -1);
      const simple = /^[\w$.]+$|^\d+$|^(['"`]).*\1$/.test(right);
      out = `${left} := ${left} ${op} ${simple ? right : `(${right})`}`;
    }
  } else if (ast.type === 'UpdateExpression') {
    const arg = slice(ast.argument);
    out = `${arg} := ${arg} ${ast.operator === '++' ? '+' : '-'} 1`;
  } else return null;
  return { title: 'Write with `:=`', edits: [{ start, end: start + text.length, text: out }] };
}

function matching(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/** Applies non-overlapping edits (later ones first). */
export function applyEdits(source: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let out = source;
  let limit = Infinity;
  for (const e of sorted) {
    if (e.end > limit) continue; // overlaps one already applied
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    limit = e.start;
  }
  return out;
}

/**
 * Applies every mechanical fix, recompiling between rounds (one fix can
 * reveal another). Returns the new source and what was fixed.
 */
export function fixAll(source: string, options: CompileOptions = {}): { source: string; fixed: { code: string; line: number; title: string }[] } {
  const fixed: { code: string; line: number; title: string }[] = [];
  let current = source;
  for (let round = 0; round < 5; round++) {
    const { diagnostics } = compile(current, options);
    const fixes = diagnostics.map((d) => ({ d, f: fixFor(current, d) })).filter((x): x is { d: Diagnostic; f: Fix } => !!x.f);
    if (!fixes.length) break;
    for (const { d, f } of fixes) fixed.push({ code: d.code, line: d.line, title: f.title });
    current = applyEdits(current, fixes.flatMap((x) => x.f.edits));
  }
  return { source: current, fixed };
}
