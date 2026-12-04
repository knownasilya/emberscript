/**
 * Where a `route`'s extra files go. A route compiled to
 * `app/templates/users/show.gts` also writes:
 *
 * - `app/routes/users/show.ts`: the route class (loading, guards, URL checks)
 * - `app/controllers/users/show.ts`: query params, when the route has any
 * - `app/templates/users/show-loading.gts` / `-error.gts`: its substates
 *
 * Every file starts with a "Compiled from" header; a file without one is
 * never overwritten or removed, so hand-written routes are safe.
 */
import type { RouteTable } from './route-check.js';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

export type RouteFileKind = 'route' | 'controller' | 'loading' | 'error';
const KINDS: RouteFileKind[] = ['route', 'controller', 'loading', 'error'];

const HEADER = /^\/\/ Compiled from .* by EmberScript\. Do not edit\./;

/** The paths of a template's sibling files, or null if it isn't under a `templates` folder. */
export function routeFilePaths(template: string): Record<RouteFileKind, string> | null {
  const parts = template.split(sep);
  const at = parts.lastIndexOf('templates');
  if (at < 0) return null;
  const sub = parts.slice(at + 1).join(sep).replace(/\.gts$/, '');
  const app = parts.slice(0, at).join(sep);
  return {
    route: [app, 'routes', `${sub}.ts`].join(sep),
    controller: [app, 'controllers', `${sub}.ts`].join(sep),
    loading: [app, 'templates', `${sub}-loading.gts`].join(sep),
    error: [app, 'templates', `${sub}-error.gts`].join(sep),
  };
}

/** The route's name from its template's path: `app/templates/users/show.gts` → `users.show`. */
export function routeNameFor(template: string): string | null {
  const parts = template.split(sep);
  const at = parts.lastIndexOf('templates');
  if (at < 0) return null;
  return parts.slice(at + 1).join('.').replace(/\.gts$/, '');
}

/**
 * Rewrites the `.gx` file's relative imports for a file written elsewhere
 * (the route class lives in `app/routes`, not next to the source).
 */
export function rebaserFor(source: string, dest: string): (specifier: string) => string {
  return (s) => {
    if (!s.startsWith('.')) return s;
    const r = relative(dirname(dest), resolve(dirname(source), s)).split(sep).join('/');
    return r.startsWith('.') ? r : `./${r}`;
  };
}

/**
 * Writes (or removes) a route's extra files next to `template`. Returns the
 * paths written.
 */
export function writeRouteFiles(source: string, template: string, files: Partial<Record<RouteFileKind, string>> | undefined): string[] {
  const paths = routeFilePaths(template);
  if (!paths) return [];
  const written: string[] = [];
  for (const kind of KINDS) {
    const dest = paths[kind];
    const body = files?.[kind];
    const ours = existsSync(dest) && HEADER.test(readFileSync(dest, 'utf8'));
    if (body == null) {
      if (ours) rmSync(dest);
      continue;
    }
    if (existsSync(dest) && !ours) throw new Error(`${dest} exists and wasn't written by EmberScript; move it so \`${relative(process.cwd(), source)}\` can own it`);
    const text = `// Compiled from ${relative(dirname(dest), source).split(sep).join('/')} by EmberScript. Do not edit.\n${body}`;
    if (!existsSync(dest) || readFileSync(dest, 'utf8') !== text) {
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, text);
    }
    written.push(dest);
  }
  return written;
}

// ---------------------------------------------------------------------------
// The route map

export interface RouteUrl {
  /** The route's name, from its path: `guard.browse`. */
  name: string;
  /** Its URL, relative to its parent route: `/browse/:child_id`. */
  url: string;
  /** Where it came from, for messages. */
  file: string;
  /** Its query params' names. */
  query?: string[];
  /** Whether its class exports `Params`/`Query` types (for typed navigation). */
  typed?: boolean;
}

interface Node {
  name: string;
  url: string | null;
  file: string | null;
  children: Map<string, Node>;
}

/** `/browse/:child_id` → `/browse/:` (two URLs that match the same paths). */
const shape = (url: string) => url.replace(/:[\w$]+/g, ':').replace(/\*[\w$]+/g, '*');
const paramsOf = (url: string) => [...url.matchAll(/[:*]([\w$]+)/g)].map((m) => m[1]);

/**
 * Builds `Router.map` entries from routes' URLs. Each route's URL is
 * relative to its parent; nesting comes from the names. Returns the code
 * and the problems (conflicting URLs, an index that isn't `/`, a param
 * that repeats an ancestor's).
 */
export function buildRouteMap(routes: RouteUrl[]): { code: string; problems: string[] } {
  const problems: string[] = [];
  const root: Node = { name: '', url: null, file: null, children: new Map() };
  for (const r of [...routes].sort((a, b) => a.name.localeCompare(b.name))) {
    let node = root;
    for (const part of r.name.split('.')) {
      let next = node.children.get(part);
      if (!next) node.children.set(part, (next = { name: part, url: null, file: null, children: new Map() }));
      node = next;
    }
    node.url = r.url;
    node.file = r.file;
    if (!r.url.startsWith('/')) problems.push(`${r.file}: \`url '${r.url}'\` must start with \`/\` (it's relative to the parent route)`);
    if (node.name === 'index' && r.url !== '/') problems.push(`${r.file}: an index route's URL is its parent's, so it must be \`url '/'\` (found \`'${r.url}'\`)`);
  }

  const lines: string[] = [];
  const emit = (node: Node, prefix: string, indent: string, inherited: string[]) => {
    const seen = new Map<string, string>();
    for (const child of node.children.values()) {
      const full = prefix ? `${prefix}.${child.name}` : child.name;
      if (child.url != null && child.name !== 'index') {
        const key = shape(child.url);
        const other = seen.get(key);
        if (other) problems.push(`${child.file}: \`${full}\` and \`${other}\` both have the URL \`${child.url}\`, so only one could ever be reached`);
        else seen.set(key, full);
      }
      const own = child.url ? paramsOf(child.url) : [];
      for (const p of own) {
        if (inherited.includes(p)) problems.push(`${child.file}: \`:${p}\` is already a param of a parent route; give \`${full}\`'s param another name`);
      }
      // An index route is implied by its parent having children.
      if (child.name === 'index' && child.children.size === 0) continue;
      const opts = child.url != null && child.url !== `/${child.name}` ? `, { path: ${JSON.stringify(child.url)} }` : '';
      if (child.children.size) {
        lines.push(`${indent}this.route(${JSON.stringify(child.name)}${opts}, function () {`);
        emit(child, full, indent + '  ', [...inherited, ...own]);
        lines.push(`${indent}});`);
      } else {
        lines.push(`${indent}this.route(${JSON.stringify(child.name)}${opts});`);
      }
    }
  };
  emit(root, '', '  ', []);

  // The navigation table: each route's params (its ancestors' first, in
  // URL order) and query params, at runtime and as types.
  const byName = new Map(routes.map((r) => [r.name, r]));
  const table: string[] = [];
  const typeImports: string[] = [];
  const paramTypes: string[] = [];
  const queryTypes: string[] = [];
  for (const r of [...routes].sort((a, b) => a.name.localeCompare(b.name))) {
    const parts = r.name.split('.');
    const chain = parts.map((_, i) => byName.get(parts.slice(0, i + 1).join('.'))).filter((x): x is RouteUrl => !!x);
    const params = chain.flatMap((c) => paramsOf(c.url));
    table.push(`  ${JSON.stringify(r.name)}: { params: ${JSON.stringify(params)}, query: ${JSON.stringify(r.query ?? [])} },`);
    const typed = chain.filter((c) => c.typed);
    const alias = (c: RouteUrl) => '__' + c.name.replace(/[^\w$]/g, '_');
    for (const c of typed) {
      const imp = `import type { Params as ${alias(c)}_P, Query as ${alias(c)}_Q } from './routes/${c.name.split('.').join('/')}';`;
      if (!typeImports.includes(imp)) typeImports.push(imp);
    }
    paramTypes.push(`    ${JSON.stringify(r.name)}: ${typed.length ? typed.map((c) => `${alias(c)}_P`).join(' & ') : 'Record<string, never>'};`);
    queryTypes.push(`    ${JSON.stringify(r.name)}: ${r.typed ? `${alias(r)}_Q` : 'Record<string, never>'};`);
  }

  const code = `import { registerRoutes } from '@emberscript/runtime/routes';
${typeImports.join('\n')}

registerRoutes({
${table.join('\n')}
});

declare module '@emberscript/runtime/routes' {
  interface RouteParams {
${paramTypes.join('\n')}
  }
  interface RouteQuery {
${queryTypes.join('\n')}
  }
}

/**
 * The routes written as \`route\` files, mapped from each file's \`url\`.
 * Call it inside \`Router.map\`:
 *
 *   Router.map(function () {
 *     emberscriptRoutes.call(this);
 *   });
 */
interface RouterDSL {
  route(name: string, callback?: (this: RouterDSL) => void): void;
  route(name: string, options: { path?: string }, callback?: (this: RouterDSL) => void): void;
}

export default function emberscriptRoutes(this: RouterDSL): void {
${lines.join('\n')}
}
`;
  return { code, problems };
}

/** The URLs of the compiled route classes under `app/routes`. */
export function readRouteUrls(appDir: string): RouteUrl[] {
  const routesDir = join(appDir, 'routes');
  const out: RouteUrl[] = [];
  const visit = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) visit(path);
      else if (path.endsWith('.ts')) {
        const text = readFileSync(path, 'utf8');
        if (!HEADER.test(text)) continue;
        const m = /^export const url = ("(?:[^"\\]|\\.)*");$/m.exec(text);
        if (!m) continue;
        const name = relative(routesDir, path).replace(/\.ts$/, '').split(sep).join('.');
        const q = /^export const queryNames = (\[.*\]);$/m.exec(text);
        out.push({
          name,
          url: JSON.parse(m[1]) as string,
          file: relative(process.cwd(), path),
          query: q ? (JSON.parse(q[1]) as string[]) : [],
          typed: /^export type Params = /m.test(text),
        });
      }
    }
  };
  visit(routesDir);
  return out;
}

/** The generated map's path for an app folder. */
export const routeMapPath = (appDir: string) => join(appDir, 'router.generated.ts');

/**
 * Writes `app/router.generated.ts` from the compiled route classes. Returns the
 * problems, if any (the map is written anyway).
 */
export function writeRouteMap(appDir: string): string[] {
  const routes = readRouteUrls(appDir);
  const dest = routeMapPath(appDir);
  if (!routes.length) {
    if (existsSync(dest) && HEADER_MAP.test(readFileSync(dest, 'utf8'))) rmSync(dest);
    return [];
  }
  const { code, problems } = buildRouteMap(routes);
  const text = `// Generated by EmberScript from the \`url\` of each route file. Do not edit.\n${code}`;
  if (existsSync(dest) && !HEADER_MAP.test(readFileSync(dest, 'utf8'))) {
    return [`${dest} exists and wasn't written by EmberScript; move it so the route map can be generated`];
  }
  if (!existsSync(dest) || readFileSync(dest, 'utf8') !== text) writeFileSync(dest, text);
  return problems;
}

const HEADER_MAP = /^\/\/ Generated by EmberScript from the `url` of each route file\./;

/** The app folder (`app`) of a template path under `app/templates`. */
export function appDirOf(template: string): string | null {
  const parts = template.split(sep);
  const at = parts.lastIndexOf('templates');
  return at < 0 ? null : parts.slice(0, at).join(sep);
}

/**
 * The navigation table for the compiler's checks: each compiled `route`
 * file's params (ancestors' first) and query params.
 */
export function routeTable(appDir: string): RouteTable {
  const routes = readRouteUrls(appDir);
  const byName = new Map(routes.map((r) => [r.name, r]));
  const table: RouteTable = {};
  for (const r of routes) {
    const parts = r.name.split('.');
    const chain = parts.map((_, i) => byName.get(parts.slice(0, i + 1).join('.'))).filter((x): x is RouteUrl => !!x);
    table[r.name] = { params: chain.flatMap((c) => paramsOf(c.url)), query: r.query ?? [] };
    // `guard` with an index child: navigating to it shows `guard.index`.
    if (r.name.endsWith('.index')) {
      const p = r.name.slice(0, -'.index'.length);
      table[p] ??= { params: chain.slice(0, -1).flatMap((c) => paramsOf(c.url)), query: byName.get(p)?.query ?? [] };
    }
  }
  return table;
}
