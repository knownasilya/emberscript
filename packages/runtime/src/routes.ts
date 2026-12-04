/**
 * The runtime of `route` files: the loading plan behind `model()`, URL
 * validation, and `redirect` for guards.
 *
 * The plan sends every entry as soon as the entries it reads have arrived,
 * so independent requests go out together. Every request carries the
 * plan's abort signal, which is aborted when the route is left, when a
 * newer transition replaces this one, or when the route's model is
 * re-requested (a param or query change).
 */
import { capabilities, setModifierManager } from '@ember/modifier';
import { hold } from './index.js';
import { linkModels, registerRoutes, routeArgs, routeEntry, type RouteEntry } from './route-table.js';

export { linkModels, registerRoutes, type RouteEntry };

interface StoreLike {
  request(req: Record<string, unknown>): PromiseLike<{ content: unknown }> & { abort?: () => void };
}

interface RouteLike {
  store: StoreLike;
  router: {
    transitionTo(...args: unknown[]): unknown;
    replaceWith(...args: unknown[]): unknown;
    on?(event: 'routeWillChange', cb: (t: unknown) => void): unknown;
    off?(event: 'routeWillChange', cb: (t: unknown) => void): unknown;
  };
}

interface TransitionLike {
  isAborted?: boolean;
  promise?: PromiseLike<unknown>;
}

export interface EntryOptions {
  /**
   * `request`: the value is a request for the store; `await`: a promise;
   * `value`: computed from what's already loaded (no I/O).
   */
  kind: 'request' | 'await' | 'value';
  cache?: 'fresh' | 'background';
  fallback?: (error: unknown) => unknown;
}

/**
 * Every route's loaded values, by route name, for `parent(name)`. Each
 * compiled route adds itself:
 *
 * ```ts
 * declare module '@emberscript/runtime/routes' {
 *   interface RouteModels { 'users.show': { user: User } }
 * }
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface RouteModels {}

/**
 * Every `route` file's params (its ancestors' included) and query params,
 * by route name. `app/router.generated.ts` fills these in, which types
 * `navigate`, `urlFor`, `isActive` and `<Link>`.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface RouteParams {}
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface RouteQuery {}

/** A route's current plan, so leaving the route (or a newer plan) aborts it. */
const plans = new WeakMap<object, Plan>();

export class Plan {
  readonly controller = new AbortController();
  /** Whether `load` has finished (or failed): the page has what it needs. */
  settled = false;
  #onSettle: (() => void)[] = [];
  #route: RouteLike;
  #load: Promise<unknown>[] = [];

  /** A prefetch plan only sends cacheable requests, to warm the store. */
  readonly prefetching: boolean;

  constructor(route: RouteLike, options: { prefetch?: boolean } = {}) {
    this.#route = route;
    this.prefetching = !!options.prefetch;
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /**
   * Starts an entry once `deps` have arrived. Returns the entry's value:
   * the response's data for a request, the resolved value for `await`.
   */
  entry<T>(name: string, block: 'load' | 'defer', deps: Promise<unknown>[], run: (ctx: { signal: AbortSignal }, ...deps: any[]) => unknown, options: EntryOptions): Promise<T> {
    const signal = this.signal;
    const p = Promise.all(deps).then(async (values) => {
      if (signal.aborted) throw abortError(name);
      // Prefetching warms the store's cache: an awaited call isn't cached,
      // and a `fresh` request is sent again on arrival anyway.
      if (this.prefetching && (options.kind === 'await' || options.cache === 'fresh')) throw abortError(name);
      const value = await run({ signal }, ...values);
      if (options.kind !== 'request') return value as T;
      const req = { ...(value as Record<string, unknown>), signal } as Record<string, unknown>;
      if (options.cache === 'fresh') req.cacheOptions = { ...(req.cacheOptions as object), reload: true };
      if (options.cache === 'background') req.cacheOptions = { ...(req.cacheOptions as object), backgroundReload: true };
      const response = await this.#route.store.request(req);
      return ((response.content as { data?: unknown })?.data ?? response.content) as T;
    });
    const result = (options.fallback
      ? p.catch((e) => {
          if (isAbort(e)) throw e;
          return options.fallback!(e);
        })
      : p) as Promise<T>;
    if (block === 'load') this.#load.push(result);
    else {
      // A deferred value that fails, or is aborted, is shown where it's
      // read; it must not count as an unhandled rejection meanwhile.
      result.catch(() => {});
      hold(result, `defer ${name}`);
    }
    return result;
  }

  /**
   * Waits for the `load` entries and returns the model: load values
   * resolved, defer values as promises.
   */
  async settle(load: Record<string, Promise<unknown>>, defer: Record<string, Promise<unknown>>, extra: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      return await this.#settle(load, defer, extra);
    } finally {
      this.settled = true;
      for (const f of this.#onSettle.splice(0)) f();
    }
  }

  /** Runs `f` once `load` has settled. */
  whenSettled(f: () => void): void {
    if (this.settled) f();
    else this.#onSettle.push(f);
  }

  async #settle(load: Record<string, Promise<unknown>>, defer: Record<string, Promise<unknown>>, extra: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const keys = Object.keys(load);
      const values = await Promise.all(keys.map((k) => load[k]));
      const model: Record<string, unknown> = { ...extra, ...defer };
      keys.forEach((k, i) => (model[k] = values[i]));
      return model;
    } catch (e) {
      // One `load` entry failed: the page won't render, so stop the rest.
      // (A prefetch skips some entries on purpose; the rest still warm the cache.)
      if (!this.prefetching) this.controller.abort();
      throw e;
    }
  }
}

/** Starts the loading plan of a route's `model()`, aborting the previous one. */
export function plan(route: RouteLike, transition?: TransitionLike): Plan {
  plans.get(route)?.controller.abort();
  const p = new Plan(route);
  plans.set(route, p);
  // Another transition starting before this one's `load` has arrived
  // abandons it: stop its requests now. (The router only rejects the old
  // transition once its pending model resolves, which is too late.) After
  // `load` settles, leaving the route or re-running `model()` aborts the
  // plan instead, so `defer` entries keep loading while you move into a
  // child route.
  const router = route.router;
  if (router.on && router.off) {
    const onChange = (t: unknown) => {
      // Loading and error substates are intermediate: they don't replace us.
      if ((t as { isIntermediate?: boolean })?.isIntermediate) return;
      if (t !== transition && !p.settled) p.controller.abort();
    };
    router.on('routeWillChange', onChange);
    let listening = true;
    const stop = () => {
      if (listening) router.off!('routeWillChange', onChange);
      listening = false;
    };
    p.whenSettled(stop);
    p.signal.addEventListener('abort', stop, { once: true });
  }
  transition?.promise?.then(
    () => {},
    () => {
      if (plans.get(route) === p) p.controller.abort();
    },
  );
  return p;
}

/** Leaving the route aborts whatever its plan still has in flight. */
export function abortPlan(route: object): void {
  plans.get(route)?.controller.abort();
  plans.delete(route);
}

function abortError(name: string): Error {
  const e = new Error(`\`${name}\` was cancelled`);
  e.name = 'AbortError';
  return e;
}

function isAbort(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { name?: string }).name === 'AbortError';
}

// ---------------------------------------------------------------------------
// URL validation

type Spec = 'string' | 'number' | 'boolean' | 'any' | { oneOf: unknown[] } | { array: Spec };

interface InputSpec {
  type: Spec;
  optional: boolean;
  default?: () => unknown;
}

class InvalidParam extends Error {
  status = 404;
}

/** `notFound(message)` in a route: fails it with a 404, shown by its error template. */
export function notFound(message = 'Not found'): never {
  throw new InvalidParam(message);
}

function coerce(raw: unknown, type: Spec): { ok: true; value: unknown } | { ok: false } {
  if (typeof type === 'object' && 'array' in type) {
    const items = Array.isArray(raw) ? raw : raw == null || raw === '' ? [] : [raw];
    const out: unknown[] = [];
    for (const item of items) {
      const c = coerce(item, type.array);
      if (!c.ok) return c;
      out.push(c.value);
    }
    return { ok: true, value: out };
  }
  if (type === 'any') return { ok: true, value: raw };
  if (type === 'string') return typeof raw === 'string' || typeof raw === 'number' ? { ok: true, value: String(raw) } : { ok: false };
  if (type === 'number') {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
    return Number.isFinite(n) ? { ok: true, value: n } : { ok: false };
  }
  if (type === 'boolean') {
    if (raw === true || raw === 'true') return { ok: true, value: true };
    if (raw === false || raw === 'false') return { ok: true, value: false };
    return { ok: false };
  }
  return type.oneOf.includes(raw) ? { ok: true, value: raw } : { ok: false };
}

interface RouteInfoLike {
  name: string;
  params?: Record<string, unknown>;
  queryParams?: Record<string, unknown>;
  parent?: RouteInfoLike | null;
}

/**
 * This route's params and the query params of a transition, for guards
 * (`beforeModel` gets no params; `transition.to` is the leaf route).
 */
export function rawInputs(route: { routeName?: string }, transition: { to?: RouteInfoLike | null }): Record<string, unknown> {
  let info = transition.to ?? null;
  while (info && info.name !== route.routeName) info = info.parent ?? null;
  return { ...(info?.params ?? {}), ...(transition.to?.queryParams ?? {}) };
}

/** Validates params from the URL: an invalid one is a 404. */
export function urlParams(raw: Record<string, unknown>, spec: Record<string, InputSpec>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, s] of Object.entries(spec)) {
    const v = raw[name];
    if (v == null) {
      if (s.optional) continue;
      throw new InvalidParam(`Missing \`${name}\` in the URL`);
    }
    const c = coerce(v, s.type);
    if (!c.ok) throw new InvalidParam(`\`${String(v)}\` isn't a valid \`${name}\``);
    out[name] = c.value;
  }
  return out;
}

/** Validates query parameters: an invalid one falls back to its default, with a warning in development. */
export function urlQuery(raw: Record<string, unknown>, spec: Record<string, InputSpec>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, s] of Object.entries(spec)) {
    const v = raw[name];
    const fallback = s.default ? s.default() : undefined;
    if (v == null || v === '') {
      out[name] = fallback;
      continue;
    }
    const c = coerce(v, s.type);
    if (c.ok) out[name] = c.value;
    else {
      out[name] = fallback;
      console.warn(`EmberScript: ?${name}=${String(v)} isn't valid; using its default`);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Guards

/**
 * `redirect(route, ...models, { replace?, query? })` in `before`/`after`:
 * ends this transition and starts another.
 */
export function redirect(route: RouteLike, _transition: unknown) {
  return (...args: unknown[]): void => {
    const last = args[args.length - 1];
    const opts = last && typeof last === 'object' && ('replace' in last || 'query' in last) ? (args.pop() as { replace?: boolean; query?: Record<string, unknown> }) : {};
    const target = opts.query ? [...args, { queryParams: opts.query }] : args;
    if (opts.replace) route.router.replaceWith(...target);
    else route.router.transitionTo(...target);
  };
}

// ---------------------------------------------------------------------------
// Prefetching

/**
 * A plan for prefetching: not tied to a transition, never aborts the
 * route's own plan, and gives up after 10 seconds.
 */
export function prefetchPlan(route: RouteLike): Plan {
  const p = new Plan(route, { prefetch: true });
  const t = setTimeout(() => p.controller.abort(), 10_000);
  p.whenSettled(() => clearTimeout(t));
  return p;
}

interface OwnerLike {
  lookup(name: string): unknown;
}
interface PrefetchRoute {
  prefetch?(raw: Record<string, unknown>): Promise<void>;
}

const recent = new Map<string, number>();

/**
 * Sends the `load` and `defer` requests of `name` and of each ancestor
 * that isn't already on screen, so following the link finds them cached.
 * Entries that read an ancestor that isn't loaded yet are skipped.
 */
export function prefetchRoute(owner: OwnerLike, name: string, params: Record<string, unknown> = {}, query: Record<string, unknown> = {}): void {
  const key = JSON.stringify([name, params, query]);
  const now = Date.now();
  if ((recent.get(key) ?? 0) > now - 30_000) return;
  recent.set(key, now);
  const router = owner.lookup('service:router') as { isActive(...args: unknown[]): boolean } | undefined;
  const parts = name.split('.');
  for (let i = 1; i <= parts.length; i++) {
    const prefix = parts.slice(0, i).join('.');
    const entry = routeEntry(prefix);
    if (!entry) continue;
    const own: Record<string, unknown> = {};
    for (const p of entry.params) own[p] = params[p];
    if (router && i < parts.length && router.isActive(...routeArgs([prefix, ...(entry.params.length ? [own] : [])]).args)) continue;
    const route = owner.lookup(`route:${prefix}`) as PrefetchRoute | undefined;
    void route?.prefetch?.({ ...own, ...query });
  }
}

/**
 * `{{gxPrefetch "name" params query}}`: prefetches a route when the pointer
 * rests on the link or it gets focus (what `<Link>` adds).
 */
export const gxPrefetch = setModifierManager(
  (owner: unknown) => ({
    capabilities: capabilities('3.22'),
    createModifier: () => ({ el: null as Element | null, args: [] as unknown[], enabled: true, off: () => {} }),
    installModifier(state: { el: Element | null; args: unknown[]; enabled: boolean; off: () => void }, element: Element, args: { positional: unknown[]; named: Record<string, unknown> }) {
      state.el = element;
      state.args = args.positional;
      state.enabled = args.named.enabled !== false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const go = () => {
        if (!state.enabled) return;
        const [name, params, query] = state.args as [string, Record<string, unknown> | undefined, Record<string, unknown> | undefined];
        if (typeof name !== 'string') return;
        prefetchRoute(owner as OwnerLike, name, params ?? {}, query ?? {});
      };
      // Hovering for a moment means intent; passing over a list doesn't.
      const enter = () => {
        timer = setTimeout(go, 80);
      };
      const leave = () => clearTimeout(timer);
      element.addEventListener('pointerenter', enter);
      element.addEventListener('pointerleave', leave);
      element.addEventListener('focusin', go);
      element.addEventListener('touchstart', go, { passive: true });
      state.off = () => {
        clearTimeout(timer);
        element.removeEventListener('pointerenter', enter);
        element.removeEventListener('pointerleave', leave);
        element.removeEventListener('focusin', go);
        element.removeEventListener('touchstart', go);
      };
    },
    updateModifier(state: { args: unknown[]; enabled: boolean }, args: { positional: unknown[]; named: Record<string, unknown> }) {
      state.args = args.positional;
      state.enabled = args.named.enabled !== false;
    },
    destroyModifier(state: { off: () => void }) {
      state.off();
    },
  }),
  class GxPrefetch {},
) as unknown as import('@glint/template').ModifierLike<{ Element: Element; Args: { Positional: [name: string, params?: object, query?: object]; Named: { enabled?: boolean } } }>;

/**
 * `<Link>`'s `@models` for `<LinkTo>`, from params by name. Params may be
 * left out where they're shared with the current route (the compiler
 * checks which).
 */
export const gxLinkModels = linkModels as <N extends string>(name: N, params?: N extends keyof RouteParams ? Partial<RouteParams[N]> : Record<string, unknown>) => unknown[];
