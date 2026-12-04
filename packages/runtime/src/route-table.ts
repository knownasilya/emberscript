/**
 * The routes written as `route` files: each one's params (its ancestors'
 * first, in URL order) and query params. `app/router.generated.ts`
 * registers them when the app boots, so navigation can take params by name.
 */
export interface RouteEntry {
  params: string[];
  query: string[];
}

const table = new Map<string, RouteEntry>();

export function registerRoutes(routes: Record<string, RouteEntry>): void {
  for (const [name, entry] of Object.entries(routes)) table.set(name, entry);
}

export function routeEntry(name: string): RouteEntry | undefined {
  return table.get(name);
}

export interface NavOptions {
  query?: Record<string, unknown>;
  replace?: boolean;
}

/**
 * Turns `(name, params?, options?)` into the router's
 * `(name, ...models, { queryParams })`. Routes that aren't registered (written
 * by hand) keep Ember's positional models.
 */
export function routeArgs(args: unknown[], partial = false): { args: unknown[]; replace: boolean } {
  const [name, ...rest] = args;
  const entry = typeof name === 'string' ? table.get(name) : undefined;
  if (!entry) return { args, replace: false };
  const params = entry.params.length ? ((rest.shift() ?? {}) as Record<string, unknown>) : {};
  const options = (rest.shift() ?? {}) as NavOptions;
  const models: unknown[] = [];
  for (const p of entry.params) {
    const v = params[p];
    if (v == null) {
      // `isActive('users.show')` asks about any user: leave the rest out.
      if (partial) break;
      // Leading params left out come from the current URL (a link from
      // `users.show` to `users.show.posts` needn't repeat `user_id`).
      if (models.length === 0) continue;
      throw new Error(`EmberScript: \`${name}\` needs \`${p}\``);
    }
    models.push(v);
  }
  const out: unknown[] = [name, ...models];
  if (options.query) out.push({ queryParams: options.query });
  return { args: out, replace: !!options.replace };
}

/** `<Link @params={…}>`: the positional models for `<LinkTo @models>`. */
export function linkModels(name: string, params?: Record<string, unknown>): unknown[] {
  const entry = table.get(name);
  if (!entry) return params ? Object.values(params) : [];
  const models = entry.params.map((p) => params?.[p]);
  // Leading params left out come from the current URL.
  while (models.length && models[0] == null) models.shift();
  return models;
}
