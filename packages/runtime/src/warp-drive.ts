/**
 * WarpDrive integration for code compiled from EmberScript: `request(…)`,
 * `save`, `create`, `destroy`, and `guess record.field := …`.
 *
 * Kept in its own entry point so that apps that don't use WarpDrive (for
 * example, ones that load data through tRPC) don't need it installed.
 */
import { getOwner } from '@ember/owner';
import { getRequestState } from '@warp-drive/core/reactive';
import { recordIdentifierFor } from '@warp-drive/core';
import { createRecord, deleteRecord, updateRecord } from '@warp-drive/utilities/json-api';
import { hold, isBlocked, settledStates, type AsyncState, type Transaction } from './index.js';

type AnyStore = {
  request(req: unknown): Promise<unknown> & object;
  createRecord?(type: string, attrs: Record<string, unknown>): unknown;
  cache: { patch(op: unknown): void };
};

/** Looks up the `store` service from a component's owner. */
export function storeFor(component: object): AnyStore {
  const owner = getOwner(component);
  const store = owner?.lookup('service:store') as AnyStore | undefined;
  if (!store) throw new Error('EmberScript: no `store` service is registered. Register a WarpDrive store as `service:store`.');
  return store;
}

/**
 * Issues a request through the store. A nonzero `version` (bumped by
 * `refresh(x)`) forces a reload instead of a cache hit.
 */
export function request(store: AnyStore, version: number, req: Record<string, any>): unknown {
  const future = version ? store.request({ ...req, cacheOptions: { ...(req.cacheOptions ?? {}), reload: true } }) : store.request(req);
  hold(future as PromiseLike<unknown>, 'request');
  return future;
}

/** The reactive state of a store request. */
export function requestState(q: unknown): AsyncState {
  if (isBlocked(q)) return q.__blocked;
  const state = getRequestState(q as never) as unknown as AsyncState;
  // Reactive: reads of isPending stay current for actions checking it.
  if (q && typeof q === 'object') settledStates.set(q, state);
  return state;
}

/** `guess record.field := value`: patches the record in the store's cache, undone if the action fails. */
export function guessField<T>(t: Transaction, store: AnyStore, record: object, field: string, value: T): T {
  let key: unknown;
  try {
    key = recordIdentifierFor(record);
  } catch {
    key = null;
  }
  if (!key) throw new Error(`EmberScript: \`guess …${field} := …\` needs a record from the store, but got ${String(record)}`);
  const previous = (record as Record<string, unknown>)[field];
  store.cache.patch({ op: 'update', record: key, field, value });
  t.onRollback(() => store.cache.patch({ op: 'update', record: key, field, value: previous }));
  return value;
}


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

