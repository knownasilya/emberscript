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
import { trackedObject } from '@ember/reactive/collections';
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
