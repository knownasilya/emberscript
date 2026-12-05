# Writing EmberScript (`.gx`): a guide for agents

EmberScript compiles `.gx` files to strict-mode Ember `.gts` components. The checker refuses the common reactivity mistakes, so the fastest loop is: write, run `gx check`, read the codes, fix.

```bash
npx gx check app --json          # machine-readable diagnostics, each with a title, explanation and fix
npx gx fix app                   # apply the mechanical fixes first
npx gx fmt app                   # then format
npx gx explain WRITE_OUTSIDE_ACTION
npx gx compile app/components-gx --out app/components
npx gx types && npx ember-tsc --noEmit   # Glint checks .gx imports with their real signatures
```

Every diagnostic has a code. `gx explain CODE` gives the reason and a refused/fixed pair; follow the fixed pattern rather than working around the check.

## The shape of a file

```gx
import Button from './ui/button'                    // .gts, .gx and npm imports as usual
import type TrpcService from '../services/trpc'

export source theme := 'light'                       // a cell, shared across components

export default component Profile(@userId: string, @onClose?: () => void) {
  service trpc: TrpcService                          // @service declare trpc

  source editing := false                            // local state: written with :=
  source name = user.name                            // follows `user`, holds local edits until it changes
  user = await trpc.getUser(@userId)                 // loaded; re-requested when @userId changes
  title = `${user.name} (${theme})`                  // an equation: cached, derived

  action save() drop {                               // drop | restartable | enqueue | keepLatest
    await trpc.updateUser({ id: @userId, name })
    editing := false
  } catch (e) {
    editing := true
  }

  <template>
    {#await}
      <h2>{title}</h2>
      <input {bind name} />
      <Button @loading={pending(save)} {on "click" () => save()}>Save</Button>
    {else loading}
      <p>Loading…</p>
    {else error as |error|}
      <p>{error.message}</p>
    {/await}
  </template>
}
```

Members come before the `<template>`, which is last.

## Rules the checker enforces

- **Only sources are written, with `:=`, in actions, event handlers and effects.** Never in an equation or the template body. `=`/`+=`/`++` are for local `let` variables.
- **Write the whole source.** `todos := [...todos, t]`, not `todos.push(t)` or `todo.done := true`.
- **Arguments are read-only.** Call a callback argument, or use `source x = @x` for a local copy that follows it. `source x := @x` copies once and goes stale (`ARG_COPY`).
- **I/O only in actions, handlers, effects, or as the whole right side of `x = await …`.** No service calls, `fetch` or timers in equations or the template.
- **`await` is the whole right-hand side.** `user = await …` then `name = user.name`.
- **Loaded data needs boundaries.** Wrap reads of an `await` value in `{#await} … {else loading} … {else error as |e|} … {/await}` (each fallback is optional, but someone above must handle it); `catch => fallback` on the `await` removes the need for the error part.
- **Events use `{on "click" f}`**, never `onClick=`.
- **Show failures.** An action that awaits needs `catch (e) { … }` or a `failure(action)` read in the template.
- **Forms:** `{on "submit" save}` passes `FormData` and prevents the default; give the action `drop`.

## Choosing the construct

| Need | Use |
| --- | --- |
| an optional argument with a fallback | `component C(@size: Size = 'md')`, not `@size ?? 'md'` at each read |
| state the user changes | `source x := …` |
| state that starts from an argument and follows it | `source x = @arg` |
| a value computed from others | `x = expr` |
| server data | `x = await service.call(…)` or `x = await request(findRecord(…))` |
| a click, submit or other mutation | `action name() { … }`; add `affects list` to re-request data it changed |
| a form field | `<input {bind x} />` (also checkboxes, radios with `value`, numbers, `<select>`, `<textarea>`) |
| "is this list non-empty?" in `{#if}` | `{#if items.length}`: `.gx` uses JavaScript truthiness, so `[]` is truthy (`nonEmpty(x)` gives Glimmer's) |
| a view per state of a union | `{#match status}{when "a"}…{when "b"}…{/match}`: without `{else}`, a missing case fails Glint |
| an instant UI update, rolled back on failure | `guess x := …` inside an action |
| search-as-you-type | `action search(q) restartable { await sleep(250); … signal … }` or `debounced(q, 250)` |
| multi-step flows (wizards, dialogs with states) | `machine m = { … }` (XState) |
| state shared between components | a top-level `source` (cell), or a service |
| a value with setup and teardown (timers, subscriptions) | `resource R(@a) { … value = … }` and `use(R, { a })` |
| a DOM side effect | a modifier (`ember-modifier`), or `effect (deps) { … return cleanup }` |
| something .gx has no syntax for | `{{raw glimmer}}` or `class { … }`, as a last resort (`--strict` refuses them) |

## Template syntax

Glimmer with single braces and JavaScript expressions: `{expr}`, `{bind x}`, `{#await}…{else loading}…{else error as |e|}…{/await}`, `{#match x}{when "a"}…{else}…{/match}`, `class="a {b ? 'x' : ''}"`, `{#if a}…{else if b}…{else}…{/if}`, `{#unless}`, `{#each list key="id" as |item i|}…{else}…{/each}`, `{#each-in obj as |k v|}`, `{#let a as |x|}`, `{#in-element el}`, `{yield v to="name"}`, `{#if hasBlock("name")}`, `<:named as |x|>`, `<Comp as |c|>`, `<c.Part />`, `{outlet}`, `{!-- comment --}`, `\{` for a literal brace. `@`-attributes on a component are arguments; the rest go to its `...attributes` element.

## Further reading

- [docs/guides/](docs/guides) and [docs/reference/syntax.md](docs/reference/syntax.md): the language, step by step and on one page.
- [docs/reference/compiled-output.md](docs/reference/compiled-output.md): what it compiles to.
- [examples/](examples): one file per feature. `examples/mistakes.gx` shows what the checker refuses.

## Routes

A `route` file is a route's page, data and URL in one place. Route files
live in `app/routes/**/*.gx` (mirrored to `app/templates` by the Vite
plugin: `mirror: [{ from: 'app/routes', to: 'app/templates' }]`). Each one
writes its page to `app/templates`, its route class next to it
(`app/routes/x.ts`), its controller and substates, and the route map,
`app/router.generated.ts`, which `app/router.ts` calls. Don't add `route`
files to `router.ts` by hand.

- The route's name is its path: `app/routes/guard/browse.gx` is `guard.browse`.
- `url` is relative to the parent route, and optional: it defaults to `'/'`
  for an index route and `'/<file name>'` otherwise.
- Every `load` and `defer` entry has a type (`LOAD_TYPE_REQUIRED`).

```gx
import { findRecord, query } from '@warp-drive/utilities/json-api'
import type { Profile, Question } from 'my-app/types'

export default route GuardBrowseProfile url '/profile/:profile_id' {
  load {                                             // the page waits for these
    child: Profile = parent('guard.browse').child    // a value: no request
    candidate: Profile = findRecord('profile', params.profile_id)   // a request
  }
  defer {                                            // these fill in after
    questions: Question[] = query('question', { profile: params.profile_id })
  }

  <template>…{#await}{#each questions as |q|}…{/each}{else loading}…{else error as |e|}…{/await}</template>
  <template loading><p>Loading…</p></template>
  <template error as |e|>{#if e.status === 404}<p>Not found</p>{else}<p>{e.message}</p>{/if}</template>
}
```

- An entry that calls a request builder is a request: don't write `request(…)`.
- `await …` is for other async calls: pass it `{ signal }`.
- Anything else is a value computed from `params`, `query`, `parent(…)` and
  the lines above. Use `?? notFound('…')` for a 404.
- A line reads only lines above it; `load` can't read `defer`.
- Every request is aborted when the user leaves first. Don't add your own
  `AbortController`.
- Link with the built-in `<Link>`, and navigate with params **by name**:
  `<Link @route="guard.browse" @params={child_id: child.id} @query={page: 2}>`,
  `navigate('guard.browse', { child_id: child.id })`. Don't import `LinkTo`
  or pass positional models. Params the current route shares with the
  target can be left out. `<Link>` prefetches on hover and focus
  (`@prefetch={false}` turns it off).
- See `playground/app/routes/guard/` and `docs/routes.md`.
