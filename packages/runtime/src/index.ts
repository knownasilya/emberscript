/**
 * Runtime helpers for code compiled from EmberScript (.gx).
 *
 * Compiled components are plain Glimmer components; these helpers cover the
 * few things Ember doesn't ship as one-liners: turning an `await` equation
 * into a reactive async state, combining states for `{#await}` boundaries
 * boundaries, effects, and the `save` / `create` / `destroy` mutations.
 */
import { getOwner, setOwner } from '@ember/owner';
import { associateDestroyableChild, destroy, isDestroying, registerDestructor } from '@ember/destroyable';
import { trackedMap, trackedObject } from '@ember/reactive/collections';
import { capabilities, setModifierManager } from '@ember/modifier';
import { routeArgs } from './route-table.js';
import type { RouteParams, RouteQuery } from './routes.js';
import type { ModifierLike } from '@glint/template';
import { createCache, getValue } from '@glimmer/tracking/primitives/cache';
import { buildWaiter } from '@ember/test-waiters';

// ---------------------------------------------------------------------------
// Test waiters: `await settled()` (and every test helper) waits for actions,
// loaded values, debounced values and effects. In production builds these
// are no-ops.

const waiter = buildWaiter('@emberscript/runtime:async');

/** Keeps `settled()` waiting until `p` settles. Returns nothing: `p` is used as it is. */
export function hold(p: PromiseLike<unknown>, label?: string): void {
  const token = waiter.beginAsync(undefined, label);
  Promise.resolve(p).then(
    () => waiter.endAsync(token),
    () => waiter.endAsync(token),
  );
}

/** The state of an `await` equation, shaped like WarpDrive's request and promise states. */
export interface AsyncState {
  readonly isPending: boolean;
  readonly isSuccess: boolean;
  readonly isError: boolean;
  readonly value: unknown;
  readonly reason: unknown;
}

const PENDING: AsyncState = Object.freeze({ isPending: true, isSuccess: false, isError: false, value: null, reason: null });

export interface Blocked {
  __blocked: AsyncState;
}

export function isBlocked(q: unknown): q is Blocked {
  return !!q && typeof q === 'object' && '__blocked' in q;
}

// ---------------------------------------------------------------------------
// Reactive storage (used by the `runtime` target, which can't use decorators)

/** A tracked box: `cell(0).value`. */
export function cell<T>(value: T): { value: T } {
  return trackedObject({ value });
}

const caches = new WeakMap<object, Map<string, ReturnType<typeof createCache>>>();

/** A memoized getter: recomputes `fn` only when what it read changes. */
export function cached<T>(owner: object, key: string, fn: () => T): T {
  let map = caches.get(owner);
  if (!map) caches.set(owner, (map = new Map()));
  let cache = map.get(key);
  if (!cache) map.set(key, (cache = createCache(fn)));
  return getValue(cache) as T;
}

// ---------------------------------------------------------------------------
// await equations

/**
 * Waits for upstream async states before starting `make`. If one of them is
 * pending or failed, returns a placeholder with that state instead of
 * starting the request (its inputs aren't known yet).
 */
export function when(upstream: AsyncState[], make: () => unknown): unknown {
  for (const s of upstream) if (s.isError) return { __blocked: { ...PENDING, isPending: false, isError: true, reason: s.reason } };
  for (const s of upstream) if (!s.isSuccess) return { __blocked: PENDING };
  return make();
}

const promiseStates = new WeakMap<object, AsyncState>();

/** The reactive state of a promise: pending until it settles. */
export function promiseState(p: unknown): AsyncState {
  if (isBlocked(p)) return p.__blocked;
  if (!p || typeof (p as Promise<unknown>).then !== 'function') {
    return { isPending: false, isSuccess: true, isError: false, value: p, reason: null };
  }
  let s = promiseStates.get(p as object);
  if (!s) {
    const st = trackedObject({ isPending: true, isSuccess: false, isError: false, value: null as unknown, reason: null as unknown });
    promiseStates.set(p as object, st);
    hold(p as Promise<unknown>, 'await');
    (p as Promise<unknown>).then(
      (value) => Object.assign(st, { isPending: false, isSuccess: true, value }),
      (reason) => Object.assign(st, { isPending: false, isError: true, reason }),
    );
    s = st;
  }
  return s;
}

const settled = new WeakMap<object, Map<string, { version: number; state: AsyncState }>>();

/**
 * Stale-while-revalidate for `refresh(x)`: while a refresh is in flight, keep
 * showing the last settled state instead of flipping back to pending. A
 * change of inputs (a different request at the same version) does go back to
 * pending, so the `loading` boundary shows its fallback.
 */
export function settle(owner: object, key: string, version: number, s: AsyncState): AsyncState {
  let map = settled.get(owner);
  if (!map) settled.set(owner, (map = new Map()));
  const last = map.get(key);
  if (s.isPending) return last && last.version !== version ? last.state : s;
  if (!last || last.state !== s || last.version !== version) map.set(key, { version, state: s });
  return s;
}

/** The value of a settled state: a request's `data`, or a promise's result. */
export function value(s: AsyncState, kind: 'request' | 'promise'): any {
  if (!s.isSuccess) return undefined;
  if (kind === 'request') {
    const doc = s.value as { data?: unknown; content?: { data?: unknown } } | null;
    if (doc && 'data' in doc) return doc.data;
    return doc?.content?.data ?? doc;
  }
  return s.value;
}

export function anyPending(...states: AsyncState[]): boolean {
  return states.some((s) => s.isPending);
}

export function firstError(...states: AsyncState[]): Error | null {
  for (const s of states) if (s.isError) return normalizeError(s.reason);
  return null;
}

function normalizeError(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  if (reason && typeof reason === 'object') {
    const r = reason as any;
    const message = r.message ?? r.content?.errors?.[0]?.detail ?? r.errors?.[0]?.detail ?? String(reason);
    return Object.assign(Object.create(r), { message });
  }
  return new Error(String(reason));
}

/** Glimmer treats `[]` as falsy in `{{#if}}`; `.gx` follows JavaScript. */
/**
 * JavaScript truthiness for `{#if}` (Glimmer treats `[]` as false). Declared
 * as a type guard so Glint narrows the value inside the block, as it would
 * for `{{#if value}}`.
 */
export function truthy<T>(v: T): v is Exclude<T, null | undefined | false | 0 | ''> {
  return !!v;
}

/**
 * Glimmer's truthiness, for `nonEmpty(x)`: JavaScript's, except that an
 * empty array is false (and an object's `isTruthy`, as on Ember proxies,
 * decides for it). What `{{#if x}}` means in a `.gts` template.
 */
export function nonEmpty<T>(v: T): v is Exclude<T, null | undefined | false | 0 | ''> {
  if (Array.isArray(v)) return v.length > 0;
  if (v && typeof v === 'object' && 'isTruthy' in v && typeof (v as { isTruthy: unknown }).isTruthy === 'boolean') return (v as { isTruthy: boolean }).isTruthy;
  return !!v;
}

// ---------------------------------------------------------------------------
// Effects

/**
 * One effect of one component: owned by it in Ember's destroyable tree (as a
 * resource is), so its cleanup runs when the dependencies change and when
 * the component is destroyed.
 */
class EffectInstance {
  deps: unknown[] | null = null;
  cleanup: (() => void) | null = null;
  run = 0;
  constructor(owner: object) {
    associateDestroyableChild(owner, this);
    registerDestructor(this, () => this.stop());
  }
  stop() {
    const c = this.cleanup;
    this.cleanup = null;
    c?.();
  }
}

const effectInstances = new WeakMap<object, Map<string, EffectInstance>>();

/**
 * `effect (deps) { … }` / `effect { … }`: read from the template (which is
 * what re-reads it when a dependency changes), it runs `run` after the
 * render whenever `deps` differ from last time, after cleaning up the
 * previous run.
 */
export function effect(owner: object, key: string, deps: unknown[], run: () => unknown): string {
  let map = effectInstances.get(owner);
  if (!map) effectInstances.set(owner, (map = new Map()));
  let fx = map.get(key);
  if (!fx) map.set(key, (fx = new EffectInstance(owner)));
  const prev = fx.deps;
  if (prev && prev.length === deps.length && prev.every((d, i) => Object.is(d, deps[i]))) return '';
  fx.deps = deps;
  const instance = fx;
  const thisRun = ++instance.run;
  let done!: () => void;
  hold(new Promise<void>((r) => (done = r)), 'effect');
  queueMicrotask(async () => {
    try {
      if (isDestroying(instance) || thisRun !== instance.run) return;
      instance.stop();
      const result = await run();
      if (typeof result !== 'function') return;
      // A newer run, or the component's destruction, makes this cleanup due now.
      if (thisRun === instance.run && !isDestroying(instance)) instance.cleanup = result as () => void;
      else (result as () => void)();
    } finally {
      done();
    }
  });
  return '';
}

// ---------------------------------------------------------------------------
// Actions and optimistic updates (`guess`)

interface Guess {
  value: unknown;
}

const overlays = new WeakMap<object, Map<string, Guess>>();

function overlayFor(owner: object): Map<string, Guess> {
  let map = overlays.get(owner);
  if (!map) overlays.set(owner, (map = trackedMap<string, Guess>()));
  return map;
}

/** Reads an `await` binding through any guess an action is holding over it. */
export function guessed<T>(owner: object, key: string, real: () => T): T {
  const g = overlayFor(owner).get(key);
  return g ? (g.value as T) : real();
}

/**
 * The guesses made by one run of an action. When the action succeeds, guesses
 * on sources stay, guesses on records give way to the server's response, and
 * guesses on loaded data are dropped once the data has been re-requested (if
 * the action refreshed it) and that request has settled. When the action
 * fails, every guess is undone, newest first.
 */
export class Transaction {
  #undo: (() => void)[] = [];
  #settle: (() => Promise<void>)[] = [];
  #controller = new AbortController();
  #onCancel: (() => void)[] = [];
  #cancelled: Promise<never>;
  #rejectCancelled!: (e: unknown) => void;

  constructor() {
    this.#cancelled = new Promise<never>((_, reject) => (this.#rejectCancelled = reject));
    this.#cancelled.catch(() => {});
  }

  /** Aborted when this run is cancelled; pass it to `fetch` and friends. */
  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  get isCancelled(): boolean {
    return this.#controller.signal.aborted;
  }

  /** Cancels the run: it stops at its next `await`, and in-flight requests it awaits are aborted. */
  cancel(): void {
    if (this.isCancelled) return;
    this.#controller.abort(new Cancelled());
    for (const fn of this.#onCancel) fn();
    this.#rejectCancelled(new Cancelled());
  }

  /** An `await` in an action: resolves with `value`, or throws if the run is cancelled first. */
  async step<T>(value: T): Promise<Awaited<T>> {
    if (this.isCancelled) throw new Cancelled();
    const abort = (value as { abort?: () => void } | null)?.abort;
    if (typeof abort === 'function') this.#onCancel.push(() => abort.call(value));
    const result = await Promise.race([value, this.#cancelled]);
    if (this.isCancelled) throw new Cancelled();
    return result as Awaited<T>;
  }

  /** `guess count := value` */
  source<O extends object, K extends keyof O & string>(owner: O, key: K, value: O[K]): O[K] {
    const previous = owner[key];
    owner[key] = value;
    this.#undo.push(() => {
      owner[key] = previous;
    });
    return value;
  }

  /** `guess todos := value` on an `await` binding. `request` reads its current request. */
  binding<T>(owner: object, key: string, request: () => unknown, value: T): T {
    const map = overlayFor(owner);
    const guess: Guess = { value };
    map.set(key, guess);
    const clear = () => {
      if (map.get(key) === guess) map.delete(key);
    };
    this.#undo.push(clear);
    this.#settle.push(async () => {
      try {
        const q = request();
        if (q && typeof (q as Promise<unknown>).then === 'function') await q;
      } catch {
        // A failed refresh shows through the binding's own error state.
      }
      clear();
    });
    return value;
  }

  /** Registers an undo step (used by integrations such as `guessField`). */
  onRollback(undo: () => void): void {
    this.#undo.push(undo);
  }

  #commit: (() => void)[] = [];

  /** Runs `fn` if the action succeeds (`affects x` refreshes `x` this way). */
  onCommit(fn: () => void): void {
    this.#commit.push(fn);
  }

  async commit(): Promise<void> {
    for (const fn of this.#commit) fn();
    await Promise.all(this.#settle.map((s) => s()));
  }

  rollback(): void {
    for (const undo of this.#undo.reverse()) undo();
    this.#undo = [];
    this.#settle = [];
    this.#commit = [];
  }
}

/** How overlapping runs of an action are handled. */
export type Policy = 'drop' | 'restartable' | 'enqueue' | 'keepLatest';

/** Thrown inside a cancelled action run; not treated as a failure. */
export class Cancelled extends Error {
  constructor() {
    super('The action was cancelled');
    this.name = 'Cancelled';
  }
}

/** `sleep(ms)`: waits; in an action, a restart or destroy cancels the wait. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ActionState {
  pending: number;
  error: unknown;
}

const actionStates = new WeakMap<object, Map<string, ActionState>>();

function actionState(owner: object, name: string): ActionState {
  let map = actionStates.get(owner);
  if (!map) actionStates.set(owner, (map = new Map()));
  let state = map.get(name);
  if (!state) map.set(name, (state = trackedObject({ pending: 0, error: null as unknown })));
  return state;
}

/**
 * Wraps an action: runs it in a {@link Transaction}, undoes its guesses if it
 * throws, and records whether it is running and how it last failed (read with
 * `pending(action)` and `failure(action)`). The returned promise rejects with
 * the error, and the error is also logged.
 */
export function action<A extends unknown[], R>(
  owner: object,
  name: string,
  fn: (t: Transaction, ...args: A) => Promise<R>,
  waitFor?: () => unknown[],
  onError?: (error: unknown, ...args: A) => unknown,
  policy?: Policy,
): (...args: A) => Promise<R | undefined> {
  const running = new Set<Transaction>();
  registerDestructor(owner, () => {
    for (const t of running) t.cancel();
  });
  const run = async (...args: A): Promise<R> => {
    const state = actionState(owner, name);
    const t = new Transaction();
    running.add(t);
    state.pending++;
    state.error = null;
    try {
      // Wait for the data the action reads, unless it has already loaded (then the
      // body runs at once, still inside the event that called it).
      if (waitFor && !loadedNow(waitFor())) await t.step(ready(waitFor));
      const result = await fn(t, ...args);
      if (t.isCancelled) throw new Cancelled();
      await t.commit();
      return result;
    } catch (e) {
      t.rollback();
      // A cancelled run (restarted, or its component destroyed) isn't a failure.
      if (e instanceof Cancelled) return undefined as R;
      state.error = normalizeError(e);
      if (onError) {
        await onError(e, ...args);
        return undefined as R;
      }
      throw e;
    } finally {
      state.pending--;
      running.delete(t);
    }
  };
  let queue: Promise<unknown> = Promise.resolve();
  let lastRun: Promise<unknown> = Promise.resolve();
  const track = (p: Promise<R | undefined>) => {
    lastRun = p.catch(() => {});
    return p;
  };
  let latest: { args: A; promise: Promise<R | undefined>; resolve: (v: R | undefined) => void } | null = null;
  const start = (...args: A): Promise<R | undefined> => {
    switch (policy) {
      case 'drop':
        // Ignore calls while a run is in progress (e.g. a double-clicked submit).
        return running.size ? Promise.resolve(undefined) : run(...args);
      case 'restartable':
        // Cancel the run in progress and start over (e.g. search as you type).
        for (const t of running) t.cancel();
        return run(...args);
      case 'enqueue': {
        // Run one at a time, in order.
        const p = queue.then(() => run(...args));
        queue = p.catch(() => {});
        return p;
      }
      case 'keepLatest': {
        // Finish the current run, then run once more with the latest arguments.
        if (!running.size) return track(run(...args));
        if (latest) {
          latest.args = args;
          return latest.promise;
        }
        let resolve!: (v: R | undefined) => void;
        const promise = new Promise<R | undefined>((r) => (resolve = r));
        const next = (latest = { args, promise, resolve });
        void lastRun.then(() => {
          latest = null;
          track(run(...next.args)).then(next.resolve, () => next.resolve(undefined));
        });
        return promise;
      }
      default:
        return track(run(...args));
    }
  };
  return (...args: A) => {
    // Start on the next microtask, never inside the caller: an action called
    // while Ember is rendering (from a modifier, say) can then write state
    // that the render has already read, which Ember otherwise rejects.
    // Called with an event, it starts at once: it's an event handler (never
    // part of a render), and `event.preventDefault()` only works while the
    // event is being dispatched.
    const fromEvent = typeof Event !== 'undefined' && args.some((a) => a instanceof Event);
    const promise = fromEvent ? Promise.resolve(start(...args)) : Promise.resolve().then(() => start(...args));
    hold(promise, `action ${name}`);
    // Event handlers call actions without awaiting them. Report the failure
    // here instead of as an unhandled rejection; `await`ing callers still get it.
    promise.catch((e) => console.error(`EmberScript: action \`${name}\` failed`, e));
    return promise;
  };
}

/** True if every value in `qs` is known to have settled already. */
function loadedNow(qs: unknown[]): boolean {
  return qs.every((q) => {
    if (!q || typeof (q as Promise<unknown>).then !== 'function') return isBlocked(q) ? !q.__blocked.isPending : true;
    const st = promiseStates.get(q as object) ?? settledStates.get(q as object);
    return !!st && !st.isPending;
  });
}

/** Lets integrations (the WarpDrive entry) report a request's state for `loadedNow`. */
export const settledStates = new WeakMap<object, { isPending: boolean }>();

/**
 * Waits until the requests an action reads have settled. A request whose
 * inputs depend on another one only starts once that one has loaded, so this
 * re-reads the list until nothing is blocked any more.
 */
async function ready(waitFor: () => unknown[]): Promise<void> {
  for (let round = 0; round < 10; round++) {
    const qs = waitFor();
    const pending = qs.filter((q): q is Promise<unknown> => !!q && typeof (q as Promise<unknown>).then === 'function');
    const blocked = qs.some((q) => isBlocked(q) && q.__blocked.isPending);
    await Promise.allSettled(pending);
    if (!blocked) return;
  }
}

export function actionPending(owner: object, name: string): boolean {
  return actionState(owner, name).pending > 0;
}

export function actionFailure(owner: object, name: string): Error | null {
  return actionState(owner, name).error as Error | null;
}

// ---------------------------------------------------------------------------
// Routing

interface Router {
  urlFor(...args: unknown[]): string;
  isActive(...args: unknown[]): boolean;
  transitionTo(...args: unknown[]): unknown;
  replaceWith(...args: unknown[]): unknown;
}

/** Looks up the `router` service from a component's owner. */
export function routerFor(component: object): Router {
  const router = getOwner(component)?.lookup('service:router') as Router | undefined;
  if (!router) throw new Error('EmberScript: no `router` service. Routing built-ins need an Ember application.');
  return router;
}

/**
 * The arguments of `navigate`, `urlFor` and `isActive`. For a route written
 * as a `route` file they're `(name, params, { query, replace })`, typed from
 * `app/router.generated.ts`; any other route takes Ember's positional models.
 */
export type RouteArgs<N extends string> = N extends keyof RouteParams
  ? keyof RouteParams[N] extends never
    ? [options?: { query?: Partial<RouteQueryOf<N>>; replace?: boolean }]
    : [params: RouteParams[N], options?: { query?: Partial<RouteQueryOf<N>>; replace?: boolean }]
  : unknown[];
type RouteQueryOf<N> = N extends keyof RouteQuery ? RouteQuery[N] : Record<string, never>;
/** Like `RouteArgs`, but every param may be left out: `isActive('users.show')` means any user. */
export type ActiveArgs<N extends string> = N extends keyof RouteParams
  ? [params?: Partial<RouteParams[N]>, options?: { query?: Partial<RouteQueryOf<N>> }]
  : unknown[];

/** `urlFor('posts.show', { post_id })`: the URL for a route (reactive). */
export function urlFor<N extends string>(router: Router, name: N, ...args: RouteArgs<N>): string {
  return router.urlFor(...routeArgs([name, ...args]).args);
}

/** `isActive('posts')`: whether a route is currently active (reactive). */
export function isActive<N extends string>(router: Router, name: N, ...args: ActiveArgs<N>): boolean {
  return router.isActive(...routeArgs([name, ...args], true).args);
}

/** `navigate('posts.show', { post_id })`: transitions to a route. */
export async function navigate<N extends string>(router: Router, name: N, ...args: RouteArgs<N>): Promise<void> {
  const r = routeArgs([name, ...args]);
  await (r.replace ? router.replaceWith(...r.args) : router.transitionTo(...r.args));
}

// ---------------------------------------------------------------------------
// Services, linked sources, debouncing and forms

/** Looks up a service by its registry name from a component's owner. */
export function serviceFor(component: object, name: string): unknown {
  const service = getOwner(component)?.lookup(`service:${name}`);
  if (!service) throw new Error(`EmberScript: no service named \`${name}\` is registered.`);
  return service;
}

/**
 * A linked source (`source x = expr`): reads `expr` until it is written, and
 * a written value holds until `expr` changes.
 */
export function linked<T>(compute: () => T): { value: T } {
  const base = createCache(compute);
  const local = trackedObject({ written: false, value: undefined as T, base: undefined as T });
  return {
    get value(): T {
      const current = getValue(base) as T;
      return local.written && Object.is(local.base, current) ? local.value : current;
    },
    set value(v: T) {
      local.base = getValue(base) as T;
      local.value = v;
      local.written = true;
    },
  };
}

interface DebounceState {
  input: unknown;
  output: { value: unknown };
  timer: ReturnType<typeof setTimeout> | undefined;
  token?: unknown;
}

const debounces = new WeakMap<object, Map<string, DebounceState>>();

/**
 * `debounced(value, ms)`: `value`, but only once it has stopped changing for
 * `ms` milliseconds. The first value is used straight away.
 */
export function debounced<T>(owner: object, key: string, value: T, ms: number): T {
  let map = debounces.get(owner);
  if (!map) {
    debounces.set(owner, (map = new Map()));
    const states = map;
    registerDestructor(owner, () => {
      for (const s of states.values()) {
        clearTimeout(s.timer);
        if (s.token !== undefined) waiter.endAsync(s.token);
        s.token = undefined;
      }
    });
  }
  let state = map.get(key);
  if (!state) {
    state = { input: value, output: trackedObject({ value: value as unknown }), timer: undefined };
    map.set(key, state);
  } else if (!Object.is(state.input, value)) {
    state.input = value;
    clearTimeout(state.timer);
    const s = state;
    s.token ??= waiter.beginAsync(undefined, 'debounced');
    s.timer = setTimeout(() => {
      s.output.value = s.input;
      if (s.token !== undefined) waiter.endAsync(s.token);
      s.token = undefined;
    }, ms);
  }
  return state.output.value as T;
}

/**
 * Wraps an action for `{on "submit" action}`: prevents the browser's submit
 * and calls the action with the form's data.
 */
export function submit(fn: (data: FormData, event: SubmitEvent) => unknown): (event: SubmitEvent) => void {
  return (event: SubmitEvent) => {
    event.preventDefault();
    void fn(new FormData(event.currentTarget as HTMLFormElement), event);
  };
}

// ---------------------------------------------------------------------------
// Resources: `resource Name(@args) { … value = … }`, read with `use(Name, { … })`

/**
 * A value with a lifetime. It lives as long as the component that `use`s it,
 * sees that component's services, and cleans up its effects when it goes.
 */
export class Resource<Args extends object = object> {
  #args: () => Args;
  constructor(owner: object, args: () => Args) {
    this.#args = args;
    const o = getOwner(owner);
    if (o) setOwner(this, o);
    associateDestroyableChild(owner, this);
  }
  get args(): Args {
    return this.#args();
  }
  get isDestroying(): boolean {
    return isDestroying(this);
  }
  /** Overridden by each resource: runs its effects and returns its value. */
  __run(): unknown {
    return undefined;
  }
}

const used = new WeakMap<object, Map<string, Resource>>();

/** The value of resource `Klass`, created the first time `owner` reads it at `key`. */
export function use<R extends Resource<any>>(
  owner: object,
  key: string,
  Klass: new (owner: object, args: () => R['args']) => R,
  args?: () => R['args'],
): ReturnType<R['__run']> {
  let map = used.get(owner);
  if (!map) used.set(owner, (map = new Map()));
  let instance = map.get(key) as R | undefined;
  if (!instance || (instance.constructor as unknown) !== Klass) {
    if (instance) destroy(instance);
    instance = new Klass(owner, args ?? (() => ({}) as R['args']));
    map.set(key, instance);
  }
  return instance.__run() as ReturnType<R['__run']>;
}

// ---------------------------------------------------------------------------
// `{bind x}` on a <select>

/**
 * Sets a `<select>`'s value. A modifier runs after the element's children
 * are rendered, so the matching `<option>` exists; an attribute would be set
 * before it does and select nothing.
 */
export const setValue = setModifierManager(
  () => ({
    capabilities: capabilities('3.22'),
    createModifier: (): { el: Element | null } => ({ el: null }),
    installModifier: (state: { el: Element | null }, element: Element, args: { positional: unknown[] }) => {
      // Updates aren't given the element, so keep it.
      state.el = element;
      write(element, args.positional[0]);
    },
    updateModifier: (state: { el: Element | null }, args: { positional: unknown[] }) => write(state.el!, args.positional[0]),
    destroyModifier: () => {},
  }),
  class SetValue {},
) as unknown as ModifierLike<{ Element: HTMLSelectElement; Args: { Positional: [unknown] } }>;

function write(element: Element, value: unknown) {
  (element as HTMLSelectElement).value = value == null ? '' : String(value);
}
