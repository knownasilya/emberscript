# Components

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

## Arguments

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

## Services

```gx
service trpc: TrpcService
service toast: ToastService
service routing: RouterService = 'router'   // a different local name
```

A service compiles to `@service declare trpc: TrpcService` (with `@service('router')` when the names differ). Calling a service method is I/O, so it happens in actions, handlers and effects, or as the awaited call of an `await` value:

```gx
options = await trpc.getChurchChangeOptions(@userId) catch => ({ allowed: false, churches: [] })
```

## The view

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

## Styles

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

- **In the `.gts` target,** it becomes `<style scoped>` for [ember-scoped-css](https://github.com/auditboard/ember-scoped-css), which scopes it at build time. Your app needs that addon: install it and add its Vite and Babel plugins (see the playground's [`vite.config.mjs`](../../playground/vite.config.mjs) and [`babel.config.mjs`](../../playground/babel.config.mjs)). Put the compiled `.gts` under `app/components`, `app/templates` or `app/routes`, which are the directories ember-scoped-css processes (or configure its `additionalRoots`). It needs `RegExp.escape`, which Node has from v24; on Node 22 the playground's Vite config adds a one-line polyfill.
- **In the `runtime` target,** the compiler scopes it itself, so the playground needs no build plugin. It picks a class from a hash of the component (`gx-1a2b3c`), adds it to each of the component's elements, and adds it to every compound selector.

`<style global>` is emitted as an ordinary, unscoped `<style>`. A scoped `<style>` nested inside an element is refused (`STYLE_PLACEMENT`).
