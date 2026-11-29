/**
 * `gx fmt`: a conservative formatter for `.gx` files.
 *
 * It re-indents (two spaces per level) from the code's brackets and the
 * template's tags and blocks, trims trailing whitespace, collapses runs of
 * blank lines, and ends the file with one newline. It never re-wraps or
 * reorders anything. Lines inside JavaScript strings, template literals,
 * block comments and multi-line attribute values are left exactly as they
 * are; lines inside <style>, <pre>, <textarea> and <script> move with their
 * opening line.
 *
 * As a safety net, the formatted file is compiled and compared with the
 * original: if the output or the diagnostics differ beyond whitespace, the
 * original is kept and `changed` is false with a reason.
 */
import { compile } from './compile.js';
import { skipRegex } from './scan.js';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW_TEXT = new Set(['style', 'pre', 'textarea', 'script']);
const IND = '  ';

type LineKind =
  | { kind: 'code'; depth: number }
  | { kind: 'keep' } // inside a string, comment or multi-line attribute value
  | { kind: 'shift'; anchor: number } // moves with line `anchor`
  | { kind: 'tpl'; depth: number };

export interface FormatResult {
  source: string;
  changed: boolean;
  /** Set when formatting was skipped because it would have changed the program. */
  skipped?: string;
}

export function format(source: string, options: { verify?: boolean } = {}): FormatResult {
  const text = source.replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const kinds = classify(text, lines);
  const out: string[] = [];
  const indents: number[] = [];
  lines.forEach((raw, i) => {
    const k = kinds[i];
    const content = raw.trim();
    const orig = raw.length - raw.trimStart().length;
    let ind: number;
    if (k.kind === 'keep') {
      out.push(raw.replace(/\s+$/, ''));
      indents.push(orig);
      return;
    }
    if (k.kind === 'shift') {
      const anchorOrig = lines[k.anchor].length - lines[k.anchor].trimStart().length;
      const delta = indents[k.anchor] - anchorOrig;
      // Content no deeper than its opening tag goes one level inside it.
      ind = orig <= anchorOrig ? indents[k.anchor] + IND.length : Math.max(0, orig + delta);
    } else {
      ind = Math.max(0, k.depth) * IND.length;
    }
    indents.push(ind);
    out.push(content ? ' '.repeat(ind) + content : '');
  });
  // Blank lines: at most one in a row, none at the start or end.
  const collapsed: string[] = [];
  out.forEach((l, i) => {
    if (l === '' && kinds[i].kind !== 'keep' && (collapsed.length === 0 || collapsed[collapsed.length - 1] === '')) return;
    collapsed.push(l);
  });
  while (collapsed.length && collapsed[collapsed.length - 1] === '') collapsed.pop();
  const result = collapsed.join('\n') + '\n';
  if (result === source) return { source, changed: false };
  if (options.verify === false) return { source: result, changed: true };

  // The safety net.
  const before = compile(source);
  const after = compile(result);
  // Call-site keys (`"use@123"`) hold source offsets, which whitespace moves.
  const norm = (s: string) => s.replace(/"(use|debounced)@\d+"/g, '"$1@"').replace(/\s+/g, ' ').trim();
  const codes = (r: typeof before) => r.diagnostics.map((d) => `${d.code}:${d.message}`).join('\n');
  if (norm(before.code) !== norm(after.code) || codes(before) !== codes(after)) {
    return { source, changed: false, skipped: 'formatting would have changed the compiled output, so the file was left as it is' };
  }
  return { source: result, changed: true };
}

/** Works out, for each line, how it should be indented. */
function classify(src: string, lines: string[]): LineKind[] {
  const kinds: LineKind[] = [];
  // Code state.
  // Open brackets, each with the depth of the line that opened it: a line is
  // indented one level deeper than the line that opened its innermost bracket.
  const stack: { ch: string; depth: number }[] = [];
  let str: string | null = null; // inside a JS string: the quote
  const tplLit: number[] = []; // template literal nesting: depth of `${` braces
  let blockComment = false;
  // Template state.
  let inTemplate = false;
  let tplBase = 0; // the depth of the `<template>` tag
  let html = 0; // element and block nesting inside the template
  let tag: { indent: number; name: string; quote: string | null } | null = null; // inside `<tag …` across lines
  let rawText: { name: string; anchor: number } | null = null;
  let expr: { stack: { ch: string; depth: number }[] } | null = null; // a `{…}` expression in the template
  let lineDepth = 0; // the depth given to the current line
  let htmlComment = false;

  let pos = 0;
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const trimmed = line.trim();
    const lineStart = pos;
    // Decide this line's kind from the state at its start.
    if (str || blockComment || tplLit.length || (tag && tag.quote)) kinds.push({ kind: 'keep' });
    else if (rawText) kinds.push(trimmed.startsWith(`</${rawText.name}`) ? { kind: 'tpl', depth: tplBase + html } : { kind: 'shift', anchor: rawText.anchor });
    else if (htmlComment) kinds.push({ kind: 'keep' });
    else if (expr) {
      const top = expr.stack[expr.stack.length - 1];
      kinds.push({ kind: 'tpl', depth: /^[}\])]/.test(trimmed) ? top.depth : top.depth + 1 });
    } else if (tag) kinds.push({ kind: 'tpl', depth: /^\/?>/.test(trimmed) ? tag.indent : tag.indent + 1 });
    else if (inTemplate) {
      const dedent = /^(<\/|\{\/|\{\{\/|\{else\b|\{\{else\b)/.test(trimmed) && !trimmed.startsWith('</template') ? 1 : 0;
      kinds.push(trimmed.startsWith('</template') ? { kind: 'code', depth: tplBase } : { kind: 'tpl', depth: tplBase + 1 + html - dedent });
    } else {
      const top = stack[stack.length - 1];
      const closer = /^[}\])]/.test(trimmed);
      const cont = /^(\.[A-Za-z_$?]|\?\.|\?\s|:\s|&&|\|\||\?\?|\+\s|-\s|\*\s)/.test(trimmed) && !trimmed.startsWith('...') ? 1 : 0;
      kinds.push({ kind: 'code', depth: (top ? (closer ? top.depth : top.depth + 1) : 0) + cont });
    }
    const k = kinds[kinds.length - 1];
    if (k.kind === 'code' || k.kind === 'tpl') lineDepth = k.depth;
    else lineDepth = Math.round((line.length - line.trimStart().length) / IND.length);

    // Advance the state through this line.
    let i = 0;
    while (i < line.length) {
      const ch = line[i];
      const next = line[i + 1];
      if (blockComment) {
        if (ch === '*' && next === '/') {
          blockComment = false;
          i += 2;
        } else i++;
        continue;
      }
      if (str) {
        if (ch === '\\') i += 2;
        else {
          if (ch === str) str = null;
          i++;
        }
        continue;
      }
      if (tplLit.length && tplLit[tplLit.length - 1] === 0) {
        // Inside a template literal's text.
        if (ch === '\\') i += 2;
        else if (ch === '`') {
          tplLit.pop();
          i++;
        } else if (ch === '$' && next === '{') {
          tplLit[tplLit.length - 1] = 1;
          i += 2;
        } else i++;
        continue;
      }
      if (rawText) {
        if (line.startsWith(`</${rawText.name}`, i)) {
          rawText = null;
          continue; // the close tag is handled as markup below
        }
        i++;
        continue;
      }
      if (htmlComment) {
        if (line.startsWith('--}}', i) || line.startsWith('--}', i)) {
          htmlComment = false;
          i += line.startsWith('--}}', i) ? 4 : 3;
        } else if (line.startsWith('-->', i)) {
          htmlComment = false;
          i += 3;
        } else i++;
        continue;
      }
      const inCode = !inTemplate || expr !== null;
      if (inCode) {
        const st = expr ? expr.stack : stack;
        if (ch === '/' && next !== '/' && next !== '*') {
          const r = skipRegex(line, i);
          if (r !== i) {
            i = r;
            continue;
          }
        }
        if (ch === '/' && next === '/') break;
        if (ch === '/' && next === '*') {
          blockComment = true;
          i += 2;
          continue;
        }
        if (ch === '"' || ch === "'") {
          str = ch;
          i++;
          continue;
        }
        if (ch === '`') {
          tplLit.push(0);
          i++;
          continue;
        }
        if (ch === '{' || ch === '(' || ch === '[') {
          if (tplLit.length && ch === '{') tplLit[tplLit.length - 1]++;
          st.push({ ch, depth: lineDepth });
          i++;
          continue;
        }
        if (ch === '}' || ch === ')' || ch === ']') {
          if (tplLit.length && ch === '}') {
            tplLit[tplLit.length - 1]--;
            if (tplLit[tplLit.length - 1] === 0) {
              i++;
              continue; // back in the literal's text
            }
          }
          st.pop();
          i++;
          if (expr && expr.stack.length === 0) expr = null;
          continue;
        }
        if (!expr && !inTemplate && line.startsWith('<template', i) && !/[\w$]/.test(line[i - 1] ?? '')) {
          inTemplate = true;
          tplBase = lineDepth;
          html = 0;
          i = line.indexOf('>', i) + 1 || line.length;
          continue;
        }
        i++;
        continue;
      }
      // Template markup.
      if (tag) {
        if (tag.quote) {
          if (ch === tag.quote) tag.quote = null;
          else if (ch === '{' && line[i - 1] !== '\\') {
            expr = { stack: [{ ch: '{', depth: tag.indent + 1 }] };
          }
          i++;
          continue;
        }
        if (ch === '"' || ch === "'") {
          tag.quote = ch;
          i++;
          continue;
        }
        if (ch === '{') {
          expr = { stack: [{ ch: '{', depth: tag.indent + 1 }] };
          i++;
          continue;
        }
        if (ch === '/' && next === '>') {
          tag = null;
          i += 2;
          continue;
        }
        if (ch === '>') {
          const name = tag.name;
          tag = null;
          i++;
          if (!VOID.has(name.toLowerCase()) || name !== name.toLowerCase()) {
            html++;
            if (RAW_TEXT.has(name)) rawText = { name, anchor: li };
          }
          continue;
        }
        i++;
        continue;
      }
      if (line.startsWith('</template', i) && html === 0) {
        inTemplate = false;
        i = line.indexOf('>', i) + 1 || line.length;
        continue;
      }
      if (line.startsWith('{{!--', i) || line.startsWith('{!--', i)) {
        htmlComment = true;
        i += line.startsWith('{{!--', i) ? 5 : 4;
        continue;
      }
      if (line.startsWith('<!--', i)) {
        htmlComment = true;
        i += 4;
        continue;
      }
      if (ch === '<' && next === '/') {
        html = Math.max(0, html - 1);
        i = line.indexOf('>', i) + 1 || line.length;
        continue;
      }
      if (ch === '<' && /[A-Za-z:@]/.test(next ?? '')) {
        const m = /^<([@:]?[A-Za-z][\w\-.:]*)/.exec(line.slice(i))!;
        const depthNow = tplBase + 1 + html;
        tag = { indent: depthNow, name: m[1], quote: null };
        i += m[0].length;
        continue;
      }
      if (ch === '\\' && next === '{') {
        i += 2;
        continue;
      }
      if (ch === '{') {
        const rest = line.slice(i);
        if (/^\{\{?#/.test(rest)) html++;
        else if (/^\{\{?\//.test(rest)) html = Math.max(0, html - 1);
        if (rest.startsWith('{{')) {
          // A raw Glimmer mustache: skip to its end on this line.
          const end = line.indexOf('}}', i);
          i = end === -1 ? line.length : end + 2;
          continue;
        }
        expr = { stack: [{ ch: '{', depth: lineDepth }] };
        i++;
        continue;
      }
      i++;
    }
    // A line comment ends at the line end; strings don't span lines.
    if (str === '"' || str === "'") str = null;
    pos = lineStart + line.length + 1;
  }
  return kinds;
}
