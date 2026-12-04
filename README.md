# EmberScript

**Reactive UI as a language, compiled to Ember.** EmberScript is a small language for Ember components. Its `.gx` files state their reactivity rules outright, and a checker enforces them before the code runs. The compiler turns each file into an ordinary `.gts` component: Glimmer autotracking for state, and [WarpDrive](https://github.com/warp-drive-data/warp-drive) for data.

It is modelled on [ReactiveScript](https://github.com/solidjs/reactivescript), which does the same thing for Solid. EmberScript keeps that idea and maps it onto Ember's signals (`@tracked`, `@cached`) and WarpDrive's requests.

```gx
import { findRecord } from '@warp-drive/utilities/json-api'

type User = { id: string; name: string }

export default component Profile(@id: string) {
  source editing := false                                    // state you write
  user: User = await request(findRecord('user', @id))        // data you load
  initials = user.name.split(' ').map((w) => w[0]).join('')  // always true

  <template>
    {#errored}
      {#loading}
        <h2>{initials} · {user.name}</h2>
        <button {on "click" () => { editing := !editing }}>Edit</button>
        <button {on "click" () => refresh(user)}>Reload</button>
      {else}
        <p>Loading…</p>
      {/loading}
    {else as |e|}
      <p>Couldn't load: {e.message}</p>
    {/errored}
  </template>
}
```

Mistakes are refused at compile time. This is `gx check` on [`examples/mistakes.gx`](examples/mistakes.gx):

```
examples/mistakes.gx:9:3: error CYCLE `a` depends on itself: a → b → a
examples/mistakes.gx:14:30: error WRITE_TO_NON_SOURCE `double` is an equation: only sources are written
examples/mistakes.gx:16:30: error ASSIGNMENT_OPERATOR `+=` can't write `count`: write sources with `:=`, e.g. `count := …`
examples/mistakes.gx:18:15: error ASYNC_OUTSIDE_LOADING_BOUNDARY `user` is loading on first render: wrap this part of the view in `{#loading} … {else} … {/loading}`
examples/mistakes.gx:18:15: error UNHANDLED_FAILURE `user` can fail: wrap this part of the view in `{#errored} … {else as |e|} … {/errored}`, or add `catch (e) => …` to the `await`
```

> **Status:** experimental (0.1). The language and its output may change.

## Contents

- [The idea](#the-idea)
- [Getting started](#getting-started)
- [Language reference](#language-reference)
- [What the checker enforces](#what-the-checker-enforces)
- [How it compiles](#how-it-compiles)
- [Playground](#playground)
- [Repository layout](#repository-layout)
- [Limitations and roadmap](#limitations-and-roadmap)

## The idea

In Ember you already work with signals. `@tracked` fields are sources, getters (`@cached` or not) are derivations, and actions write sources. WarpDrive adds requests, whose state (pending, fulfilled or rejected) is reactive too. These rules mostly live in convention and code review:

- **Write only sources.** Writing to a getter, an argument or a cached request is a bug.
- **Derive, don't sync.** A derived value should be an expression that is always true, not a field you keep up to date.
- **No side effects while rendering.** Loading and saving happen in actions, or in requests the template reads.
- **Handle async in the template.** Anything that reads loading data has to account for both the pending and the failed state.

EmberScript makes these rules part of the language. **Sources** are written with `:=`, only in actions and event handlers. **Equations** (`x = …`) are always true, and the compiler refuses to write them. **Async data** is declared with `x = await request(…)`. The checker then follows every read of `x`, including reads through equations that depend on it, and requires each to sit under a `loading` boundary and an `errored` boundary (or a `catch`).

The output is plain Ember, with no new runtime model. A source becomes a `@tracked` field, an equation becomes a `@cached` getter, an `await` becomes a WarpDrive request with `getRequestState`, and the view becomes a `<template>`. You can read the output, commit it, and mix compiled components with hand-written ones.

### Design principles

New syntax is judged by these, in order:

- **Say what, not how.** Prefer a declaration the compiler turns into the right Ember code (`load { user = findRecord(…) }`) over a pattern people have to remember (a `model()` hook with `Promise.all`, an `AbortController` and a `try`/`catch`).
- **Make the mistake impossible, or a named error.** Safe defaults (every route request carries an abort signal) beat a lint rule; a lint rule beats a convention.
- **Every error says how to fix it.** Each diagnostic has a code, a reason and a fixed example (`gx explain CODE`), so an agent can correct its own output without guessing.
- **The output is ordinary Ember.** Readable, typed by Glint, and mixable with hand-written code.

## Getting started

Requirements: Node 20.19 or later, and an Ember app built with Vite (Embroider) that has a WarpDrive store registered as `service:store`.

```bash
npm install -D @emberscript/compiler
```

```bash
npm install @emberscript/runtime
```

### With the Vite plugin

Add the plugin first in your `vite.config.mjs`, before Embroider's plugins:

```js
import { emberscript } from '@emberscript/compiler/vite';

export default defineConfig({
  plugins: [
    emberscript({
      // optional: .gx files Ember finds by convention (route templates)
      mirror: [{ from: 'app/templates-gx', to: 'app/templates' }],
    }),
    classicEmberSupport(),
    ember(),
    babel({ babelHelpers: 'runtime', extensions }),
  ],
});
```

There are two ways to use `.gx` files with the plugin:

- **Import them.** `import Card from './card.gx'` compiles the file in memory to `.gts`, served as `card.gx.gts`, and Embroider's usual `.gts` pipeline (template tag, Babel, ember-scoped-css) does the rest. Checker errors show in Vite's error overlay with a code frame, and editing a `.gx` file reloads the page.
- **Mirror them.** Ember finds route templates (and resolver-looked-up components) by file name, not by import, so they need to exist as `.gts` files. `mirror` compiles each `.gx` file in `from` to a `.gts` file in `to`, at startup and on every change. A file with errors isn't written, and its problems are printed in the terminal.

#### Types for `.gx` imports (Glint)

The plugin writes each `.gx` file's compiled `.gts` to `.gx-types/`, mirroring the app (`app/components/card.gx` → `.gx-types/app/components/card.gx.gts`), at startup and on every change. Point TypeScript at it with `rootDirs`, and `import Card from './card.gx'` gets the component's real signature: Glint checks the arguments you pass, the blocks and the element type, and errors inside the `.gx` code show up too.

```jsonc
// tsconfig.json
{
  "include": ["app", "types", ".gx-types"],
  "compilerOptions": {
    "rootDirs": [".", ".gx-types"],
    "paths": {
      // if you import through an alias, add the types directory after it
      "my-app/*": ["./app/*", "./.gx-types/app/*"]
    },
    "types": ["@emberscript/compiler/types"] // fallback for files without types yet
  }
}
```

Add `.gx-types` to `.gitignore`. In CI, generate the types before Glint runs, since there's no dev server: `gx types && ember-tsc --noEmit`. If `tsconfig.json` doesn't mention the directory, the plugin prints the setup above once. `emberscript({ types: false })` turns this off, and `types: 'other-dir'` moves it. Files that `mirror` compiles are real `.gts` files already, so they get no copy here.

### With the CLI

Compile `.gx` files to `.gts` next to them, or into another directory:

```bash
npx gx compile app/components
```

```bash
npx gx compile src --out app/components/generated
```

Write the types directory for Glint (see above), for CI or projects without the plugin:

```bash
npx gx types
```

Convert existing Glimmer components:

```bash
npx gx from-gts app/components/profile-card.gts      # writes profile-card.gx next to it
```

It converts `@tracked` fields to sources, getters to equations, `@service` to `service`, methods that change state to actions, and the template from Glimmer to `.gx` syntax. Then it rewrites the common patterns:

- A `this.isSaving = true; try { … } finally { this.isSaving = false }` flag becomes `pending(save)`, and the `catch` becomes the action's.
- Arguments copied in the constructor become `source x = @x`, which also follows later changes.
- Locals that would shadow a member are renamed.
- `{{#if x}}` keeps Glimmer's meaning, where an empty array is false. Arrays (from the declared types, including types imported from relative files) become `{#if x.length}`, values that can't be arrays stay as they are, and the rest become `{#if nonEmpty(x)}`.

Anything it can't convert stays in `class { … }` or raw Glimmer, and it prints a note for each, so the result compiles and can be finished by hand. On the 94 components of a real Ember app, every converted file compiled, Glint passed and the app's rendering tests passed with all of them swapped in.

Apply the fixes that have one right answer (`+=` → `:=`, `source x := @y` → `source x = @y`, `drop` on a submit action, `onClick=` → `{on "click" …}`), then check what's left:

```bash
npx gx fix app
```

`gx check --json` includes the same fix as edits (`fix.edits: [{ start, end, text }]`), for editors and agents.

Format `.gx` files (re-indents from the code's brackets and the template's tags and blocks; never re-wraps). `--check` lists unformatted files and exits non-zero, for CI. If formatting would change what a file compiles to, it's left alone:

```bash
npx gx fmt app
```

Check without writing anything (exits non-zero on errors, for CI):

```bash
npx gx check app
```

The compiled components import a few helpers from `@emberscript/runtime`, so the app needs that package as a dependency. Integrations live in their own entry points, so their libraries are only needed when you use them: `@emberscript/runtime/warp-drive` (for `request`, `save`, `create`, `destroy` and record-field guesses, which expect a WarpDrive store registered as `service:store`) and `@emberscript/runtime/xstate` (for `machine`). The playground's [`store.ts`](playground/app/services/store.ts) shows a minimal one.

### The compiler as a library

```ts
import { compile, formatDiagnostic } from '@emberscript/compiler';

const { ok, code, diagnostics } = compile(source, { target: 'gts' });
for (const d of diagnostics) console.error(formatDiagnostic(d, source, 'app.gx'));
```

There are two targets:

- **`gts`** (the default) emits an idiomatic `.gts` module for an Ember build.
- **`runtime`** emits plain JavaScript whose templates are compiled in the browser with `@ember/template-compiler/runtime`. Its imports are rewritten to `__require(…)` calls and its exports are assigned to `__exports`. The playground runs the `runtime` target.

## Language reference

A `.gx` file is a module. At the top level it can contain:

| Item | Example |
| --- | --- |
| Imports | `import { findRecord } from '@warp-drive/utilities/json-api'` |
| Pure imports | `import pure { formatDate } from './format.js'` |
| Types | `type Todo = { id: string; title: string }` · `interface …` |
| Pure functions | `fn area(w: number, h: number): number => w * h` |
| Constants | `const LIMIT = 10` |
| Components | `export default component Card(@title: string) { … <template>…</template> }` |

Expressions are TypeScript, but they can't use `this`, classes or assignment operators.

### Components

```gx
export default component TodoItem(@todo: Todo, @onToggle: (t: Todo) => void, @compact?: boolean) {
  // members: sources, equations, awaits, actions, effects
  <template>
    …the view, which comes last
  </template>
}
```

A component declares its arguments with `@`, as in Glimmer. The declarations become the signature's `Args`, so `@compact?: boolean` is optional. Arguments are read-only:

- `@todo` means the same in code and in the template. In code it compiles to `this.args.todo`.
- Writing an argument is an error (`WRITE_TO_ARG`). To change a parent's state, the parent passes a callback.
- `{yield}` renders the block passed between the component's tags.
- An argument can have a default: `@size: Size = 'md'`. Callers may leave it out (or pass `null`), and inside the component `@size` is always a `Size`. The default is any pure expression, including other arguments (`@id: string = \`field-${@name}\``); it compiles to a cached getter, so a default like `[]` is the same array on every read, and TypeScript checks it against the declared type.

### Sources: `source name := value`

```gx
source count := 0
source draft: string := ''
```

A source is state you write. It compiles to a `@tracked` field. You write it with `:=`, and only inside actions, event handlers and effects:

```gx
<button {on "click" () => { count := count + 1 }}>+</button>
```

You write a source by giving it a whole new value, for example `items := [...items, item]` or `form := { ...form, name }`. Writing part of a source (`items[0] := …`) is refused, because only the source itself is tracked.

**Linked sources.** `source status = @status` (with `=` rather than `:=`) is a source that follows a value: it starts as `@status`, a write holds until `@status` changes, and then it follows `@status` again. Use it for local edits of something passed in, instead of copying arguments into state in a constructor:

```gx
source membership: Status | null = @profile?.membershipStatus ?? null
```

### Services: `service name: Type`

```gx
service trpc: TrpcService
service toast: ToastService
service routing: RouterService = 'router'   // a different local name
```

A service compiles to `@service declare trpc: TrpcService` (with `@service('router')` when the names differ). Calling a service method is I/O, so it happens in actions, handlers and effects, or as the awaited call of an `await` value:

```gx
options = await trpc.getChurchChangeOptions(@userId) catch => ({ allowed: false, churches: [] })
```

### Equations: `name = expression`

```gx
double = count * 2
visible = showDone ? todos : todos.filter((t) => !t.done)
```

An equation is always true. It compiles to a `@cached` getter that recomputes when what it read changes. You cannot write to an equation. Equations cannot do I/O, and cannot depend on themselves, directly or through other equations.

### Loading data: `name = await …`

```gx
user: User = await request(findRecord('user', @id))
posts: Post[] = await request(query('post', { author: user.id }))
stats = await loadStats(@id)           // any promise-returning function
avatar = await request(findRecord('image', user.avatarId)) catch (e) => null
```

- `request(r)` sends a WarpDrive request through the store. Use the builders from `@warp-drive/utilities/json-api` (or your own). The value is the response's `data`.
- Any other awaited call must return a promise. Its value is what the promise resolves to.
- The request is re-sent whenever its inputs change. In the example above, `posts` waits for `user` to load and re-runs when `user.id` changes.
- `refresh(user)` re-sends the request and bypasses the cache. While it is in flight, the old value stays on screen.
- `catch (e) => fallback` handles the failure where the value is loaded, so readers don't need an `errored` boundary.
- An `await` value always shows the result for its *current* inputs, so a slow old response can never overwrite a newer one.

**Debouncing.** `debounced(value, ms)` is `value`, updated only once it has stopped changing for `ms` milliseconds. Use it to stop a search from loading on every keystroke:

```gx
source query := ''
results = await trpc.search(debounced(query.trim(), 200)) catch => []
```

### Boundaries: `loading` and `errored`

A value from `await` is pending at first and may fail. Every place in the view that reads it, including through an equation, must be inside a `loading` boundary. It must also be inside an `errored` boundary, unless the `await` has a `catch`.

```gx
{#errored}
  {#loading}
    <h2>{user.name}</h2>
  {else}
    <p>Loading…</p>
  {/loading}
{else as |e|}
  <p class="error">{e.message}</p>
  <button {on "click" () => refresh(user)}>Retry</button>
{/errored}
```

The block renders its content when the data is ready. `{else}` is the fallback: shown while loading for `{#loading}`, and on failure for `{#errored}` (with the error as `|e|`, or `error` if you don't name it).

A boundary covers only the values read inside it. Nest boundaries to handle parts of the page independently.

`{#await}` is both at once, the usual case:

```gx
{#await}
  <h2>{user.name}</h2>
{else loading}
  <p>Loading…</p>
{else error as |e|}
  <p class="error">{e.message}</p>
{/await}
```

Both fallbacks are optional. Leave out `{else error}` and failures still have to be handled, by an outer `{#errored}` or a `catch` (the checker says so), rather than being silently swallowed.

### Actions: `action name(params) { … }`

```gx
action add() {
  const title = draft.trim()
  if (!title) return
  draft := ''
  await create('todo', { title, done: false })
  refresh(todos)
}
```

**`affects`.** An action that changes server data usually needs a list re-requested afterwards. `affects` says which, and they are refreshed when the action succeeds (before its guesses are released, so a guessed list stays up until the new one arrives):

```gx
action add() drop affects todos {
  guess todos := [...todos, { id: 'new', title: draft, done: false }]
  await create('todo', { title: draft, done: false })
}
```

An action may write sources, await, and call I/O. It compiles to an async function field wrapped by the runtime's `action()`, which runs it as a transaction (see [optimistic updates](#optimistic-updates-guess)) and tracks its state.

An action starts on the next microtask, so calling one while Ember renders (from a modifier, say) can't write state the render already read. Called with an event, it starts at once instead, so `event.preventDefault()` in its body still works. Its `catch` block sees the action's parameters as well as the error. Arrow functions in the view (`{on "click" () => …}`) can also write and do I/O, but can't `guess`.

Mutations through the store:

| Call | Does |
| --- | --- |
| `request(r)` | Sends any WarpDrive request |
| `create(type, attributes)` | Creates a record and saves it |
| `save(record, changes)` | Sends a PATCH with `changes`; the record updates when the response arrives |
| `destroy(record)` | Deletes the record |
| `refresh(x)` | Re-sends the request behind `x = await …` |

Records from requests are read-only. Write them with `save`, not `:=`.

**Handling failure.** `catch` after the body handles the action's failure. The action's guesses are still undone and `failure(action)` still reports the error, but it isn't rethrown or logged:

```gx
action save() {
  await trpc.updateUserProfile({ … })
  toast.show({ title: 'Saved' })
} catch (e) {
  toast.show({ title: "We couldn't save that", description: e.message, variant: 'destructive' })
}
```

**Forms.** When an action is a form's submit handler, `<form {on "submit" save}>`, it receives the form's `FormData` and the browser's own submit is prevented: `action save(form: FormData) { … form.get('note') … }`.

**Concurrency.** By default, every call starts a new run. A policy after the parameters controls overlapping runs, with the same policies as ember-concurrency:

| Policy | While a run is in progress, a new call… | Use for |
| --- | --- | --- |
| `drop` | is ignored | submit buttons (no double saves) |
| `restartable` | cancels the run in progress and starts over | search as you type |
| `enqueue` | waits its turn | ordered writes |
| `keepLatest` | runs once more, with the latest arguments, after the current run | autosave |

```gx
action search(text: string) restartable {
  query := text
  await sleep(250)                                  // a new keystroke cancels this run here
  results := await trpc.search(text, { signal })    // …or aborts this request
}
```

Every `await` in an action is a cancellation point. A cancelled run (restarted, or its component destroyed) stops at its next `await`, aborts the WarpDrive request it was waiting on, undoes its guesses, and isn't reported as a failure. `signal` is the run's `AbortSignal`, for `fetch` and similar APIs, and `sleep(ms)` waits. Running actions are cancelled when their component is destroyed.

### Optimistic updates: `guess`

`guess` shows a change straight away, before the server answers. Every guess belongs to the run of the action that made it:

```gx
action toggle(todo: Todo) {
  guess todo.done := !todo.done          // patch the record in the cache now
  await save(todo, { done: todo.done })
}

action add() {
  guess draft := ''                       // clear the input now
  guess todos := [...todos, { id: `new-${Date.now()}`, title: draft, done: false }]
  await create('todo', { title: draft, done: false })
  refresh(todos)
}
```

| Guess on | Shows immediately by | When the action succeeds | When it fails |
| --- | --- | --- | --- |
| a source (`guess draft := ''`) | writing it | the value stays | the old value is put back |
| loaded data (`guess todos := […]`) | overlaying the binding's value | the overlay stays until any refresh the action started has landed, then the real data shows | the overlay is dropped |
| a record field (`guess todo.done := v`) | patching the record in WarpDrive's cache, which updates every reader | the server's response takes over | the field is patched back |

Guesses are undone newest first. `guess` only works directly in an action body. A guess on loaded data lasts only as long as the action, so the action should `refresh` the data (or the change should arrive some other way) or the guess will disappear when it ends.

Two built-ins expose an action's state to the view and to equations:

```gx
<button disabled={pending(add)}>{pending(add) ? 'Adding…' : 'Add'}</button>
{#if failure(toggle)}<p class="error">Couldn't save: {failure(toggle)?.message}</p>{/if}
```

`pending(a)` is true while `a` is running. `failure(a)` is the error from `a`'s last run, or `null`, and resets when `a` runs again. A failed action is also logged, and the promise it returns rejects, so an action that awaits it can catch the failure.

### State machines: `machine name = …`

For behaviour with more than a couple of states, model it as an [XState v6](https://github.com/statelyai/xstate/tree/next/docs) machine. A `machine` member takes a machine config (an object literal) or existing machine/actor logic:

```gx
import { createAsyncLogic, types } from 'xstate'

export default component Feedback() {
  machine feedback = {
    schemas: { events: { edit: types<{ comment: string }>(), submit: types<{}>() } },
    initial: 'form',
    context: { comment: '', error: null as string | null },
    states: {
      form: {
        on: {
          edit: ({ context, event }) => ({ context: { ...context, comment: event.comment } }),
          submit: ({ context }) => {
            if (!context.comment.trim()) return { context: { ...context, error: 'Say something!' } }
            return { target: 'sending' }
          },
        },
      },
      sending: { tags: ['busy'], invoke: { src: sendLogic, onDone: { target: 'thanks' }, onError: { target: 'form' } } },
      thanks: { after: { '3s': { target: 'form' } } },
    },
  }

  busy = feedback.hasTag('busy')

  <template>
    {#if feedback.matches('thanks')}
      <p>Thanks!</p>
    {else}
      <textarea value={feedback.context.comment} {on "input" (e: Event) => feedback.send('edit', { comment: (e.target as HTMLTextAreaElement).value })}></textarea>
      <button disabled={busy} {on "click" () => feedback.send('submit')}>Send</button>
    {/if}
  </template>
}
```

How a `machine` member behaves:

- **One actor per component instance.** It starts when the component is created and stops when the component is destroyed.
- **Reactive reads.** `feedback.value`, `.context`, `.status`, `.matches(…)`, `.hasTag(…)` and `.can(…)` are tracked, so the template and equations update on every transition. `.snapshot` and `.actor` give the full XState objects.
- **Sending events.** `feedback.send('edit', { comment })` is shorthand for `send({ type: 'edit', comment })`. Sending changes state, so like any write it's only allowed in actions and handlers (`IO_IN_DERIVATION` otherwise). The machine itself can't be assigned (`WRITE_TO_NON_SOURCE`).
- **XState v6 style.** Transitions are functions that return `{ target, context }`, guards are plain `if`s, and effects are queued with `enq`. `xstate` imports count as pure, so you can define logic like `createAsyncLogic(…)` at the top level.

The compiled code imports `@emberscript/runtime/xstate`, a separate entry point, so `xstate` (`npm install xstate@beta`) is only needed when you use `machine`. See [`examples/feedback.gx`](examples/feedback.gx), which is also in the playground.

### Effects: `effect (deps) { … }`

```gx
effect (running) {
  if (!running) return
  const id = setInterval(() => { now := new Date() }, 1000)
  return () => clearInterval(id)
}
```

An effect runs after rendering: once on first render, then whenever one of the listed values changes. If it returns a function, that function runs before the next run and when the component is destroyed. Reach for an effect last; most things are equations or actions.

### Cells and resources

These follow [ember-resources](https://github.com/NullVoxPopuli/ember-resources). A `source` at the top level of a file is a **cell**: one value shared by every component that reads it, in this module or any module that imports it. It follows the same rules as a component's sources: write it with `:=`, only in actions, handlers and effects, and write the whole value.

```gx
export source hour12 := false      // a cell; `import { hour12 } from './clock.gx'` shares it
```

A **resource** is a component without a template. It has sources, equations, effects and services like a component, and it computes a `value`. A component reads it with `use`:

```gx
export resource Clock(@locale: string, @zone: string) {
  source now := new Date()
  effect () {
    const id = setInterval(() => { now := new Date() }, 1000)
    return () => clearInterval(id)
  }
  value = now.toLocaleTimeString(@locale, { hour12, timeZone: @zone })
}

component CityTime(@city: string, @zone: string) {
  time = use(Clock, { locale: 'en-GB', zone: @zone })
  <template><li>{@city} {time}</li></template>
}
```

- **Lifetime.** The resource is created the first time the component reads it and destroyed with the component, so its effects' cleanups run then: remove a `CityTime` and its timer stops.
- **Arguments stay live.** `use` passes its arguments as a function, so `@zone` changing updates the resource without re-creating it.
- **Owner.** A resource has the component's owner, so `service` members and `request(…)` work inside it.
- **Checks.** A resource without a `value` is refused (`RESOURCE_VALUE`), as is one with a template (`RESOURCE_TEMPLATE`).

`resource` compiles to a class extending `Resource` from `@emberscript/runtime`, and `use(R, args)` to `use(this, key, R, () => args)`, which keeps one instance per component and call site. See [`examples/resources.gx`](examples/resources.gx).

### The view

The view is a Glimmer template inside `<template>…</template>`, written with single braces, and the expressions in it are JavaScript:

```gx
<template>
  <input value={draft} {on "input" (e: Event) => { draft := (e.target as HTMLInputElement).value }} />
  {#each visible key="id" as |todo|}
    <li class="todo {todo.done ? 'done' : ''}">{todo.title}</li>
  {else}
    <li>Nothing to do.</li>
  {/each}
  <TodoItem @todo={todo} @onToggle={toggle} class="compact" />
</template>
```

| `.gx` | Compiles to |
| --- | --- |
| `{expr}` | `{{this.x}}`, `{{@x}}`, or a generated helper |
| `{on "click" handler}` in a tag | `{{on "click" …}}` |
| `class="a {expr} b"` | `class="a {{…}} b"` |
| `<Child @name={v} @title="x" class="y">` | the same: `@`-attributes are arguments, the rest are HTML attributes for `...attributes` |
| `...attributes` | `...attributes` (and sets the signature's `Element`) |
| `{#if a} … {else if b} … {else} … {/if}` | `{{#if}}`, with JavaScript truthiness (`[]` is truthy). Write `{#if list.length}`, or `{#if nonEmpty(x)}` for Glimmer's (an empty array is false) |
| `{#unless a} … {/unless}` | `{{#if}}` on `!a` |
| `{#each list key="id" as \|item index\|} … {else} … {/each}` | `{{#each}}` |
| `{#loading} … {else} … {/loading}` | `{{#if pending}} fallback {{else}} … {{/if}}` |
| `{#errored} … {else as \|e\|} … {/errored}` | `{{#if error}}{{#let error as \|e\|}} fallback {{/let}}{{else}} … {{/if}}` |
| `{yield}` / `{yield to="icon"}` | `{{yield}}` / `{{yield to="icon"}}` |
| `<Card as \|c\|>`, `<:icon>…</:icon>` | block parameters and named blocks, as in Glimmer |
| `<Button {on "click" f}>` | modifiers on a component apply to its `...attributes` element |
| `{bind x}` in a tag | `value={{x}}` + `{{on "input" …}}`; `checked` + `change` for checkboxes and radios (`value="a"` picks the radio's value); `valueAsNumber` for number and range inputs; a modifier for `<select>` |
| `{#await} … {else loading} … {else error as \|e\|} … {/await}` | `{#loading}` inside `{#errored}` |
| `{#match x}{when "a", "b"} … {when "c"} … {else} … {/match}` | `{{#if}}`/`{{else if}}` on `x === …`; without `{else}`, a type check that every case of `x`'s type is covered |
| `{!-- comment --}` | (removed) |
| `\{` | a literal `{` |
| `<style>` | a scoped stylesheet (see below) |

Whitespace and layout are kept as written, so the generated `<template>` reads like the source.

### Styles

A `<style>` at the top level of a component's `<template>` is scoped to that component:

```gx
component Card(@title: string) {
  <template>
    <div class="card"><h3>{@title}</h3>{yield}</div>
    <style>
      .card { border: 1px solid #ddd; border-radius: 8px; }
      h3 { margin-top: 0; }               /* only this component's h3 */
      .card :global(.markdown) a { … }    /* :global() opts out of scoping */
    </style>
  </template>
}
```

- **In the `.gts` target,** it becomes `<style scoped>` for [ember-scoped-css](https://github.com/auditboard/ember-scoped-css), which scopes it at build time. Your app needs that addon: install it and add its Vite and Babel plugins (see the playground's [`vite.config.mjs`](playground/vite.config.mjs) and [`babel.config.mjs`](playground/babel.config.mjs)). Put the compiled `.gts` under `app/components`, `app/templates` or `app/routes`, which are the directories ember-scoped-css processes (or configure its `additionalRoots`). It needs `RegExp.escape`, which Node has from v24; on Node 22 the playground's Vite config adds a one-line polyfill.
- **In the `runtime` target,** the compiler scopes it itself, so the playground needs no build plugin. It picks a class from a hash of the component (`gx-1a2b3c`), adds it to each of the component's elements, and adds it to every compound selector.

`<style global>` is emitted as an ordinary, unscoped `<style>`. A scoped `<style>` nested inside an element is refused (`STYLE_PLACEMENT`).

### Routing

Routes stay ordinary Ember: `Router.map`, plus a route class when you need a `model()` hook. A route's template can be a `.gx` component. Compile it to where Ember looks for templates, and it receives the route's model as `@model`:

```bash
npx gx compile app/templates-gx --out app/templates   # posts/show.gx → app/templates/posts/show.gts
# or let the Vite plugin keep them in sync: emberscript({ mirror: [{ from: 'app/templates-gx', to: 'app/templates' }] })
```

```gx
import { findRecord } from '@warp-drive/utilities/json-api'
import { LinkTo } from '@ember/routing'

// app/templates/posts/show.gx — the route's model() returns its params
export default component PostPage(@model: { post_id: string }) {
  post: Post = await request(findRecord('post', @model.post_id))   // re-requested when the URL changes

  action edit() {
    await navigate('posts.edit', post.id)
  }

  <template>
    {#errored}
      {#loading}
        <h2>{post.title}</h2>
        <LinkTo @route="posts">All posts</LinkTo>
        <a href={urlFor('posts.show', post.id)}>Permalink</a>
        <button {on "click" () => edit()}>Edit</button>
      {else}
        <p>Loading…</p>
      {/loading}
    {else as |e|}
      <p>{e.message}</p>
    {/errored}
  </template>
}
```

| Built-in | Does | Where |
| --- | --- | --- |
| `<LinkTo @route=… @model=…>` | Ember's link component; import it from `@ember/routing` | the template |
| `urlFor(route, ...models)` | the URL for a route (reactive) | anywhere |
| `isActive(route, ...models)` | whether a route is active (reactive, so it updates as you navigate) | anywhere |
| `navigate(route, ...models)` | a route transition | actions and handlers (it's I/O) |
| `{outlet}` | where a parent route's template renders its child | the template |

They compile to the `router` service (`@service('router')`), and their names follow the router helpers in RFC 391. An action that reads loaded data waits for that data before it runs, so `navigate('posts.show', posts[0].id)` in a click handler works even if the click comes first.

[`examples/routing/`](examples/routing) is a small routed blog: a layout with `{outlet}`, a list, and a post page that follows `@model` between posts. The playground runs it at `/demo`.

### Everything Ember can express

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

`gx check --strict` (and `compile --strict`) turns both into errors (`RAW_GLIMMER`, `RAW_CLASS`), for codebases that want everything checked. [`examples/ember-features.gx`](examples/ember-features.gx) uses all of the above.

### I/O and purity

Imports are I/O unless they are marked `pure`, or come from `@warp-drive/utilities` or another `.gx` file. Calls to I/O, to actions, and to `fetch`, `setTimeout` and the like are allowed only in actions, event handlers and effects, or as the awaited call of `x = await …`. A `fn` is always pure.

## What the checker enforces

| Code | Meaning |
| --- | --- |
| `WRITE_TO_NON_SOURCE` | Writing an equation, loaded data, an action, an import or a block variable |
| `WRITE_TO_ARG` | Writing to an `@argument` |
| `WRITE_OUTSIDE_ACTION` | A `:=` write outside an action, handler or effect |
| `MEMBER_WRITE` | Writing part of a source (`a.b := …`) instead of the whole source |
| `ASSIGNMENT_OPERATOR` | `=`, `+=` or `++` on anything but a local variable |
| `IO_IN_DERIVATION` | I/O in an equation, the view, a source's initial value or a `fn` |
| `AWAIT_IN_EXPRESSION` | `await` nested in an expression, instead of being the whole right-hand side |
| `ASYNC_OUTSIDE_LOADING_BOUNDARY` | A read of pending data that no `loading` boundary covers |
| `UNHANDLED_FAILURE` | A read of data that can fail, with no `errored` boundary and no `catch` |
| `CYCLE` | Equations that depend on themselves |
| `UNKNOWN_NAME`, `UNKNOWN_ARG`, `UNKNOWN_COMPONENT` | A name, `@argument` or tag that isn't defined, declared or imported |
| `EVENT_ATTRIBUTE`, `ARG_ON_ELEMENT` | JSX habits: `onClick=` instead of `{on "click" …}`, or an `@argument` on an HTML element |
| `ACTION_POLICY`, `SIGNAL_OUTSIDE_ACTION`, `DEBOUNCED_ARGS` | an unknown concurrency policy, `signal` outside an action, or `debounced` without a delay |
| `REFRESH_TARGET` | `refresh(x)` where `x` isn't bound with `await` |
| `GUESS_OUTSIDE_ACTION`, `GUESS_TARGET`, `GUESS_SYNTAX` | `guess` outside an action body, or on something that isn't a source, loaded data or a record field |
| `ACTION_STATE_TARGET` | `pending(x)` or `failure(x)` where `x` isn't an action |
| `STYLE_PLACEMENT` | A scoped `<style>` that isn't at the top level of the view |
| `RESERVED_NAME`, `DUPLICATE_NAME` | Names the generated class needs (`args`, `store`, `__*`), or the same name defined twice |
| `THIS`, `TYPE_AS_VALUE`, `MISMATCHED_BLOCK`, `UNKNOWN_BLOCK`, `EACH_SYNTAX`, `SYNTAX`, … | Smaller structural errors |

It also warns about code that compiles but is probably a bug:

| Warning | Meaning |
| --- | --- |
| `ARG_COPY` | `source x := @arg` copies the argument once and goes stale; `source x = @arg` follows it |
| `UNHANDLED_ACTION_FAILURE` | an action awaits something that can fail, with no `catch` and no `failure(action)` shown |
| `SUBMIT_WITHOUT_POLICY` | a form's submit action can run twice; add `drop` |
| `EFFECT_WRITES_DEP` | an effect writes a value it reacts to, so it re-runs itself |

Every diagnostic ends with `help: gx explain CODE`. `gx explain CODE` prints why the rule exists with a refused and a fixed example; `gx explain` lists every code; `gx check --json` prints the diagnostics as one JSON array (file, code, severity, message, line, column, plus the title, explanation and fix), for editors and agents.

Type errors are left to TypeScript. The `.gts` output keeps your type annotations, so Glint (`ember-tsc`) checks it like any other component.

## How it compiles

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
| `loading` / `errored` | `{{#if}}` over getters combining the request states read inside the boundary |
| complex template expressions | Generated getters (`__e1`), or helpers taking the block's locals (`(this.__e2 todo)`) |

For example, [`examples/counter.gx`](examples/counter.gx) compiles to:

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

See [docs/design.md](docs/design.md) for the mapping in more detail, including how async values chain.

## Playground

The playground is an Ember app that compiles `.gx` in the browser as you type. It shows the rendered component, the `.gts` output, the runtime JavaScript and the problems the checker found. A mock JSON:API backend sits behind the WarpDrive store, with adjustable latency and switches to make requests fail, so you can watch the boundaries work.

```bash
npm install
```

```bash
npm start -w playground
```

Then open the URL Vite prints. `/` is the EmberScript homepage, itself written in EmberScript ([`app/site/index.gx`](playground/app/site/index.gx)): its counter runs the compiled example next to its source, and its checker section runs the compiler in the browser. The editor is at `/playground` (old `/#code=…` share links redirect there). Two more pages run `.gx` through the real Ember build (the `.gts` target) rather than the in-browser compiler:

- `/compiled` renders the examples compiled by `gx compile`, plus [`plugin-demo.gx`](playground/app/components/plugin-demo.gx), which is imported directly through the Vite plugin.
- `/demo` is the [routing example](examples/routing), mirrored into `app/templates` by the plugin: `.gx` route templates with real URLs, `<LinkTo>`, `urlFor`, `isActive` and `navigate`.

### Deploying it

The playground builds to a static site (`npm run build && npm run build -w playground` → `playground/dist`), with `public/_redirects` sending every path to `index.html` so routes like `/compiled` and `/demo/posts/2` load directly. [`deploy-playground.yml`](.github/workflows/deploy-playground.yml) deploys it to Cloudflare Pages on every push to `main` (or by hand from the Actions tab), given the repository secrets `CLOUDFLARE_API_TOKEN` (with Cloudflare Pages: Edit) and `CLOUDFLARE_ACCOUNT_ID`.

## Repository layout

```
packages/compiler   @emberscript/compiler: parser, checker, code generator, `gx` CLI, Vite plugin
packages/runtime    @emberscript/runtime: request state, boundaries, mutations, effects
playground          Ember + Vite app: editor, preview, mock API
examples            .gx examples (also used as compiler tests and in the playground)
AGENTS.md           a guide for coding agents writing .gx
docs                design notes
```

Useful commands from the repository root:

```bash
npm run build              # build the compiler and runtime
npm test                   # compiler tests
npm run compile-examples   # regenerate the playground's compiled examples and /demo route templates
npm run check              # typecheck the packages and the playground (Glint)
```

## Limitations and roadmap

Limitations:

- **Source maps are line-level, and stop at the template.** The Vite plugin (and `gx compile --source-map`) maps each generated line to its `.gx` line, so stack traces and breakpoints in members, actions and handlers land on the `.gx` source. Markup inside `<template>` is precompiled by Ember into data, so a template error points at the component, not the line.
- **Full reloads on edit:** editing a `.gx` file reloads the page. `.gx` modules are served as ordinary `.gts`, so they work with [ember-vite-hmr](https://github.com/patricklx/ember-vite-hmr) like any component; but with Ember 7.4's template compiler (v4; the addon targets v2) the swapped component only shows after the next render of its parent, for `.gts` and `.gx` alike, so the playground keeps full reloads for now.
- **Whole-value writes only:** sources are replaced, not deep-tracked, so you write the whole value.
- **Glint errors in `.gx` code point at the generated file** in `.gx-types/`, not the `.gx` line: Glint doesn't read source maps.

Roadmap:

- A Glint language plugin that reads `.gx` directly, so editors show type errors on the `.gx` line without the types directory.
- Editor support: a language server built from the compiler's diagnostics, and a syntax grammar.
- Better type flow from request builders.

## License

MIT
