# Compiled output

A `.gx` component compiles to an ordinary Glimmer component in a `.gts` file: tracked fields, cached getters, services and a `<template>`. Nothing in it needs EmberScript to run except a few helpers from [`@emberscript/runtime`](runtime.md), so you can read it, debug it and step through it like any other component.

## Components

| `.gx` | `.gts` |
| --- | --- |
| `source x := 0` | `@tracked x = 0;` |
| `x = a + b` | `@cached get x() { return this.a + this.b; }` |
| `x = await request(r)` | `@service store`. A `@cached` getter returns `store.request(r)`, and `getRequestState` (via `@emberscript/runtime`) exposes its state; `get x()` returns the `data` |
| `refresh(x)` | Bumps a `@tracked` version, which re-sends the request with `cacheOptions.reload` |
| `action f() {}` | `f = __action(this, "f", async (__t) => {});` |
| `guess x := v` / `guess r.f := v` | `__t.source(…)` / `__t.binding(…)` / `__t.field(…)` on the action's transaction |
| `pending(f)` / `failure(f)` | tracked action state from `@emberscript/runtime` |
| `machine m = { … }` | `m = __machine(this, createMachine({ … }))`: an XState actor with tracked snapshots |
| `<style>` | `<style scoped>` (ember-scoped-css) |
| `x := v` | `this.x = v` |
| `@a` | `this.args.a` in code, `@a` in the template |
| `{#await}` (`{else loading}`, `{else error}`) | `{{#if}}` over getters combining the request states read inside the boundary |
| complex template expressions | Generated getters (`__e1`), or helpers taking the block's locals (`(this.__e2 todo)`) |

For example, [`examples/counter.gx`](../../examples/counter.gx) compiles to:

```gts
import { tracked, cached } from '@glimmer/tracking';
import { on } from '@ember/modifier';
import Component from '@glimmer/component';

interface CounterSignature {
  Args: {};
}

export default class Counter extends Component<CounterSignature> {
  @tracked count: number = 0;

  @cached get double() {
    return this.count * 2;
  }

  @cached get parity() {
    return this.count % 2 === 0 ? 'even' : 'odd';
  }

  __e1 = () => { this.count = this.count - 1 };

  __e2 = () => { this.count = this.count + 1 };

  get __e3() {
    return !!(this.count > 5);
  }

  <template>
    <div class="counter">
      <button {{on "click" this.__e1}}>-</button>
      <output>{{this.count}}</output>
      <button {{on "click" this.__e2}}>+</button>
      <p>Double is {{this.double}}, and {{this.count}} is {{this.parity}}.</p>
      {{#if this.__e3}}
        <p class="warning">That's a lot of clicking.</p>
      {{/if}}
    </div>
  </template>
}

```

See [docs/design.md](../design.md) for the mapping in more detail, including how async values chain.

## Routes

A `route` file writes several files (see [Routes](../guides/07-routes.md#where-route-files-live)). The route class does the work:

| `.gx` | Route class |
| --- | --- |
| `url '/browse/:child_id'` | `export const url = "/browse/:child_id";`, read by `app/router.generated.ts` |
| `params`, `query { … }` | `urlParams(…)` and `urlQuery(…)` check the URL against the declared types; a controller declares the query params |
| `before { … }` | `beforeModel`, with `redirect` bound to the transition |
| `load { … }`, `defer { … }` | `model()` builds a plan: each entry is `plan.entry(name, block, dependencies, run, { kind, cache?, fallback? })`, and `plan.settle(load, defer)` waits for the `load` entries and returns the model |
| `after { … }` | `afterModel`, with the loaded values |
| `parent('guard')` | `this.modelFor('guard')`, typed through `RouteModels` |
| leaving the route | `deactivate()` calls `abortPlan(this)` |
| the entries' types | `declare module '@emberscript/runtime/routes' { interface RouteModels { "guard.browse": { … } } }` |

The page is a component given `@model`. Its `load` values are plain getters, and its `defer` values are promises read through `{#await}`.

For example, from [`playground/app/routes/guard/browse.gx`](../../playground/app/routes/guard/browse.gx):

```ts
async model(raw: Record<string, unknown>, transition: Transition) {
  const params = __urlParams(raw, { child_id: { type: "string", optional: false } }) as { child_id: string };
  const plan = __plan(this, transition);
  const child = plan.entry<Profile>("child", "load", [], async (_ctx) =>
    parent('guard').children.find((c) => c.id === params.child_id) ?? notFound('That profile is not under your care.'), { kind: "value" });
  const candidates = plan.entry<Profile[]>("candidates", "load", [], async (_ctx) =>
    query('profile', { kind: 'candidate' }), { kind: "request" });
  const suggestions = plan.entry<Suggestion[]>("suggestions", "defer", [child], async (_ctx, child: Profile) =>
    query('suggestion', { child: child.id }), { kind: "request" });
  return plan.settle({ child, candidates }, { suggestions }, { __params: params, __query });
}
```
