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
    {#await}
      <h2>{initials} · {user.name}</h2>
      <button {on "click" () => { editing := !editing }}>Edit</button>
      <button {on "click" () => refresh(user)}>Reload</button>
    {else loading}
      <p>Loading…</p>
    {else error as |e|}
      <p>Couldn't load: {e.message}</p>
    {/await}
  </template>
}
```

Mistakes are refused at compile time. This is `gx check` on [`examples/mistakes.gx`](examples/mistakes.gx):

```
examples/mistakes.gx:9:3: error CYCLE `a` depends on itself: a → b → a
examples/mistakes.gx:15:35: error WRITE_TO_NON_SOURCE `double` is an equation: only sources are written
examples/mistakes.gx:17:35: error ASSIGNMENT_OPERATOR `+=` can't write `count`: write sources with `:=`, e.g. `count := …`
examples/mistakes.gx:19:17: error ASYNC_OUTSIDE_LOADING_BOUNDARY `user` is loading on first render: wrap this part of the view in `{#await} … {else loading} … {/await}`
examples/mistakes.gx:19:17: error UNHANDLED_FAILURE `user` can fail: wrap this part of the view in `{#await} … {else error as |e|} … {/await}`, or add `catch (e) => …` to the `await`
```

> **Status:** experimental (0.1). The language and its output may change.

## Contents

- [The idea](#the-idea)
- [Getting started](#getting-started)
- [Documentation](#documentation)
- [Playground](#playground)
- [Repository layout](#repository-layout)
- [Limitations and roadmap](#limitations-and-roadmap)

## The idea

In Ember you already work with signals. `@tracked` fields are sources, getters (`@cached` or not) are derivations, and actions write sources. WarpDrive adds requests, whose state (pending, fulfilled or rejected) is reactive too. These rules mostly live in convention and code review:

- **Write only sources.** Writing to a getter, an argument or a cached request is a bug.
- **Derive, don't sync.** A derived value should be an expression that is always true, not a field you keep up to date.
- **No side effects while rendering.** Loading and saving happen in actions, or in requests the template reads.
- **Handle async in the template.** Anything that reads loading data has to account for both the pending and the failed state.

EmberScript makes these rules part of the language. **Sources** are written with `:=`, only in actions and event handlers. **Equations** (`x = …`) are always true, and the compiler refuses to write them. **Async data** is declared with `x = await request(…)`. The checker then follows every read of `x`, including reads through equations that depend on it, and requires each to sit inside an `{#await}` block that handles loading and failure (or the failure to be handled by a `catch`).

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

## Documentation

The guides teach the language step by step, and the reference has every piece of syntax, command and API. Read them on the site at [/docs](https://emberscript-playground.pages.dev/docs) (they're the files below, rendered, with every example a link into the playground), or here:

- **Guides:** [Introduction](docs/guides/01-introduction.md) · [Getting started](docs/guides/02-getting-started.md) · [Components](docs/guides/03-components.md) · [State](docs/guides/04-state.md) · [Loading data](docs/guides/05-loading-data.md) · [Actions](docs/guides/06-actions.md) · [Routes](docs/guides/07-routes.md) · [State machines](docs/guides/08-state-machines.md) · [Ember interop](docs/guides/09-ember-interop.md) · [Writing with AI agents](AGENTS.md)
- **Reference:** [Syntax](docs/reference/syntax.md) · [CLI](docs/reference/cli.md) · [Compiler API](docs/reference/compiler-api.md) · [Runtime](docs/reference/runtime.md) · [Compiled output](docs/reference/compiled-output.md) · checker codes (`gx explain`, or the site's codes page)
- **Design notes:** [design](docs/design.md) · [routes](docs/routes.md) · [machines](docs/machines.md) · [live data](docs/live.md) · [testing](docs/testing.md)

## Playground

The playground is an Ember app that compiles `.gx` in the browser as you type. It shows the rendered component, the `.gts` output, the runtime JavaScript and the problems the checker found. A mock JSON:API backend sits behind the WarpDrive store, with adjustable latency and switches to make requests fail, so you can watch the boundaries work.

```bash
npm install
```

```bash
npm start -w playground
```

Then open the URL Vite prints. `/` is the EmberScript homepage, itself written in EmberScript ([`app/site/index.gx`](playground/app/site/index.gx)): its counter runs the compiled example next to its source, and its checker section runs the compiler in the browser. The editor is at `/playground` (old `/#code=…` share links redirect there). Three more pages run `.gx` through the real Ember build (the `.gts` target) rather than the in-browser compiler:

- `/compiled` renders the examples compiled by `gx compile`, plus [`plugin-demo.gx`](playground/app/components/plugin-demo.gx), which is imported directly through the Vite plugin.
- `/docs` is these guides and reference, rendered from `docs/` and `AGENTS.md` by route files in [`app/routes/docs`](playground/app/routes/docs.gx).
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
