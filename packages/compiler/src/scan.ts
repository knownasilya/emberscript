/**
 * Low-level scanning helpers that understand just enough JavaScript lexical
 * structure (strings, template literals, comments, regular expressions,
 * brackets) to find where a piece of embedded code ends.
 */

export class ParseError extends Error {
  constructor(
    public code: string,
    message: string,
    public start: number,
    public end: number = start + 1,
  ) {
    super(message);
  }
}

const OPEN: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const CLOSE = new Set([')', ']', '}']);

export function isIdentStart(ch: string | undefined): boolean {
  return !!ch && /[A-Za-z_$]/.test(ch);
}

export function isIdentChar(ch: string | undefined): boolean {
  return !!ch && /[A-Za-z0-9_$]/.test(ch);
}

/** Skips a quoted string starting at `i` (which must be the quote). Returns the index after it. */
export function skipString(src: string, i: number): number {
  const quote = src[i];
  let j = i + 1;
  while (j < src.length) {
    const ch = src[j];
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (ch === quote) return j + 1;
    if (ch === '\n' && quote !== '`') break;
    j++;
  }
  throw new ParseError('UNTERMINATED_STRING', 'unterminated string literal', i);
}

/** Skips a template literal starting at `i` (the backtick), including `${…}` parts. */
export function skipTemplate(src: string, i: number): number {
  let j = i + 1;
  while (j < src.length) {
    const ch = src[j];
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (ch === '`') return j + 1;
    if (ch === '$' && src[j + 1] === '{') {
      j = skipBalanced(src, j + 1);
      continue;
    }
    j++;
  }
  throw new ParseError('UNTERMINATED_TEMPLATE', 'unterminated template literal', i);
}

/** If a comment starts at `i`, returns the index after it; otherwise returns `i`. */
export function skipComment(src: string, i: number): number {
  if (src[i] !== '/') return i;
  if (src[i + 1] === '/') {
    const nl = src.indexOf('\n', i);
    return nl === -1 ? src.length : nl;
  }
  if (src[i + 1] === '*') {
    const end = src.indexOf('*/', i + 2);
    if (end === -1) throw new ParseError('UNTERMINATED_COMMENT', 'unterminated comment', i);
    return end + 2;
  }
  return i;
}

const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'void', 'yield', 'await', 'delete', 'new', 'throw', 'instanceof']);

/**
 * True if the `/` at `i` starts a regular expression rather than a division:
 * it follows an operator, an opening bracket, a comma or a keyword. Directly
 * after `{` it's a `{/if}` close tag, not a regex.
 */
function isRegexStart(src: string, i: number): boolean {
  if (src[i - 1] === '{' || src[i - 1] === '<') return false;
  let k = i - 1;
  while (k >= 0 && /\s/.test(src[k])) k--;
  if (k < 0) return true;
  const c = src[k];
  if ('(,=:[!&|?;+-*%~^{'.includes(c)) return true;
  if (isIdentChar(c)) {
    let w = k;
    while (w > 0 && isIdentChar(src[w - 1])) w--;
    return REGEX_AFTER_WORD.has(src.slice(w, k + 1));
  }
  return false;
}

/** If a regular expression literal starts at `i`, returns the index after it (and its flags); otherwise `i`. */
export function skipRegex(src: string, i: number): number {
  if (src[i] !== '/' || src[i + 1] === '/' || src[i + 1] === '*' || !isRegexStart(src, i)) return i;
  let j = i + 1;
  let inClass = false;
  while (j < src.length) {
    const ch = src[j];
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (ch === '\n') return i;
    if (inClass) {
      if (ch === ']') inClass = false;
    } else if (ch === '[') inClass = true;
    else if (ch === '/') {
      j++;
      while (j < src.length && /[a-z]/.test(src[j])) j++;
      return j;
    }
    j++;
  }
  return i;
}

/**
 * Skips one "atom" of code at `i`: a string, template, comment or a single
 * character. Returns the index after it.
 */
export function skipAtom(src: string, i: number): number {
  const ch = src[i];
  if (ch === '"' || ch === "'") return skipString(src, i);
  if (ch === '`') return skipTemplate(src, i);
  if (ch === '/') {
    const j = skipComment(src, i);
    if (j !== i) return j;
    const r = skipRegex(src, i);
    if (r !== i) return r;
  }
  return i + 1;
}

/** Skips a bracketed region starting at `i` (an opening bracket). Returns the index after the matching close. */
export function skipBalanced(src: string, i: number): number {
  const stack: string[] = [OPEN[src[i]]];
  let j = i + 1;
  while (j < src.length) {
    const ch = src[j];
    if (ch in OPEN) {
      stack.push(OPEN[ch]);
      j++;
      continue;
    }
    if (CLOSE.has(ch)) {
      const expected = stack.pop();
      if (ch !== expected) {
        throw new ParseError('UNBALANCED', `expected \`${expected}\` but found \`${ch}\``, j);
      }
      j++;
      if (stack.length === 0) return j;
      continue;
    }
    j = skipAtom(src, j);
  }
  throw new ParseError('UNBALANCED', `unclosed \`${src[i]}\``, i);
}

/** Skips whitespace and comments. */
export function skipTrivia(src: string, i: number): number {
  let j = i;
  for (;;) {
    while (j < src.length && /\s/.test(src[j])) j++;
    const k = skipComment(src, j);
    if (k === j) return j;
    j = k;
  }
}

/** Skips spaces, tabs and comments on the current line (not newlines; a line comment stops before its newline). */
export function skipInlineTrivia(src: string, i: number): number {
  let j = i;
  for (;;) {
    while (j < src.length && (src[j] === ' ' || src[j] === '\t' || src[j] === '\r')) j++;
    if (src[j] === '/' && src[j + 1] === '*') {
      const end = src.indexOf('*/', j + 2);
      if (end === -1 || src.slice(j, end).includes('\n')) return j;
      j = end + 2;
      continue;
    }
    if (src[j] === '/' && src[j + 1] === '/') {
      const nl = src.indexOf('\n', j);
      return nl === -1 ? src.length : nl;
    }
    return j;
  }
}

export function readIdent(src: string, i: number): string {
  let j = i;
  if (!isIdentStart(src[j])) return '';
  while (isIdentChar(src[j])) j++;
  return src.slice(i, j);
}

/** True if `word` appears at `i` as a whole identifier. */
export function wordAt(src: string, i: number, word: string): boolean {
  return src.startsWith(word, i) && !isIdentChar(src[i - 1]) && !isIdentChar(src[i + word.length]);
}

/**
 * Scans forward from `i` at bracket depth 0 and returns the index of the first
 * position where `test` is true. Strings, templates, comments and bracketed
 * regions are skipped as a whole. Returns -1 if a closing bracket of an
 * enclosing region (or the end of input) comes first; `stopAt` receives that index.
 */
export function findAtDepth0(
  src: string,
  i: number,
  test: (j: number) => boolean,
  limit: number = src.length,
): number {
  let j = i;
  while (j < limit) {
    if (test(j)) return j;
    const ch = src[j];
    if (ch in OPEN) {
      j = skipBalanced(src, j);
      continue;
    }
    if (CLOSE.has(ch)) return -1;
    j = skipAtom(src, j);
  }
  return -1;
}

/**
 * Reads a statement-like run of code from `i` and returns its end index
 * (exclusive). The run ends at
 *  - a `;` at depth 0 (not included),
 *  - a closing bracket of an enclosing region,
 *  - the end of input, or
 *  - a newline at depth 0 when `isStart` says the next line starts something new.
 */
export function readStatementEnd(src: string, i: number, isStart: (j: number) => boolean): number {
  let j = i;
  while (j < src.length) {
    const ch = src[j];
    if (ch === ';') return j;
    if (ch === '\n') {
      const next = skipTrivia(src, j);
      if (next >= src.length || isStart(next)) return j;
      j++;
      continue;
    }
    if (ch in OPEN) {
      j = skipBalanced(src, j);
      continue;
    }
    if (CLOSE.has(ch)) return j;
    j = skipAtom(src, j);
  }
  return j;
}

/**
 * Returns the offsets (relative to `text`) of every `:=` operator that is in
 * code (not inside a string, comment or the literal part of a template).
 */
/**
 * Returns the offsets of every `guess` keyword in code that starts a guess
 * statement (`guess name := …` / `guess a.b := …`).
 */
export function findGuess(text: string): number[] {
  const out: number[] = [];
  const re = /\bguess\s+[@A-Za-z_$]/g;
  const code = codeMask(text);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (code[m.index] && !isIdentChar(text[m.index - 1]) && text[m.index - 1] !== '.') out.push(m.index);
  }
  return out;
}

/** Marks which characters of `text` are code (not inside strings, comments or template literal text). */
export function codeMask(text: string): boolean[] {
  const mask = new Array<boolean>(text.length).fill(false);
  const scan = (from: number, to: number) => {
    let j = from;
    while (j < to) {
      const ch = text[j];
      if (ch === '"' || ch === "'") {
        j = skipString(text, j);
        continue;
      }
      if (ch === '`') {
        let k = j + 1;
        while (k < text.length && text[k] !== '`') {
          if (text[k] === '\\') {
            k += 2;
            continue;
          }
          if (text[k] === '$' && text[k + 1] === '{') {
            const end = skipBalanced(text, k + 1);
            scan(k + 2, end - 1);
            k = end;
            continue;
          }
          k++;
        }
        j = k + 1;
        continue;
      }
      if (ch === '/') {
        const k = skipComment(text, j);
        if (k !== j) {
          j = k;
          continue;
        }
        const r = skipRegex(text, j);
        if (r !== j) {
          j = r;
          continue;
        }
      }
      mask[j] = true;
      j++;
    }
  };
  scan(0, text.length);
  return mask;
}

export function findWalrus(text: string): number[] {
  const out: number[] = [];
  const scan = (from: number, to: number) => {
    let j = from;
    while (j < to) {
      const ch = text[j];
      if (ch === ':' && text[j + 1] === '=' && text[j + 2] !== '=') {
        out.push(j);
        j += 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        j = skipString(text, j);
        continue;
      }
      if (ch === '`') {
        // Scan `${…}` parts of the template, skip its literal text.
        let k = j + 1;
        while (k < text.length && text[k] !== '`') {
          if (text[k] === '\\') {
            k += 2;
            continue;
          }
          if (text[k] === '$' && text[k + 1] === '{') {
            const end = skipBalanced(text, k + 1);
            scan(k + 2, end - 1);
            k = end;
            continue;
          }
          k++;
        }
        j = k + 1;
        continue;
      }
      if (ch === '/') {
        const k = skipComment(text, j);
        if (k !== j) {
          j = k;
          continue;
        }
        const r = skipRegex(text, j);
        if (r !== j) {
          j = r;
          continue;
        }
      }
      j++;
    }
  };
  scan(0, text.length);
  return out;
}

export function lineStarts(src: string): number[] {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  return starts;
}

export function positionOf(starts: number[], offset: number): { line: number; column: number } {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: offset - starts[lo] + 1 };
}
