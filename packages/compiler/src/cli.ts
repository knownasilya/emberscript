#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { compile } from './compile.js';
import { formatDiagnostic } from './format.js';

const USAGE = `Usage:
  gx check <file-or-dir>...              Check .gx files and print problems
  gx compile <file-or-dir>... [--out <dir>] [--target gts|runtime]
                                         Compile .gx files (next to each source, or into --out)
`;

function collect(paths: string[]): { file: string; base: string }[] {
  const out: { file: string; base: string }[] = [];
  for (const p of paths) {
    const abs = resolve(p);
    if (statSync(abs).isDirectory()) {
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          if (name === 'node_modules' || name.startsWith('.')) continue;
          const f = join(dir, name);
          if (statSync(f).isDirectory()) walk(f);
          else if (f.endsWith('.gx')) out.push({ file: f, base: abs });
        }
      };
      walk(abs);
    } else {
      out.push({ file: abs, base: dirname(abs) });
    }
  }
  return out;
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  if (!command || command === '-h' || command === '--help') {
    process.stdout.write(USAGE);
    return command ? 0 : 1;
  }
  let out: string | null = null;
  let target: 'gts' | 'runtime' = 'gts';
  const paths: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--out') out = rest[++i];
    else if (rest[i] === '--target') target = rest[++i] as 'gts' | 'runtime';
    else paths.push(rest[i]);
  }
  if (paths.length === 0 || (command !== 'check' && command !== 'compile')) {
    process.stderr.write(USAGE);
    return 1;
  }
  let errors = 0;
  let warnings = 0;
  const files = collect(paths);
  for (const { file, base } of files) {
    const source = readFileSync(file, 'utf8');
    const name = relative(process.cwd(), file);
    const result = compile(source, { filename: name, target });
    for (const d of result.diagnostics) {
      process.stderr.write(formatDiagnostic(d, source, name) + '\n\n');
      if (d.severity === 'error') errors++;
      else warnings++;
    }
    if (command === 'compile' && result.ok) {
      const ext = target === 'gts' ? '.gts' : '.js';
      const dest = out ? join(resolve(out), relative(base, file)) : file;
      const destFile = dest.replace(/\.gx$/, ext);
      mkdirSync(dirname(destFile), { recursive: true });
      writeFileSync(destFile, `// Compiled from ${relative(dirname(destFile), file)} by EmberScript. Do not edit.\n${result.code}`);
    }
  }
  const summary = `${files.length} file${files.length === 1 ? '' : 's'}: ${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`;
  process.stderr.write(summary + '\n');
  return errors ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
