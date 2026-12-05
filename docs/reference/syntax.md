# Syntax

Everything a `.gx` file can contain, on one page. The guides explain each part; this is the cheat sheet.

## Top-level items

A `.gx` file is a module. At the top level it can contain:

| Item | Example |
| --- | --- |
| Imports | `import { findRecord } from '@warp-drive/utilities/json-api'` |
| Pure imports | `import pure { formatDate } from './format.js'` |
| Types | `type Todo = { id: string; title: string }`, `interface …` |
| Pure functions | `fn area(w: number, h: number): number => w * h` |
| Constants | `const LIMIT = 10` |
| Cells (shared state) | `export source theme := 'light'` |
| Components | `export default component Card(@title: string) { … <template>…</template> }` |
| Resources | `export resource Clock(@interval: number) { … value = … }` |
| Routes | `export default route PostShow url '/posts/:post_id' { … }` (in `app/routes/**/*.gx`) |

Expressions are TypeScript, but they can't use `this`, classes or assignment operators. Imports are I/O unless they're marked `pure`, or come from `@warp-drive/utilities` or another `.gx` file.

## Component members

```gx sketch
export default component Name<T>(@required: string, @optional?: number, @withDefault: Size = 'md') {
  …members…
  <template>…</template>
}
```

Members come before the `<template>`, which is last.

| Member | Example | What |
| --- | --- | --- |
| Source | `source editing := false` | local state, written with `:=` |
| Linked source | `source name = @user.name` | follows its value, holds local writes until it changes |
| Equation | ``title = `${user.name} (${theme})` `` | a cached, derived value |
| Loaded data | `user = await trpc.getUser(@userId)` | re-requested when its inputs change |
| A WarpDrive request | `post = await request(findRecord('post', @id))` | through the store |
| A fallback | `user = await api.user(@id) catch (e) => null` | no error boundary needed |
| Service | `service trpc: TrpcService` (or `= 'registry-name'`) | an injected service |
| Action | `action save() drop { … } catch (e) { … }` | the only place (with handlers and effects) for writes and I/O |
| Action policy | `drop`, `restartable`, `enqueue`, `keepLatest` | what a second call does while one runs |
| Re-request after an action | `action add(t) affects todos { … }` | refreshes `todos` when it succeeds |
| Optimistic write | `guess todos := [...todos, t]` | in an action; rolled back if it throws |
| State machine | `machine m = { initial: …, states: { … } }` | an XState actor |
| Effect | `effect (deps) { … return cleanup }` | a side effect that re-runs when `deps` change |
| Resource | `clock = use(Clock, { interval: 1000 })` | a value with setup and teardown |
| Raw class | `class { @tracked x = 0 }` | escape hatch (`--strict` refuses it) |

Built-ins usable in members and the template:

| Built-in | What |
| --- | --- |
| `pending(action)`, `failure(action)` | whether an action is running; its last error |
| `refresh(x)` | re-send the request behind `x = await …` |
| `signal` | the running action's abort signal |
| `sleep(ms)` | wait, cancelled with the action |
| `debounced(value, ms)` | a value that settles after `ms` |
| `nonEmpty(x)` | Glimmer's truthiness (`[]` is false) |
| `save(record, changes)`, `create(type, attrs)`, `destroy(record)` | WarpDrive writes |
| `urlFor`, `isActive`, `navigate` | the router (see [Routes](../guides/07-routes.md)) |
| `hasBlock("name")` | whether a named block was passed |

## Route blocks

```gx
export default route Name [url '/path/:param'] [(params { id: number }, query { tab: 'a' | 'b' = 'a' })] {
  before { … }        // guards: redirect(…)
  load { … }          // the page waits for these
  after { … }         // guards that can read load values
  defer { … }         // these fill in after
  …members…           // as in a component
  <template>…</template>
  <template loading>…</template>
  <template error as |e|>…</template>
}
```

The parts come in that order. Every entry in `load` and `defer` is:

```
name: Type = [fresh | background] [await] expression [catch [(e)] => fallback]
```

| In a route | What |
| --- | --- |
| `params.x`, `query.x` | the URL's params and query params |
| `parent('a.b')` | an ancestor route's loaded values, typed |
| `notFound(message)` | fail the route with a 404 |
| `redirect(route, ...models, { replace?, query? })` | in `before`/`after`: go elsewhere |
| `signal` | the route's abort signal, for `await` entries |

## Template syntax

The view is Glimmer with single braces, and the expressions in it are JavaScript.

| `.gx` | What it is |
| --- | --- |
| `{expr}` | output a value |
| `{on "click" handler}` in a tag | an event listener (never `onClick=`) |
| `class="a {expr} b"` | interpolated attribute |
| `<Child @name={v} class="y">` | `@`-attributes are arguments; the rest go to its `...attributes` element |
| `...attributes` | where a component's caller's attributes go |
| `{#if a} … {else if b} … {else} … {/if}` | JavaScript truthiness: `[]` is truthy, so write `{#if list.length}` |
| `{#unless a} … {/unless}` | the opposite |
| `{#each list key="id" as \|item i\|} … {else} … {/each}` | a list, with an empty state |
| `{#each-in obj as \|k v\|}` | an object's entries |
| `{#let a as \|x\|}` | a local name |
| `{#await} … {else loading} … {else error as \|e\|} … {/await}` | loading and error boundaries |
| `{#await} … {else loading} … {/await}` | failures are handled further out |
| `{#await} … {else error as \|e\|} … {/await}` | nothing is shown while loading |
| `{#match x}{when "a", "b"} … {when "c"} … {else} … {/match}` | a view per case; without `{else}`, Glint checks every case is covered |
| `{bind x}` in a tag | two-way binding for inputs, checkboxes, radios, numbers, `<select>`, `<textarea>` |
| `{yield}`, `{yield v to="name"}` | blocks |
| `<Card as \|c\|>`, `<:icon>…</:icon>`, `<c.Part />` | block params, named blocks, contextual components |
| `{#in-element el}` | render elsewhere in the DOM |
| `{outlet}` | where a child route renders |
| `<style>` | a stylesheet scoped to the component (`<style global>` isn't) |
| `{!-- comment --}` | a comment (removed) |
| `\{` | a literal `{` |
| `{{raw glimmer}}` | escape hatch (`--strict` refuses it) |
