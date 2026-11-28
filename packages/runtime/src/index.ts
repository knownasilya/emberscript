/**
 * Runtime helpers for code compiled from EmberScript (.gx).
 *
 * Compiled components are plain Glimmer components; these helpers cover the
 * few things Ember doesn't ship as one-liners: turning an `await` equation
 * into a reactive async state, combining states for `loading` / `errored`
 * boundaries, effects, and the `save` / `create` / `destroy` mutations.
 */
import { getOwner } from '@ember/owner';
import { registerDestructor } from '@ember/destroyable';
import { trackedMap, trackedObject } from '@ember/reactive/collections';
import { createCache, getValue } from '@glimmer/tracking/primitives/cache';
import { getPromiseState, getRequestState } from '@warp-drive/core/reactive';
import { recordIdentifierFor } from '@warp-drive/core';
import { createRecord, deleteRecord, updateRecord } from '@warp-drive/utilities/json-api';

/** The state of an `await` equation, shaped like WarpDrive's request and promise states. */
export interface AsyncState {
  readonly isPending: boolean;
  readonly isSuccess: boolean;
  readonly isError: boolean;
  readonly value: unknown;
  readonly reason: unknown;
}

type AnyStore = {
  request(req: unknown): Promise<unknown> & object;
  createRecord?(type: string, attrs: Record<string, unknown>): unknown;
};

const PENDING: AsyncState = Object.freeze({ isPending: true, isSuccess: false, isError: false, value: null, reason: null });

interface Blocked {
  __blocked: AsyncState;
}

function isBlocked(q: unknown): q is Blocked {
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

/** Looks up the `store` service from a component's owner. */
export function storeFor(component: object): AnyStore {
  const owner = getOwner(component);
  const store = owner?.lookup('service:store') as AnyStore | undefined;
  if (!store) throw new Error('EmberScript: no `store` service is registered. Register a WarpDrive store as `service:store`.');
  return store;
}

// ---------------------------------------------------------------------------
// await equations

/**
 * Issues a request through the store. A nonzero `version` (bumped by
 * `refresh(x)`) forces a reload instead of a cache hit.
 */
export function request(store: AnyStore, version: number, req: Record<string, any>): unknown {
  if (!version) return store.request(req);
  return store.request({ ...req, cacheOptions: { ...(req.cacheOptions ?? {}), reload: true } });
}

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

/** The reactive state of a request future or a promise. */
export function state(q: unknown, kind: 'request' | 'promise'): AsyncState {
  if (isBlocked(q)) return q.__blocked;
  if (kind === 'request') return getRequestState(q as any) as unknown as AsyncState;
  return getPromiseState(q as Promise<unknown>) as unknown as AsyncState;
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
export function truthy(v: unknown): boolean {
  return !!v;
}

// ---------------------------------------------------------------------------
// Effects

interface EffectRecord {
  deps: unknown[];
  cleanup: (() => void) | null;
}

const effects = new WeakMap<object, Map<string, EffectRecord>>();

/**
 * Runs `run` after render when `deps` change (and once on first render).
 * Read during rendering so that it re-runs when its dependencies change; the
 * body itself runs untracked, in a microtask. If the body returns a function,
 * it is called before the next run and when the component is destroyed.
 */
export function effect(owner: object, key: string, deps: unknown[], run: () => unknown): string {
  let map = effects.get(owner);
  if (!map) {
    effects.set(owner, (map = new Map()));
    const records = map;
    registerDestructor(owner, () => {
      for (const r of records.values()) r.cleanup?.();
    });
  }
  const prev = map.get(key);
  if (!prev || prev.deps.length !== deps.length || prev.deps.some((d, i) => !Object.is(d, deps[i]))) {
    const record: EffectRecord = { deps, cleanup: null };
    map.set(key, record);
    queueMicrotask(async () => {
      prev?.cleanup?.();
      if ((owner as { isDestroying?: boolean }).isDestroying) return;
      const result = await run();
      if (typeof result === 'function') {
        if (map!.get(key) === record && !(owner as { isDestroying?: boolean }).isDestroying) record.cleanup = result as () => void;
        else (result as () => void)();
      }
    });
  }
  return '';
}

// ---------------------------------------------------------------------------
// Mutations

function resourceBody(record: unknown, attributes: Record<string, unknown>) {
  const key = recordIdentifierFor(record) as { type: string; id: string | null };
  return JSON.stringify({ data: { type: key.type, ...(key.id ? { id: key.id } : {}), attributes } });
}

/**
 * Saves `changes` to a record by sending them in an update request. The
 * record changes when the server's response lands in the cache, which
 * notifies everything that reads it.
 *
 * (Editing a `checkout()` copy first would make the response look like "no
 * change" to the JSON:API cache, and readers of the immutable record would
 * not be notified.)
 */
export async function save<T extends object>(store: AnyStore, record: T, changes: Partial<T>): Promise<T> {
  const req = updateRecord(record, { patch: true }) as Record<string, any>;
  req.body = resourceBody(record, changes as Record<string, unknown>);
  await store.request(req);
  return record;
}

/** Creates a record of `type` with `attributes` and saves it. Resolves to the saved record. */
export async function create(store: AnyStore, type: string, attributes: Record<string, unknown>): Promise<unknown> {
  if (!store.createRecord) throw new Error('EmberScript: `create` needs a store with `createRecord`');
  const record = store.createRecord(type, attributes);
  const req = createRecord(record) as Record<string, any>;
  req.body = resourceBody(record, attributes);
  const result = (await store.request(req)) as { content?: { data?: unknown } };
  return result?.content?.data ?? record;
}

/** Deletes a record on the server and removes it from the cache. */
export async function destroy(store: AnyStore, record: object): Promise<void> {
  const req = deleteRecord(record) as Record<string, any>;
  await store.request(req);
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

interface RecordCache {
  cache: { patch(op: unknown): void };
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

  /** `guess record.field := value`: patches the record in the store's cache. */
  field<T>(store: RecordCache, record: object, field: string, value: T): T {
    let key: unknown;
    try {
      key = recordIdentifierFor(record);
    } catch {
      key = null;
    }
    if (!key) throw new Error(`EmberScript: \`guess …${field} := …\` needs a record from the store, but got ${String(record)}`);
    const previous = (record as Record<string, unknown>)[field];
    store.cache.patch({ op: 'update', record: key, field, value });
    this.#undo.push(() => store.cache.patch({ op: 'update', record: key, field, value: previous }));
    return value;
  }

  async commit(): Promise<void> {
    await Promise.all(this.#settle.map((s) => s()));
  }

  rollback(): void {
    for (const undo of this.#undo.reverse()) undo();
    this.#undo = [];
    this.#settle = [];
  }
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
): (...args: A) => Promise<R> {
  const run = async (...args: A): Promise<R> => {
    const state = actionState(owner, name);
    const t = new Transaction();
    state.pending++;
    state.error = null;
    try {
      if (waitFor) await ready(waitFor);
      const result = await fn(t, ...args);
      await t.commit();
      return result;
    } catch (e) {
      t.rollback();
      state.error = normalizeError(e);
      throw e;
    } finally {
      state.pending--;
    }
  };
  return (...args: A) => {
    const promise = run(...args);
    // Event handlers call actions without awaiting them. Report the failure
    // here instead of as an unhandled rejection; `await`ing callers still get it.
    promise.catch((e) => console.error(`EmberScript: action \`${name}\` failed`, e));
    return promise;
  };
}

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
}

/** Looks up the `router` service from a component's owner. */
export function routerFor(component: object): Router {
  const router = getOwner(component)?.lookup('service:router') as Router | undefined;
  if (!router) throw new Error('EmberScript: no `router` service. Routing built-ins need an Ember application.');
  return router;
}

/** `urlFor('posts.show', id)`: the URL for a route (reactive). */
export function urlFor(router: Router, ...args: unknown[]): string {
  return router.urlFor(...args);
}

/** `isActive('posts')`: whether a route is currently active (reactive). */
export function isActive(router: Router, ...args: unknown[]): boolean {
  return router.isActive(...args);
}

/** `navigate('posts.show', id)`: transitions to a route. */
export async function navigate(router: Router, ...args: unknown[]): Promise<void> {
  await router.transitionTo(...args);
}
