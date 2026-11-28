/**
 * Scopes a stylesheet to one component by adding a class to every compound
 * selector: `.card h3:hover` becomes `.card.gx-1a2b3c h3.gx-1a2b3c:hover`.
 * The component adds the same class to each of its elements. `:global(…)`
 * opts a part of a selector out: its contents are kept but not scoped.
 *
 * This mirrors what ember-scoped-css does at build time, for the `runtime`
 * target, which has no build step.
 */
const NESTING_AT_RULES = new Set(['media', 'supports', 'layer', 'container', 'scope', 'document']);

export function scopeCss(css: string, cls: string): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const k = findTopLevel(css, i, (ch) => ch === '{' || ch === ';');
    if (k === -1) {
      out += css.slice(i);
      break;
    }
    const prelude = css.slice(i, k);
    if (css[k] === ';') {
      out += prelude + ';';
      i = k + 1;
      continue;
    }
    const end = matchBrace(css, k);
    const body = css.slice(k + 1, end);
    const trimmed = stripComments(prelude).trim();
    if (trimmed.startsWith('@')) {
      const name = /^@([\w-]+)/.exec(trimmed)?.[1] ?? '';
      out += prelude + '{' + (NESTING_AT_RULES.has(name) ? scopeCss(body, cls) : body) + '}';
    } else {
      const lead = /^\s*/.exec(prelude)![0];
      out += lead + scopeSelectorList(prelude.slice(lead.length), cls) + '{' + body + '}';
    }
    i = end + 1;
  }
  return out;
}

export function scopeSelectorList(list: string, cls: string): string {
  return splitTopLevel(stripComments(list), ',')
    .map((s) => scopeComplex(s.trim(), cls))
    .join(', ') + (/\s$/.test(list) ? ' ' : '');
}

function scopeComplex(sel: string, cls: string): string {
  // Split into compound selectors and the combinators between them.
  const parts: string[] = [];
  let cur = '';
  let depth = 0;
  for (let j = 0; j < sel.length; j++) {
    const ch = sel[j];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    if (depth === 0 && (/\s/.test(ch) || ch === '>' || ch === '+' || ch === '~')) {
      if (cur) parts.push(cur);
      cur = '';
      let comb = ch;
      while (j + 1 < sel.length && /[\s>+~]/.test(sel[j + 1])) comb += sel[++j];
      parts.push(comb.trim() ? ` ${comb.trim()} ` : ' ');
      continue;
    }
    cur += ch;
  }
  if (cur) parts.push(cur);
  return parts
    .map((p) => (p.trim() === '' || /^ [>+~] $/.test(p) ? p : scopeCompound(p, cls)))
    .join('');
}

function scopeCompound(compound: string, cls: string): string {
  const onlyGlobal = /^:global\((.*)\)$/.exec(compound);
  if (onlyGlobal) return onlyGlobal[1];
  const unwrapped = compound.replace(/:global\(([^()]*)\)/g, '$1');
  const pseudoElement = unwrapped.indexOf('::');
  return pseudoElement === -1
    ? `${unwrapped}.${cls}`
    : `${unwrapped.slice(0, pseudoElement)}.${cls}${unwrapped.slice(pseudoElement)}`;
}

function findTopLevel(css: string, from: number, test: (ch: string) => boolean): number {
  let paren = 0;
  for (let j = from; j < css.length; j++) {
    const ch = css[j];
    if (ch === '"' || ch === "'") {
      j = skipQuoted(css, j);
      continue;
    }
    if (ch === '/' && css[j + 1] === '*') {
      const e = css.indexOf('*/', j + 2);
      j = e === -1 ? css.length : e + 1;
      continue;
    }
    if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (paren === 0 && test(ch)) return j;
  }
  return -1;
}

function matchBrace(css: string, open: number): number {
  let depth = 0;
  for (let j = open; j < css.length; j++) {
    const ch = css[j];
    if (ch === '"' || ch === "'") {
      j = skipQuoted(css, j);
      continue;
    }
    if (ch === '/' && css[j + 1] === '*') {
      const e = css.indexOf('*/', j + 2);
      j = e === -1 ? css.length : e + 1;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return j;
  }
  return css.length;
}

function skipQuoted(css: string, i: number): number {
  const q = css[i];
  let j = i + 1;
  while (j < css.length && css[j] !== q) j += css[j] === '\\' ? 2 : 1;
  return j;
}

function splitTopLevel(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    if (ch === sep && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.filter((x) => x.trim());
}

function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** A short, stable hash for class names. */
export function hashClass(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `gx-${(h >>> 0).toString(36).slice(0, 6)}`;
}
