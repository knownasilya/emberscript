import type { Diagnostic } from './ast.js';
import { CODES } from './codes.js';

/** Formats a diagnostic like `file.gx:5:3: error WRITE_TO_NON_SOURCE double is an equation…`, with a code frame. */
export function formatDiagnostic(d: Diagnostic, source: string, filename = 'input.gx'): string {
  const lines = source.split('\n');
  const line = lines[d.line - 1] ?? '';
  const width = Math.max(1, Math.min(d.end - d.start, line.length - (d.column - 1)));
  const gutter = String(d.line).length;
  return [
    `${filename}:${d.line}:${d.column}: ${d.severity} ${d.code} ${d.message}`,
    `${' '.repeat(gutter)} |`,
    `${d.line} | ${line}`,
    `${' '.repeat(gutter)} | ${' '.repeat(d.column - 1)}${'^'.repeat(width)}`,
    ...(CODES[d.code] ? [`${' '.repeat(gutter)} = help: \`gx explain ${d.code}\` (${CODES[d.code].title})`] : []),
  ].join('\n');
}
