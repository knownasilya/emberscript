#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { compile } from './compile.js';
import { appDirOf, rebaserFor, routeFilePaths, routeMapPath, routeNameFor, routeTable, writeRouteFiles, writeRouteMap } from './route-files.js';
import type { RouteTable } from './route-check.js';
import { formatDiagnostic } from './format.js';
import { CODES, explain } from './codes.js';
import { DEFAULT_TYPES_DIR, writeTypes } from './types.js';
import { fixAll, fixFor } from './fix.js';
import { format } from './fmt.js';
import { inlineSourceMapComment } from './sourcemap.js';


const USAGE = `Usage:
  gx check <file-or-dir>... [--json] [--strict]
                                         Check .gx files and print problems
  gx compile <file-or-dir>... [--out <dir>] [--target gts|runtime] [--strict] [--source-map]
                                         Compile .gx files (next to each source, or into --out)
  gx fix <file-or-dir>... [--dry-run]    Apply the mechanical fixes (:=, drop, {on …}, …)
  gx fmt <file-or-dir>... [--check]      Re-indent .gx files (--check: list unformatted files, exit 1)
  gx from-gts <file.gts>... [--out <dir>]
                                         Convert Glimmer components to .gx (next to each, or into --out)
  gx types [<dir>...] [--root <dir>] [--out <dir>]
                                         Write .gx-types/ for Glint: precise types for .gx imports
  gx explain <CODE>                      Explain a diagnostic code, with examples
  gx explain                             List every code

  --json     Print diagnostics as JSON (one array), for tools and agents
  --source-map  Append an inline source map (generated lines → .gx lines)
  --strict   Treat the escape hatches ({{…}} raw Glimmer, class { … }) as errors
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

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === '-h' || command === '--help') {
    process.stdout.write(USAGE);
    return command ? 0 : 1;
  }
  if (command === 'explain') {
    const code = rest[0];
    if (!code) {
      for (const [c, info] of Object.entries(CODES)) process.stdout.write(`${c.padEnd(32)} ${info.title}\n`);
      return 0;
    }
    const text = explain(code.toUpperCase());
    if (!text) {
      process.stderr.write(`No explanation for ${code}. Run \`gx explain\` to list the codes.\n`);
      return 1;
    }
    process.stdout.write(text + '\n');
    return 0;
  }
  if (command === 'types') {
    let root = process.cwd();
    let outDir = DEFAULT_TYPES_DIR;
    const dirs: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--root') root = resolve(rest[++i]);
      else if (rest[i] === '--out') outDir = rest[++i];
      else dirs.push(rest[i]);
    }
    const n = writeTypes(root, dirs.length ? dirs.map((d) => resolve(d)) : ['.'], outDir);
    process.stderr.write(`Wrote types for ${n} .gx file${n === 1 ? '' : 's'} to ${relative(process.cwd(), resolve(root, outDir)) || '.'}\n`);
    return 0;
  }
  if (command === 'from-gts') {
    const { fromGts } = await import('./from-gts.js');
    let outDir: string | null = null;
    const inputs: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--out') outDir = rest[++i];
      else inputs.push(rest[i]);
    }
    let failed = 0;
    for (const input of inputs) {
      const file = resolve(input);
      const name = relative(process.cwd(), file);
      const r = fromGts(readFileSync(file, 'utf8'), file);
      const dest = (outDir ? join(resolve(outDir), file.split('/').pop()!) : file).replace(/\.(gts|gjs)$/, '.gx');
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, r.source);
      const check = compile(r.source, { filename: dest });
      const errors = check.diagnostics.filter((d) => d.severity === 'error').length;
      if (errors) failed++;
      process.stderr.write(`${name} → ${relative(process.cwd(), dest)}: ${errors} error${errors === 1 ? '' : 's'}, ${check.diagnostics.length - errors} warning${check.diagnostics.length - errors === 1 ? '' : 's'}\n`);
      for (const n of [...new Set(r.notes)]) process.stderr.write(`  - ${n}\n`);
    }
    if (inputs.length) process.stderr.write('Next: `gx check` the result, `gx fix` what it can, and finish the rest by hand.\n');
    return failed ? 1 : 0;
  }
  if (command === 'fmt') {
    const check = rest.includes('--check');
    const files = collect(rest.filter((a) => !a.startsWith('--')));
    let unformatted = 0;
    for (const { file } of files) {
      const source = readFileSync(file, 'utf8');
      const name = relative(process.cwd(), file);
      const r = format(source);
      if (r.skipped) process.stderr.write(`${name}: ${r.skipped}\n`);
      if (!r.changed) continue;
      unformatted++;
      if (check) process.stderr.write(`${name}: not formatted\n`);
      else writeFileSync(file, r.source);
    }
    process.stderr.write(`${check ? `${unformatted} of ${files.length} files need formatting` : `Formatted ${unformatted} of ${files.length} files`}\n`);
    return check && unformatted ? 1 : 0;
  }
  if (command === 'fix') {
    const dry = rest.includes('--dry-run');
    const files = collect(rest.filter((a) => !a.startsWith('--')));
    let total = 0;
    for (const { file } of files) {
      const source = readFileSync(file, 'utf8');
      const name = relative(process.cwd(), file);
      const r = fixAll(source, { filename: name });
      for (const f of r.fixed) process.stderr.write(`${name}:${f.line}: ${f.code}: ${f.title}\n`);
      total += r.fixed.length;
      if (!dry && r.source !== source) writeFileSync(file, r.source);
    }
    process.stderr.write(`${dry ? 'Would fix' : 'Fixed'} ${total} problem${total === 1 ? '' : 's'} in ${files.length} file${files.length === 1 ? '' : 's'}. Run \`gx check\` for the rest.\n`);
    return 0;
  }
  let out: string | null = null;
  let target: 'gts' | 'runtime' = 'gts';
  let json = false;
  let strict = false;
  let sourceMap = false;
  const paths: string[] = [];
  const all: unknown[] = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--json') json = true;
    else if (rest[i] === '--strict') strict = true;
    else if (rest[i] === '--source-map') sourceMap = true;
    else if (rest[i] === '--out') out = rest[++i];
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
  const routeApps = new Set<string>();
  // Navigation is checked against the app's route files, found by its
  // generated route map (the nearest folder above with `router.generated.ts`).
  const tables = new Map<string, RouteTable | undefined>();
  const routesFor = (path: string): RouteTable | undefined => {
    for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) {
      if (tables.has(dir)) return tables.get(dir);
      if (existsSync(routeMapPath(dir))) {
        tables.set(dir, routeTable(dir));
        return tables.get(dir);
      }
    }
    return undefined;
  };
  for (const { file, base } of files) {
    const source = readFileSync(file, 'utf8');
    const name = relative(process.cwd(), file);
    const ext0 = target === 'gts' ? '.gts' : '.js';
    const dest0 = (out ? join(resolve(out), relative(base, file)) : file).replace(/\.gx$/, ext0);
    const paths = command === 'compile' && target === 'gts' ? routeFilePaths(resolve(dest0)) : null;
    const result = compile(source, { filename: name, target, strict, routes: routesFor(resolve(dest0)), ...(paths ? { rebaseImport: rebaserFor(resolve(file), paths.route), routeName: routeNameFor(resolve(dest0))! } : {}) });
    for (const d of result.diagnostics) {
      if (json) {
        const auto = fixFor(source, d);
        all.push({ file: name, ...d, title: CODES[d.code]?.title, explanation: CODES[d.code]?.why, example: CODES[d.code]?.good, fix: auto });
      }
      else process.stderr.write(formatDiagnostic(d, source, name) + '\n\n');
      if (d.severity === 'error') errors++;
      else warnings++;
    }
    if (command === 'compile' && result.ok) {
      const ext = target === 'gts' ? '.gts' : '.js';
      const dest = out ? join(resolve(out), relative(base, file)) : file;
      const destFile = dest.replace(/\.gx$/, ext);
      mkdirSync(dirname(destFile), { recursive: true });
      const rel = relative(dirname(destFile), file);
      let text = `// Compiled from ${rel} by EmberScript. Do not edit.\n${result.code}`;
      if (sourceMap && result.map) text += inlineSourceMapComment({ ...result.map, sources: [rel], mappings: ';' + result.map.mappings }) + '\n';
      writeFileSync(destFile, text);
      if (target === 'gts' && result.files && !paths) {
        process.stderr.write(`${name}: a route's class and substates go in app/routes and app/templates; compile it into a \`templates\` folder (--out app/templates)\n`);
        warnings++;
      } else if (target === 'gts') {
        try {
          for (const p of writeRouteFiles(resolve(file), resolve(destFile), result.files)) process.stderr.write(`wrote ${relative(process.cwd(), p)}\n`);
          const app = appDirOf(resolve(destFile));
          if (app && result.files?.route) routeApps.add(app);
        } catch (e) {
          process.stderr.write(`${(e as Error).message}\n`);
          errors++;
        }
      }
    }
  }
  // Route files: regenerate each app's route map from the compiled URLs.
  for (const app of routeApps) {
    for (const problem of writeRouteMap(app)) {
      process.stderr.write(`${problem}\n`);
      errors++;
    }
    process.stderr.write(`wrote ${relative(process.cwd(), join(app, 'router.generated.ts'))}\n`);
  }
  const summary = `${files.length} file${files.length === 1 ? '' : 's'}: ${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`;
  if (json) process.stdout.write(JSON.stringify(all, null, 2) + '\n');
  else process.stderr.write(summary + '\n');
  return errors ? 1 : 0;
}

main(process.argv.slice(2)).then((code) => (process.exitCode = code));
