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
    default:
      return null;
  }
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
