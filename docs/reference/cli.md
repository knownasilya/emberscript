# CLI

The `gx` command comes with `@emberscript/compiler`:

```bash
npm install -D @emberscript/compiler
npx gx --help
```

Every command takes files or directories. A directory is searched for `.gx` files, skipping `node_modules` and dot-folders.

## `gx check`

```
gx check <file-or-dir>... [--json] [--strict]
```

Checks `.gx` files and prints each problem with its code, the source line and `help: gx explain CODE`. Exits non-zero on errors, for CI.

| Flag | Does |
| --- | --- |
| `--json` | Print the diagnostics as one JSON array, for editors and agents. Each has `file`, `code`, `severity`, `message`, `line`, `column`, `start`, `end`, plus `title`, `explanation`, `example` and, where there's a mechanical one, `fix: { title, edits: [{ start, end, text }] }` |
| `--strict` | Treat the escape hatches (`{{…}}` raw Glimmer, `class { … }`) as errors (`RAW_GLIMMER`, `RAW_CLASS`) |

## `gx compile`

```
gx compile <file-or-dir>... [--out <dir>] [--target gts|runtime] [--strict] [--source-map]
```

Compiles `.gx` files: next to each source, or into `--out`, keeping the folder structure. Each output starts with a `// Compiled from … by EmberScript. Do not edit.` header.

| Flag | Does |
| --- | --- |
| `--out <dir>` | Write into `<dir>` instead of next to each source |
| `--target gts` | (the default) an idiomatic `.gts` module for an Ember build |
| `--target runtime` | plain JavaScript that compiles its templates in the browser (what the playground runs) |
| `--strict` | as for `check` |
| `--source-map` | append an inline source map (generated lines → `.gx` lines) |

**Route files.** Compiling into a `templates` folder (`gx compile app/routes --out app/templates`) also writes each route's class to `app/routes`, its controller to `app/controllers`, its `-loading`/`-error` templates, and regenerates `app/router.generated.ts`. A route compiled anywhere else gets a warning, since Ember wouldn't find its files. Problems with the route map (two routes with the same URL, an index route whose URL isn't `/`) are errors.

## `gx fix`

```
gx fix <file-or-dir>... [--dry-run]
```

Applies the fixes that have one right answer: `+=` → `:=`, `source x := @y` → `source x = @y`, `drop` on a submit action, `onClick=` → `{on "click" …}`, and others. Prints each fix; run `gx check` afterwards for the rest.

| Flag | Does |
| --- | --- |
| `--dry-run` | List the fixes without writing |

## `gx fmt`

```
gx fmt <file-or-dir>... [--check]
```

Re-indents `.gx` files from the code's brackets and the template's tags and blocks. It never re-wraps lines. If formatting would change what a file compiles to, the file is left alone and the reason printed.

| Flag | Does |
| --- | --- |
| `--check` | List unformatted files and exit 1 if there are any, for CI |

## `gx from-gts`

```
gx from-gts <file.gts>... [--out <dir>]
```

Converts Glimmer components (`.gts`/`.gjs`) to `.gx`, next to each or into `--out`, then checks the result and prints its errors and warnings. It converts `@tracked` fields to sources, getters to equations, `@service` to `service`, methods that change state to actions, and the template to `.gx` syntax, then rewrites common patterns (an `isSaving` flag becomes `pending(save)`; arguments copied in the constructor become `source x = @x`; `{{#if list}}` keeps Glimmer's meaning). Anything it can't convert stays in `class { … }` or raw Glimmer, with a note. Exits non-zero if a result has errors.

## `gx types`

```
gx types [<dir>...] [--root <dir>] [--out <dir>]
```

Writes types for `.gx` imports, so Glint checks the arguments passed to them. With no directories it scans the root.

| Flag | Does |
| --- | --- |
| `--root <dir>` | The project root (default: the current directory) |
| `--out <dir>` | Where to write them, relative to the root (default `.gx-types`). Add it to `tsconfig.json`'s `rootDirs` and `include` |

```bash
npx gx types && npx ember-tsc --noEmit
```

The Vite plugin does this for you while it runs (its `types` option).

## `gx explain`

```
gx explain <CODE>
gx explain
```

With a code, prints its title, why the rule exists, and a refused and a fixed example. Without one, lists every code. The same text is on the [checker codes](codes.md) page.
