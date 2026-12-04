# Compiler API

`@emberscript/compiler` is the checker and compiler as a library, plus a Vite plugin. It has three entry points:

| Import | What |
| --- | --- |
| `@emberscript/compiler` | `compile`, diagnostics, fixes, the formatter |
| `@emberscript/compiler/vite` | the Vite plugin |
| `@emberscript/compiler/types` | fallback types for `import X from './x.gx'` (add it to `compilerOptions.types`) |

## `compile(source, options?)`

```ts
import { compile, formatDiagnostic } from '@emberscript/compiler';

const { ok, code, diagnostics } = compile(source, { filename: 'app.gx', target: 'gts' });
for (const d of diagnostics) console.error(formatDiagnostic(d, source, 'app.gx'));
```

### `CompileOptions`

| Option | Type | What |
| --- | --- | --- |
| `filename` | `string` | Used in messages and source maps |
| `target` | `'gts' \| 'runtime'` | `gts` (the default) emits an idiomatic `.gts` module for an Ember build. `runtime` emits plain JavaScript whose templates are compiled in the browser with `@ember/template-compiler/runtime`: its imports become `__require(…)` calls and its exports are assigned to `__exports`. The playground runs the `runtime` target |
| `strict` | `boolean` | Treat the escape hatches (`{{…}}` raw Glimmer, `class { … }`) as errors |
| `routeName` | `string` | For `route` files: the route's name (`users.show`). It types `parent(…)`, limits it to ancestors, and registers the route's model in `RouteModels` |
| `rebaseImport` | `(specifier: string) => string` | For `route` files: rewrites a relative import so it works from the route class's folder (`app/routes/…` instead of `app/templates/…`) |

### `CompileResult`

| Field | Type | What |
| --- | --- | --- |
| `ok` | `boolean` | No errors |
| `code` | `string` | The compiled module (the page, for a route) |
| `diagnostics` | `Diagnostic[]` | Errors and warnings |
| `map` | `SourceMap \| null` | A line-level source map back to the `.gx` source |
| `files` | `{ route?, controller?, loading?, error? }` | For a `route`: the route class (`.ts`), the controller (`.ts`, when it has query params) and the substate templates (`.gts`) |

### `Diagnostic`

```ts
interface Diagnostic {
  code: string;            // 'WRITE_OUTSIDE_ACTION'
  message: string;
  severity: 'error' | 'warning';
  start: number;           // offsets into the source
  end: number;
  line: number;            // 1-based
  column: number;          // 1-based
}
```

## Diagnostics and fixes

| Function | What |
| --- | --- |
| `formatDiagnostic(d, source, filename)` | The diagnostic as `gx check` prints it: location, message, the source line with a caret, and `help: gx explain CODE` |
| `CODES` | Every code: `Record<string, CodeInfo>`, where `CodeInfo` is `{ title, why, bad?, good? }`. The [checker codes](codes.md) page is generated from it |
| `explain(code)` | The text `gx explain CODE` prints, or `null` for an unknown code |
| `fixFor(source, d)` | The mechanical fix for one diagnostic, if it has one: `{ title, edits: [{ start, end, text }] }` |
| `applyEdits(source, edits)` | Apply a fix's edits |
| `fixAll(source, options?)` | Apply every mechanical fix, re-checking between them: `{ source, fixed: [{ code, line, title }] }` |

## Other functions

| Function | What |
| --- | --- |
| `format(source, { verify? })` | Re-indent a file: `{ source, changed, skipped? }`. `skipped` says why it left the file alone (formatting would have changed what it compiles to) |
| `parseModule(source)` | The parsed module (its AST types are exported too). Throws on syntax errors |
| `stripTypes(code)` | Remove TypeScript types from an expression or statement |
| `scopeCss(css, className)` | Scope a stylesheet to a class, as the `runtime` target does for `<style>` |
| `toSourceMap(…)`, `inlineSourceMapComment(map)` | Source map helpers (`gx compile --source-map` uses them) |

`from-gts` (converting Glimmer components) is a CLI command only: [`gx from-gts`](cli.md#gx-from-gts).

## The Vite plugin

```js
// vite.config.mjs
import { emberscript } from '@emberscript/compiler/vite';

export default defineConfig({
  plugins: [
    emberscript({
      mirror: [{ from: 'app/routes', to: 'app/templates' }],
    }),
    classicEmberSupport(),
    ember(),
    babel({ babelHelpers: 'runtime', extensions }),
  ],
});
```

Put it before Ember's plugins. There are two ways to use `.gx` files with it:

- **Import them.** `import Card from './card.gx'` is compiled to `.gts` in memory and served as `card.gx.gts`, so Embroider's `.gts` pipeline (template tag, Babel, ember-scoped-css) takes it from there. Problems show in Vite's error overlay, and editing the file hot-reloads it.
- **Mirror them to disk**, for files Ember finds by convention rather than by import: route files and route templates.

| Option | Type | What |
| --- | --- | --- |
| `mirror` | `{ from: string; to: string }[]` | Directories (relative to the Vite root) whose `.gx` files are compiled to `.gts` files on disk, at startup and whenever one changes. Mirroring a `route` file into a `templates` folder also writes its route class, controller and substates, and regenerates `app/router.generated.ts` |
| `types` | `string \| false` | Where to write types for `.gx` imports, so Glint checks the arguments passed to them (default `.gx-types`; add it to `tsconfig.json`'s `rootDirs` and `include`). `false` turns it off |

The compiled components import helpers from [`@emberscript/runtime`](runtime.md), so the app needs that package as a dependency.
