/**
 * XState integration for EmberScript's `machine` members.
 *
 * `machine checkout = { initial: …, states: { … } }` in a `.gx` component
 * compiles to `checkout = machine(this, createMachine({ … }))`. Each component
 * instance gets its own actor, started straight away and stopped when the
 * component is destroyed. Snapshots are stored in tracked state, so templates
 * and equations that read `checkout.value`, `checkout.context`,
 * `checkout.matches(…)` and so on update when the machine changes.
 *
 * Kept in its own entry point so that apps without machines don't need xstate.
 */
import { registerDestructor } from '@ember/destroyable';
import { trackedObject } from '@ember/reactive/collections';
import { createActor, type AnyActorLogic, type EventFromLogic, type SnapshotFrom } from 'xstate';

type Snapshot<L extends AnyActorLogic> = SnapshotFrom<L>;
type Field<S, K extends string> = S extends { [P in K]: infer V } ? V : unknown;

/** The snapshot API used here, which machine snapshots have. */
interface LooseSnapshot {
  value?: unknown;
  context?: unknown;
  status: string;
  output?: unknown;
  error?: unknown;
  matches?(value: unknown): boolean;
  hasTag?(tag: string): boolean;
  can?(event: unknown): boolean;
}

type EventOf<L extends AnyActorLogic> = EventFromLogic<L>;
type EventType<L extends AnyActorLogic> = EventOf<L> extends { type: infer T } ? T : string;

/** The reactive view of a running actor that a `machine` member holds. */
export class Machine<L extends AnyActorLogic> {
  readonly actor: ReturnType<typeof createActor<L>>;
  #state: { snapshot: Snapshot<L> };

  constructor(owner: object, logic: L, options?: Parameters<typeof createActor<L>>[1]) {
    this.actor = createActor(logic, options as never);
    this.actor.start();
    this.#state = trackedObject({ snapshot: this.actor.getSnapshot() as Snapshot<L> });
    const update = () => {
      this.#state.snapshot = this.actor.getSnapshot() as Snapshot<L>;
    };
    const subscription = this.actor.subscribe({ next: update, error: update, complete: update } as never) as { unsubscribe(): void };
    registerDestructor(owner, () => {
      subscription.unsubscribe();
      this.actor.stop();
    });
  }

  /** The current snapshot (tracked). */
  get snapshot(): Snapshot<L> {
    return this.#state.snapshot;
  }

  get #loose(): LooseSnapshot {
    return this.#state.snapshot as unknown as LooseSnapshot;
  }

  /** The current state value, e.g. `'idle'` or `{ checkout: 'payment' }`. */
  get value(): Field<Snapshot<L>, 'value'> {
    return this.#loose.value as Field<Snapshot<L>, 'value'>;
  }

  get context(): Field<Snapshot<L>, 'context'> {
    return this.#loose.context as Field<Snapshot<L>, 'context'>;
  }

  /** `'active'`, `'done'`, `'error'` or `'stopped'`. */
  get status(): string {
    return this.#loose.status;
  }

  get output(): unknown {
    return this.#loose.output;
  }

  get error(): unknown {
    return this.#loose.error;
  }

  matches(value: unknown): boolean {
    return this.#loose.matches?.(value) ?? false;
  }

  hasTag(tag: string): boolean {
    return this.#loose.hasTag?.(tag) ?? false;
  }

  /** Whether `event` (or an event of this type) would cause a transition now. */
  can(event: EventType<L> | EventOf<L>): boolean {
    return this.#loose.can?.(toEvent(event)) ?? false;
  }

  /** `send('submit')`, `send('add', { amount: 1 })` or `send({ type: 'add', amount: 1 })`. */
  send(event: EventType<L> | EventOf<L>, payload?: Record<string, unknown>): void {
    this.actor.send(toEvent(event, payload) as never);
  }
}

function toEvent(event: unknown, payload?: Record<string, unknown>): { type: string } {
  return typeof event === 'string' ? { ...payload, type: event } : (event as { type: string });
}

/** Starts an actor for `logic`, owned by `owner` (a component). */
export function machine<L extends AnyActorLogic>(owner: object, logic: L, options?: Parameters<typeof createActor<L>>[1]): Machine<L> {
  return new Machine(owner, logic, options);
}
