/**
 * Line-level source maps from `.gx` to the generated code. Each generated
 * line maps to the start of the `.gx` line it came from, which is what stack
 * traces, breakpoints and error overlays need.
 */
export interface SourceMap {
  version: 3;
  file?: string;
  sources: string[];
  sourcesContent: string[];
  names: string[];
  mappings: string;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function vlq(n: number): string {
  let v = n < 0 ? (-n << 1) | 1 : n << 1;
  let out = '';
  do {
    let digit = v & 31;
    v >>>= 5;
    if (v > 0) digit |= 32;
    out += B64[digit];
  } while (v > 0);
  return out;
}

/**
 * `lineMap[i]` is the 0-based source line of generated line `i`, or -1.
 * `offset` is the number of lines put in front of the generated code (a
 * header comment, say).
 */
export function toSourceMap(lineMap: number[], source: string, filename: string, offset = 0): SourceMap {
  let prevLine = 0;
  let first = true;
  const lines: string[] = Array.from({ length: offset }, () => '');
  for (const src of lineMap) {
    if (src < 0) {
      lines.push('');
      continue;
    }
    // [generated column, source index, source line, source column], relative.
    lines.push(vlq(0) + vlq(first ? 0 : 0) + vlq(src - prevLine) + vlq(0));
    prevLine = src;
    first = false;
  }
  return { version: 3, sources: [filename], sourcesContent: [source], names: [], mappings: lines.join(';') };
}

/** A `//# sourceMappingURL=data:…` comment with the map inline. */
export function inlineSourceMapComment(map: SourceMap): string {
  const json = JSON.stringify(map);
  const b64 = typeof Buffer !== 'undefined' ? Buffer.from(json).toString('base64') : btoa(unescape(encodeURIComponent(json)));
  return `//# sourceMappingURL=data:application/json;charset=utf-8;base64,${b64}`;
}
