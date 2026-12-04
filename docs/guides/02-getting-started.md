# Getting started

Requirements: Node 20.19 or later, and an Ember app built with Vite (Embroider) that has a WarpDrive store registered as `service:store`.

```bash
npm install -D @emberscript/compiler
```

```bash
npm install @emberscript/runtime
```

## With the Vite plugin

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

### Types for `.gx` imports (Glint)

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

## With the CLI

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

The compiled components import a few helpers from `@emberscript/runtime`, so the app needs that package as a dependency. Integrations live in their own entry points, so their libraries are only needed when you use them: `@emberscript/runtime/warp-drive` (for `request`, `save`, `create`, `destroy` and record-field guesses, which expect a WarpDrive store registered as `service:store`) and `@emberscript/runtime/xstate` (for `machine`). The playground's [`store.ts`](../../playground/app/services/store.ts) shows a minimal one.

Next: [Components](03-components.md).
