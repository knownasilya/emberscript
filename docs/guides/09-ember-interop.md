# Ember interop

A `.gx` component compiles to an ordinary Glimmer component, and anything a `.gts` component can do has a `.gx` spelling:

| Ember | `.gx` |
| --- | --- |
| `@tracked`, `@cached` getters | `source x := …`, `x = …` |
| arguments, `Signature` | `component C(@a: T, @b?: U)`; generics with `component List<T>(@items: T[])` |
| `{{yield x to="name"}}`, `has-block` | `{yield x to="name"}`, `{#if hasBlock("name")}` |
| named blocks, block params | `<:header>…</:header>`, `<Comp as \|x\|>`, `<:default as \|x i\|>` |
| contextual components | `{yield { Field }}` and `<f.Field />`; `<this.X>` and `<@x>` tags |
| `{{#let}}`, `{{#each-in}}`, `{{#in-element}}` | `{#let a as \|x\|}`, `{#each-in obj as \|k v\|}`, `{#in-element target}` |
| modifiers (`ember-modifier`, `on`) | `<div {autofocus}>`, `{on "click" f}` (also on components) |
| services | `service trpc: TrpcService` (or `= 'registry-name'`) |
| `ember-concurrency` tasks | actions with `drop`, `restartable`, `enqueue`, `keepLatest` |
| `ember-resources` cells and resources | top-level `source`, `resource`, `use` |
| tracked collections, `linked` state | `source x = @arg` (follows an argument, holds local writes) |
| routes, `LinkTo`, `{{outlet}}` | route templates as `.gx`, `urlFor`, `isActive`, `navigate`, `{outlet}` |
| destructors, `did-insert` | `effect (deps) { … return cleanup }`, modifiers |

Two escape hatches cover the rest, passed through as written:

- **Raw Glimmer:** `{{if clicks "yes" "no"}}`, `{{#my-helper …}}…{{/my-helper}}` and `{{…}}` modifiers. The checker resolves names inside (so `clicks` becomes `this.clicks`) and still counts reads of loading data.
- **Raw class members:** `class { @tracked clicks = 0; bump = () => { this.clicks++ } }` inside a component. Its members are visible to the template and the rest of the component. Decorators there need the `.gts` target (`RAW_DECORATOR` in the runtime target).

`gx check --strict` (and `compile --strict`) turns both into errors (`RAW_GLIMMER`, `RAW_CLASS`), for codebases that want everything checked. [`examples/ember-features.gx`](../../examples/ember-features.gx) uses all of the above.

## I/O and purity

Imports are I/O unless they are marked `pure`, or come from `@warp-drive/utilities` or another `.gx` file. Calls to I/O, to actions, and to `fetch`, `setTimeout` and the like are allowed only in actions, event handlers and effects, or as the awaited call of `x = await …`. A `fn` is always pure.
