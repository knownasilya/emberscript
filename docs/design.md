# Design notes

These notes describe how EmberScript maps its semantics onto Ember and WarpDrive, and why.

## Bindings

A component's members bind names. A name's kind decides what you can do with it:

| Kind | Declared as | Readable | Writable | Can do I/O |
| --- | --- | --- | --- | --- |
| source | `source x := v` | yes | with `:=`, in imperative code | — |
| equation | `x = e` | yes | no | no |
| await | `x = await call` | yes, under boundaries | no | its awaited call |
| action | `action f() {}` | as a value or a call | no | yes |
| argument | `component C(@title: string)` | yes, as `@title` | no | — |
| block local | `{#each … as \|x\|}`, `{else as \|e\|}` | yes, inside the block | no | — |
| module | imports, `fn`, `const`, components | yes | no | only non-`pure` imports |

*Imperative code* is the body of an action or effect, or any function written inline: an event handler, a callback passed to a child, a `setInterval` callback inside an effect. Everything else is *derivation*: equations, the initial values of sources, the awaited call's arguments, and expressions in the view.

The checker walks every expression with this table in hand. While it walks, it rewrites names to their compiled form (`count` → `this.count`, `@title` → `this.args.title`) and records which bindings each derivation reads. A read inside a nested function is marked *deferred*. Deferred reads happen at call time, not render time, so they don't count as render-time dependencies.

## Equations and cycles

An equation's dependencies are its non-deferred reads of other equations and awaits. The checker refuses a cycle in that graph. The compiled getter is `@cached`. Glimmer's autotracking takes care of invalidation, so the dependency graph exists only for checking.

## Async values

`x = await call` is the only way to bring async data into a derivation. It compiles to four pieces:

```ts
@tracked __x_v = 0;                       // bumped by refresh(x)
@cached get __x_q() {                     // the request; re-created when inputs change
  return __when([this.__dep_s], () => __request(this.store, this.__x_v, findRecord('user', this.args.id)));
}
get __x_s() {                             // its reactive state
  return __settle(this, 'x', this.__x_v, __state(this.__x_q, 'request'));
}
get x() { return __value(this.__x_s, 'request'); }   // the document's data
```

- **`__x_q`** is cached, so the request is sent once per distinct set of inputs. It reads only the inputs, never the request's state. Reading the state there would send a new request every time the state changed.
- **`__when`** handles chained data. If `x`'s inputs depend on another async value `y` (`posts = await request(query('post', { author: user.id }))`), then `y`'s state is listed. While `y` is pending or failed, `x` reports the same state instead of starting a request with inputs that aren't known yet.
- **`__state`** is WarpDrive's `getRequestState` for store requests, or `getPromiseState` for other promises.
- **`__settle`** implements stale-while-revalidate for `refresh(x)`. While a refresh is in flight, readers keep the last settled state. A change of inputs (a new request at the same version) does go back to pending, so `loading` shows its fallback.

The template never calls the store directly. Reading `x` during render calls `store.request(…)` through the cached getter. WarpDrive request handlers therefore run during render, so a handler must not write tracked state synchronously. The playground's mock API awaits a microtask before touching its request log for this reason.

## Boundaries

For each read in the view, the checker computes two sets of async roots:

- **pending roots:** every `await` binding the read transitively waits on, through equations and through other awaits' inputs.
- **error roots:** the same, except that a traversal stops at an `await … catch`, because that binding handles its own failure (and its inputs' failures).

The view is lowered bottom-up. Each subtree reports the roots it reads that no boundary inside it covers:

- A `loading` boundary covers the pending roots of its body. It compiles to `{{#if this.__pendingN}}fallback{{else}}body{{/if}}`, where `__pendingN` is true if any of those requests is pending.
- An `errored` boundary covers the error roots of its body, the same way, and binds the first error to its fallback parameter.
- A fallback is not covered by its own boundary. A read in a loading fallback still needs an outer `loading`.
- Whatever reaches the component root uncovered is an error: `ASYNC_OUTSIDE_LOADING_BOUNDARY` or `UNHANDLED_FAILURE`, reported at the first read.

Because each boundary only lists the requests its body actually reads, independent parts of a page can load and fail independently.

## Writes and records

Sources are Glimmer tracked fields, which track assignment of the whole value. So `:=` replaces a source, and `a.b := …` is refused. Deep tracking (for example with `trackedObject`) would change the semantics of plain objects stored in sources, and is left for later.

WarpDrive records are immutable views of the cache. They change through requests:

- `save(record, changes)` sends `updateRecord(record, { patch: true })` with a JSON:API body. The JSON:API cache applies the server's response, and every reader of the record is notified. It deliberately does not edit a `checkout()` copy first. The cache works out which fields changed by comparing the response to the local state, so if the change were already applied locally, readers of the immutable record would see nothing to update.
- `create(type, attributes)` uses `store.createRecord` and `createRecord(record)`.
- `destroy(record)` sends `deleteRecord(record)`.

## Optimistic updates

Every action runs through the runtime's `action(owner, name, fn)`. It creates a `Transaction`, passes it to the body as `__t`, and tracks `pending` (a running count) and the last `error` for `pending(a)` and `failure(a)`. `guess` statements compile to calls on the transaction:

- **`__t.source(owner, key, v)`** writes the source and records an undo that puts the old value back.
- **`__t.binding(owner, key, () => this.__x_q, v)`** sets a tracked overlay. Every `await` getter reads through `guessed(owner, key, real)`, so the overlay replaces the loaded value for every reader, equations included. On success, the overlay is dropped only after the binding's *current* request has settled. That request is read at commit time, so it is the new one if the action called `refresh(x)`. This avoids flashing the old data between the end of the action and the arrival of the new list.
- **`__t.field(store, record, field, v)`** applies `store.cache.patch({ op: 'update', record, field, value })` to the record's remote state. Immutable readers are notified, unlike a local edit on a `checkout()` copy (see "Writes and records"). The undo patches the previous value back. On success, the server's response is authoritative.

If the body throws, the undos run newest first and the error is recorded and rethrown. The wrapper also attaches a handler that logs the error, so a click handler that doesn't await the action doesn't produce an unhandled rejection.

## Styles

A scoped `<style>` has to be at the top level of the view, because that's where ember-scoped-css looks for it. For `.gts` it is emitted as `<style scoped>`, and ember-scoped-css renames classes and scopes element selectors at build time. For the `runtime` target, `scopeCss()` does the same job in the compiler. It picks a class from a hash of the component's name and CSS, adds that class to every compound selector (before any pseudo-element, unwrapping `:global(…)`), and recurses into `@media`, `@supports`, `@layer` and `@container`. The code generator adds the class to every HTML element the component renders. The two schemes differ in detail (ember-scoped-css renames classes rather than adding one), but both scope by component.

## The view

The source template is Glimmer with single braces and JavaScript expressions, so lowering is mostly a 1:1 rewrite: `{#if}` → `{{#if}}`, `{on "click" f}` → `{{on "click" …}}`, `@args` stay `@args`, and text and whitespace pass through unchanged. While parsing, the walker swaps `@name` for a same-length identifier so Babel can read it, then rewrites it to `this.args.name`.


The view lowers to a strict-mode Glimmer template:

- **Paths** (`user.name`, `@title`, `todo.done`) stay paths.
- **Other expressions** become generated members:
  - A getter (`get __e1() { … }`) when the expression uses no block locals.
  - An arrow field when the expression is itself a function, such as an event handler.
  - A helper that takes the locals (`__e2 = (todo) => …`, invoked as `(this.__e2 todo)`) when it uses `{#each}` or `{#errored}` locals.
- **`if` conditions** go through `truthy` (or `!!` in a getter), so that `[]` is truthy as in JavaScript. In `{{#if}}`, Glimmer treats an empty array as false.

## Targets

The `gts` target emits decorators and `<template>`, for Embroider's build to process. The `runtime` target emits the same class without decorators: sources and versions are `cell()` boxes, and equations go through `cached()`, which is built on Glimmer's `createCache`. The template becomes a `template(…, { component, scope })` call from `@ember/template-compiler/runtime`. The output then goes through a small type stripper, so a browser can evaluate it with `new Function`. The playground does exactly this, and renders the result with `renderComponent` from `@ember/renderer`.
