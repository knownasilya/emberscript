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
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';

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
