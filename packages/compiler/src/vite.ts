/**
 * Vite plugin for EmberScript.
 *
 * ```js
 * // vite.config.mjs
 * import { emberscript } from '@emberscript/compiler/vite';
 *
 * export default defineConfig({
 *   plugins: [emberscript(), classicEmberSupport(), ember(), babel({ … })],
 * });
 * ```
 *
 * Two ways to use `.gx` files:
 *
 * - **Import them.** `import Card from './card.gx'` is compiled to `.gts` in
 *   memory and served as `card.gx.gts`, so Embroider's normal `.gts` pipeline
 *   (template tag, Babel, ember-scoped-css) takes it from there. Problems
 *   show up in Vite's error overlay; editing the file hot-reloads it.
 * - **Mirror them to disk** with `mirror`, for files Ember finds by
 *   convention rather than by import, such as route templates:
 *   `mirror: [{ from: 'app/templates-gx', to: 'app/templates' }]` writes
 *   `app/templates/posts/show.gts` from `app/templates-gx/posts/show.gx`, at
 *   startup and whenever a file changes.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { compile } from './compile.js';
import { formatDiagnostic } from './format.js';
import { appDirOf, rebaserFor, routeFilePaths, routeNameFor, routeTable, writeRouteFiles, writeRouteMap } from './route-files.js';
import type { RouteTable } from './route-check.js';
import { DEFAULT_TYPES_DIR, TSCONFIG_HINT, tsconfigMissesTypes, writeTypes, writeTypesFor } from './types.js';

export interface MirrorOption {
  /** A directory of `.gx` files, relative to the Vite root. */
  from: string;
  /** Where to write the compiled `.gts` files, relative to the Vite root. */
  to: string;
}

export interface EmberScriptOptions {
  /** Directories whose `.gx` files are compiled to `.gts` files on disk. */
  mirror?: MirrorOption[];
  /**
   * Where to write types for `.gx` imports, relative to the Vite root, so
   * Glint checks the arguments passed to them (default `.gx-types`; add it
   * to tsconfig's `rootDirs` and `include`). `false` turns this off.
   */
  types?: string | false;
}

/** The id a `.gx` module is served under, so `.gts` tooling picks it up. */
const SUFFIX = '.gts';
const GX = /\.gx$/;
const SERVED = /\.gx\.gts$/;

// Minimal structural types, so this module doesn't depend on Vite's types.
interface PluginContext {
  error(e: { message: string; id?: string; loc?: { file: string; line: number; column: number }; frame?: string }): never;
  warn(message: string): void;
  addWatchFile(id: string): void;
  resolve(source: string, importer?: string, options?: { skipSelf?: boolean }): Promise<{ id: string } | null>;
}
interface DevServer {
  config: { root: string };
  moduleGraph: {
    getModuleById(id: string): unknown;
    invalidateModule(mod: unknown): void;
  };
  watcher: { add(paths: string | string[]): void; on(event: string, cb: (file: string) => void): void };
}

export function emberscript(options: EmberScriptOptions = {}) {
  let root = process.cwd();
  let hinted = false;
  const mirrors = () => (options.mirror ?? []).map((m) => ({ from: resolve(root, m.from), to: resolve(root, m.to) }));

  // The route table navigation is checked against, per app folder.
  const tables = new Map<string, RouteTable>();
  const appDirs = () => [...new Set(mirrors().map(({ to }) => appDirOf(join(to, 'x.gts'))).filter((d): d is string => !!d))];
  const routesFor = (file: string): RouteTable | undefined => {
    const app = appDirs().find((d) => file.startsWith(d + sep));
    if (!app) return undefined;
    if (!tables.has(app)) tables.set(app, routeTable(app));
    return tables.get(app);
  };

  /** Compiles one mirrored file; returns the diagnostics text, if any. */
  const mirrorFile = (file: string, from: string, to: string): string | null => {
    const dest = join(to, relative(from, file)).replace(GX, SUFFIX);
    if (!existsSync(file)) {
      rmSync(dest, { force: true });
      writeRouteFiles(file, dest, undefined);
      return null;
    }
    const source = readFileSync(file, 'utf8');
    const paths = routeFilePaths(dest);
    const result = compile(source, { target: 'gts', filename: file, routes: routesFor(dest), ...(paths ? { rebaseImport: rebaserFor(file, paths.route), routeName: routeNameFor(dest)! } : {}) });
    const name = relative(root, file);
    const problems = result.diagnostics.map((d) => formatDiagnostic(d, source, name)).join('\n\n') || null;
    if (!result.ok) return problems;
    const code = `// Compiled from ${relative(dirname(dest), file)} by EmberScript. Do not edit.\n${result.code}`;
    if (!existsSync(dest) || readFileSync(dest, 'utf8') !== code) {
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, code);
    }
    try {
      writeRouteFiles(file, dest, result.files);
    } catch (e) {
      return [problems, (e as Error).message].filter(Boolean).join('\n\n');
    }
    return problems;
  };

  /** Regenerates `app/router.generated.ts` from the route files' URLs. */
  const mapRoutes = (report: (msg: string) => void) => {
    tables.clear();
    for (const app of appDirs()) {
      const problems = writeRouteMap(app);
      if (problems.length) report(problems.join('\n'));
    }
  };

  const mirrorAll = (report: (msg: string) => void) => {
    for (const { from, to } of mirrors()) {
      if (!existsSync(from)) continue;
      for (const file of walk(from)) {
        const problems = mirrorFile(file, from, to);
        if (problems) report(problems);
      }
    }
    mapRoutes(report);
  };

  return {
    name: 'emberscript',
    enforce: 'pre' as const,

    configResolved(config: { root: string }) {
      root = config.root;
    },

    buildStart(this: PluginContext) {
      mirrorAll((msg) => this.warn(msg));
      if (options.types !== false) {
        const out = options.types ?? DEFAULT_TYPES_DIR;
        writeTypes(root, ['.'], out, mirrors().map((m) => m.from));
        if (!hinted && tsconfigMissesTypes(root, out)) {
          hinted = true;
          this.warn(TSCONFIG_HINT(out));
        }
      }
    },

    async resolveId(this: PluginContext, source: string, importer: string | undefined, opts?: { scan?: boolean }) {
      // `?raw`, `?url` and friends are Vite's business: leave them alone.
      if (/[?#]/.test(source)) return null;
      const clean = source;
      // The served id coming back (e.g. the browser requesting `/app/x.gx.gts`).
      if (SERVED.test(clean)) {
        const gx = clean.slice(0, -SUFFIX.length);
        if (existsSync(gx)) return clean;
        const fromRoot = resolve(root, '.' + (gx.startsWith('/') ? gx : '/' + gx));
        if (existsSync(fromRoot)) return fromRoot + SUFFIX;
        return null;
      }
      if (!GX.test(clean)) return null;
      // Vite's dependency scanner can't run our load hook; .gx files are app
      // code, not dependencies to pre-bundle.
      if (opts?.scan) return { id: clean, external: true };
      const resolved = await this.resolve(source, importer, { skipSelf: true });
      const file = resolved?.id ?? (importer && !isAbsolute(source) ? resolve(dirname(importer), source) : source);
      // Another resolver (Embroider's) may have asked us already.
      return SERVED.test(file) ? file : file + SUFFIX;
    },

    load(this: PluginContext, id: string) {
      const clean = id.replace(/[?#].*$/, '');
      if (!SERVED.test(clean)) return null;
      const file = clean.slice(0, -SUFFIX.length);
      this.addWatchFile(file);
      const source = readFileSync(file, 'utf8');
      const result = compile(source, { target: 'gts', filename: file, routes: routesFor(file) });
      const name = relative(root, file);
      for (const d of result.diagnostics.filter((d) => d.severity === 'warning')) this.warn(formatDiagnostic(d, source, name));
      const errors = result.diagnostics.filter((d) => d.severity === 'error');
      if (errors.length) {
        const first = errors[0];
        this.error({
          message: `EmberScript found ${errors.length} problem${errors.length === 1 ? '' : 's'} in ${name}:\n\n${errors
            .map((d) => formatDiagnostic(d, source, name))
            .join('\n\n')}`,
          id: file,
          loc: { file, line: first.line, column: first.column - 1 },
        });
      }
      // Line-level map back to the .gx source, so stack traces, breakpoints
      // and the error overlay point at .gx lines.
      return { code: result.code, map: result.map ? { ...result.map, sources: [file] } : null };
    },

    configureServer(server: DevServer) {
      const list = mirrors();
      if (list.length) server.watcher.add(list.map((m) => m.from));
      const onChange = (file: string) => {
        if (!GX.test(file)) return;
        const mirrored = list.some(({ from }) => !relative(from, file).startsWith('..'));
        if (options.types !== false && !mirrored) writeTypesFor(file, root, options.types ?? DEFAULT_TYPES_DIR);
        for (const { from, to } of list) {
          if (relative(from, file).startsWith('..')) continue;
          const problems = mirrorFile(file, from, to);
          if (problems) console.warn(`\n${problems}\n`);
        }
        if (mirrored) mapRoutes((msg) => console.warn(`\n${msg}\n`));
      };
      server.watcher.on('add', onChange);
      server.watcher.on('change', onChange);
      server.watcher.on('unlink', onChange);
    },

    // Editing `card.gx` changes the module served as `card.gx.gts`.
    handleHotUpdate(ctx: { file: string; server: DevServer }) {
      if (!GX.test(ctx.file)) return;
      const mod = ctx.server.moduleGraph.getModuleById(ctx.file + SUFFIX);
      if (!mod) return;
      ctx.server.moduleGraph.invalidateModule(mod);
      return [mod];
    },
  };
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const file = join(dir, name);
    if (statSync(file).isDirectory()) yield* walk(file);
    else if (GX.test(name)) yield file;
  }
}

export default emberscript;
